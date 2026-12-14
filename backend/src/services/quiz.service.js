'use strict';

/**
 * Course quizzes ("測驗"). The teacher drafts one by hand or lets the language model write
 * multiple-choice questions from one lecture's transcript, edits it and publishes it (students
 * get a notification). Students see the questions without answers; after submitting they get
 * their score, the right answers, explanations and the lecture moment each question comes from.
 * They may retake a quiz; the teacher's results use each student's first try, so the numbers
 * show what students understood rather than what they memorised from the answer sheet.
 */
const Course = require('../models/course.model');
const Quiz = require('../models/quiz.model');
const QuizAttempt = require('../models/quizAttempt.model');
const Video = require('../models/video.model');
const VideoSegment = require('../models/videoSegment.model');
const Notification = require('../models/notification.model');
const Enrollment = require('../models/enrollment.model');
const User = require('../models/user.model');
const { COURSE_STATUSES, ENROLLMENT_STATUSES, NOTIFICATION_SOURCES, QUIZ_STATUSES, VIDEO_PROCESSING_STATUSES } = require('../constants/enums');
const { AppError, badRequest, conflict, forbidden, notFound } = require('../utils/appError');
const { assertObjectId, isObjectId, sameId } = require('../utils/objectId');
const { transcriptForPrompt, parseClock } = require('../utils/transcriptPrompt');
const { truncate } = require('../utils/textEncoding');
const logger = require('../utils/logger');
const llm = require('./llmClient.service');
const { loadCourse, loadAccessibleCourse, loadCourseVideo, assertCanAccessCourse, assertCanManageCourse, canManageCourse, isStudent, listAccessibleCourseIdsForStudent } = require('./courseAccess.service');

const S = QUIZ_STATUSES;
const MAX_QUESTIONS = 30;
const MIN_OPTIONS = 2;
const MAX_OPTIONS = 6;
const MAX_AI_QUESTIONS = 10;
const DEFAULT_AI_QUESTIONS = 5;
const VISIBLE_TO_STUDENTS = [S.PUBLISHED, S.CLOSED];

/* ------------------------------------------------------------------ presentation */

function presentQuestion(q, { withAnswer }) {
  const base = {
    id: String(q._id),
    prompt: q.prompt,
    options: [...q.options],
    videoId: q.videoId ? String(q.videoId) : null,
    startSec: q.startSec ?? null,
  };
  return withAnswer ? { ...base, answerIndex: q.answerIndex, explanation: q.explanation || '' } : base;
}

function presentQuiz(quiz, { questions = null, videoTitle = null, stats = null, mine = null } = {}) {
  return {
    id: String(quiz._id),
    courseId: String(quiz.courseId),
    videoId: quiz.videoId ? String(quiz.videoId) : null,
    videoTitle,
    title: quiz.title,
    status: quiz.status,
    source: quiz.source,
    questionCount: quiz.questions.length,
    questions,
    publishedAt: quiz.publishedAt || null,
    closedAt: quiz.closedAt || null,
    createdAt: quiz.createdAt,
    updatedAt: quiz.updatedAt,
    stats,
    mine,
  };
}

async function videoTitlesFor(ids) {
  const unique = [...new Set(ids.filter(Boolean).map(String))];
  if (!unique.length) return new Map();
  const videos = await Video.find({ _id: { $in: unique } }).select('title').lean();
  return new Map(videos.map((v) => [String(v._id), v.title]));
}

/* ------------------------------------------------------------------ validation */

async function cleanQuestions(raw, course) {
  if (!Array.isArray(raw)) throw badRequest('VALIDATION_ERROR', 'questions 必須是陣列');
  if (raw.length > MAX_QUESTIONS) throw badRequest('VALIDATION_ERROR', `一份測驗最多 ${MAX_QUESTIONS} 題`);
  const checkedVideos = new Map();
  const cleaned = [];
  for (const [index, item] of raw.entries()) {
    const label = `第 ${index + 1} 題`;
    const prompt = String(item?.prompt ?? '').trim();
    if (!prompt) throw badRequest('VALIDATION_ERROR', `${label}需要題目`);
    if (prompt.length > 500) throw badRequest('VALIDATION_ERROR', `${label}的題目不可超過 500 字`);
    const options = Array.isArray(item?.options) ? item.options.map((o) => String(o ?? '').trim()) : [];
    if (options.length < MIN_OPTIONS || options.length > MAX_OPTIONS) {
      throw badRequest('VALIDATION_ERROR', `${label}需要 ${MIN_OPTIONS} 到 ${MAX_OPTIONS} 個選項`);
    }
    if (options.some((o) => !o)) throw badRequest('VALIDATION_ERROR', `${label}有空白的選項`);
    if (options.some((o) => o.length > 200)) throw badRequest('VALIDATION_ERROR', `${label}的選項不可超過 200 字`);
    if (new Set(options).size !== options.length) throw badRequest('VALIDATION_ERROR', `${label}有重複的選項`);
    const answerIndex = Number(item?.answerIndex);
    if (!Number.isInteger(answerIndex) || answerIndex < 0 || answerIndex >= options.length) {
      throw badRequest('VALIDATION_ERROR', `${label}需要選出正確答案`);
    }
    const explanation = String(item?.explanation ?? '').trim();
    if (explanation.length > 1000) throw badRequest('VALIDATION_ERROR', `${label}的解析不可超過 1000 字`);
    let videoId = null;
    let startSec = null;
    if (item?.videoId) {
      const key = String(item.videoId);
      if (!checkedVideos.has(key)) checkedVideos.set(key, await loadCourseVideo(course, key));
      videoId = checkedVideos.get(key)._id;
      const time = parseClock(item.startSec);
      startSec = time === null ? null : Math.floor(time);
    }
    const question = { prompt, options, answerIndex, explanation, videoId, startSec };
    if (isObjectId(item?.id)) question._id = item.id;
    cleaned.push(question);
  }
  return cleaned;
}

function normalizeTitle(title) {
  const value = String(title ?? '').trim();
  if (!value) throw badRequest('VALIDATION_ERROR', '請輸入測驗名稱');
  if (value.length > 120) throw badRequest('VALIDATION_ERROR', '測驗名稱不可超過 120 字');
  return value;
}

/* ------------------------------------------------------------------ loading */

async function loadQuiz(quizId) {
  const quiz = await Quiz.findById(assertObjectId(String(quizId), 'quizId'));
  if (!quiz) throw notFound('QUIZ_NOT_FOUND', '找不到測驗');
  return quiz;
}

async function loadManagedQuiz(user, quizId) {
  const quiz = await loadQuiz(quizId);
  const course = await loadCourse(quiz.courseId);
  assertCanManageCourse(user, course);
  return { quiz, course };
}

/** A quiz the user may open: staff any of their course's, students published / closed ones. */
async function loadVisibleQuiz(user, quizId) {
  const quiz = await loadQuiz(quizId);
  const course = await loadCourse(quiz.courseId);
  await assertCanAccessCourse(user, course);
  const staff = canManageCourse(user, course);
  if (!staff && !VISIBLE_TO_STUDENTS.includes(quiz.status)) throw notFound('QUIZ_NOT_FOUND', '找不到測驗');
  return { quiz, course, staff };
}

/* ------------------------------------------------------------------ listing */

async function staffStats(quizIds) {
  if (!quizIds.length) return new Map();
  const rows = await QuizAttempt.aggregate([
    { $match: { quizId: { $in: quizIds } } },
    { $sort: { createdAt: 1 } },
    { $group: { _id: { quizId: '$quizId', studentId: '$studentId' }, firstScore: { $first: '$score' }, total: { $first: '$total' }, tries: { $sum: 1 } } },
    {
      $group: {
        _id: '$_id.quizId',
        studentCount: { $sum: 1 },
        attemptCount: { $sum: '$tries' },
        averagePercent: { $avg: { $multiply: [{ $divide: ['$firstScore', '$total'] }, 100] } },
      },
    },
  ]);
  return new Map(
    rows.map((r) => [String(r._id), { studentCount: r.studentCount, attemptCount: r.attemptCount, averagePercent: Math.round(r.averagePercent || 0) }]),
  );
}

async function myStats(user, quizIds) {
  if (!quizIds.length) return new Map();
  const rows = await QuizAttempt.aggregate([
    { $match: { quizId: { $in: quizIds }, studentId: user._id } },
    { $sort: { createdAt: 1 } },
    {
      $group: {
        _id: '$quizId',
        attemptCount: { $sum: 1 },
        bestScore: { $max: '$score' },
        lastScore: { $last: '$score' },
        total: { $last: '$total' },
        lastAttemptAt: { $last: '$createdAt' },
      },
    },
  ]);
  return new Map(rows.map((r) => [String(r._id), { attemptCount: r.attemptCount, bestScore: r.bestScore, lastScore: r.lastScore, total: r.total, lastAttemptAt: r.lastAttemptAt }]));
}

async function listQuizzes(user, courseId) {
  const course = await loadAccessibleCourse(user, courseId);
  const staff = canManageCourse(user, course);
  const filter = { courseId: course._id, ...(staff ? {} : { status: { $in: VISIBLE_TO_STUDENTS } }) };
  const quizzes = await Quiz.find(filter).sort({ createdAt: -1 }).limit(100);
  const ids = quizzes.map((q) => q._id);
  const [titles, stats, mine] = await Promise.all([
    videoTitlesFor(quizzes.map((q) => q.videoId)),
    staff ? staffStats(ids) : new Map(),
    isStudent(user) ? myStats(user, ids) : new Map(),
  ]);
  return quizzes.map((quiz) =>
    presentQuiz(quiz, {
      videoTitle: quiz.videoId ? titles.get(String(quiz.videoId)) || null : null,
      stats: staff ? stats.get(String(quiz._id)) || { studentCount: 0, attemptCount: 0, averagePercent: 0 } : null,
      mine: isStudent(user) ? mine.get(String(quiz._id)) || null : null,
    }),
  );
}

/** The student's "測驗" page: quizzes of every course they are in, the ones still to take first. */
async function listMyQuizzes(user) {
  const courseIds = await listAccessibleCourseIdsForStudent(user._id);
  if (!courseIds.length) return [];
  const quizzes = await Quiz.find({ courseId: { $in: courseIds }, status: { $in: VISIBLE_TO_STUDENTS } }).sort({ publishedAt: -1 }).limit(200);
  const [titles, mine, courses] = await Promise.all([
    videoTitlesFor(quizzes.map((q) => q.videoId)),
    myStats(user, quizzes.map((q) => q._id)),
    Course.find({ _id: { $in: courseIds } }).select('title').lean(),
  ]);
  const courseTitles = new Map(courses.map((c) => [String(c._id), c.title]));
  const list = quizzes.map((quiz) => ({
    ...presentQuiz(quiz, { videoTitle: quiz.videoId ? titles.get(String(quiz.videoId)) || null : null, mine: mine.get(String(quiz._id)) || null }),
    courseTitle: courseTitles.get(String(quiz.courseId)) || null,
  }));
  const todo = (quiz) => quiz.status === S.PUBLISHED && !quiz.mine;
  return [...list.filter(todo), ...list.filter((quiz) => !todo(quiz))];
}

/* ------------------------------------------------------------------ one quiz */

function reviewOf(quiz, attempt) {
  const byQuestion = new Map(attempt.answers.map((a) => [String(a.questionId), a]));
  return {
    attempt: { id: String(attempt._id), score: attempt.score, total: attempt.total, createdAt: attempt.createdAt },
    results: quiz.questions.map((q) => {
      const answer = byQuestion.get(String(q._id));
      return { ...presentQuestion(q, { withAnswer: true }), choice: answer ? answer.choice : null, correct: Boolean(answer?.correct) };
    }),
  };
}

async function getQuiz(user, quizId) {
  const { quiz, staff } = await loadVisibleQuiz(user, quizId);
  const titles = await videoTitlesFor([quiz.videoId, ...quiz.questions.map((q) => q.videoId)]);
  const questions = quiz.questions.map((q) => ({ ...presentQuestion(q, { withAnswer: staff }), videoTitle: q.videoId ? titles.get(String(q.videoId)) || null : null }));
  const result = presentQuiz(quiz, { questions, videoTitle: quiz.videoId ? titles.get(String(quiz.videoId)) || null : null });
  if (isStudent(user)) {
    const attempts = await QuizAttempt.find({ quizId: quiz._id, studentId: user._id }).sort({ createdAt: -1 }).limit(20);
    result.attempts = attempts.map((a) => ({ id: String(a._id), score: a.score, total: a.total, createdAt: a.createdAt }));
    // The answer sheet of the latest try (answers are revealed only after a submission).
    result.review = attempts.length ? reviewOf(quiz, attempts[0]) : null;
  }
  return result;
}

/* ------------------------------------------------------------------ teacher: write */

async function createQuiz(user, courseId, body = {}) {
  const course = await loadCourse(courseId);
  assertCanManageCourse(user, course);
  const video = body.videoId ? await loadCourseVideo(course, body.videoId) : null;
  const questions = body.questions !== undefined ? await cleanQuestions(body.questions, course) : [];
  const quiz = await Quiz.create({
    courseId: course._id,
    videoId: video ? video._id : null,
    title: normalizeTitle(body.title),
    questions,
    source: 'manual',
    createdBy: user._id,
  });
  return getQuiz(user, quiz._id);
}

async function updateQuiz(user, quizId, body = {}) {
  const { quiz, course } = await loadManagedQuiz(user, quizId);
  if (body.title !== undefined) quiz.title = normalizeTitle(body.title);
  if (body.videoId !== undefined) quiz.videoId = body.videoId ? (await loadCourseVideo(course, body.videoId))._id : null;
  if (body.questions !== undefined) {
    if (await QuizAttempt.exists({ quizId: quiz._id })) {
      throw conflict('QUIZ_HAS_ATTEMPTS', '已經有學生作答，題目不能再修改（分數才能互相比較）。可以關閉這份測驗，另外建立新的');
    }
    const questions = await cleanQuestions(body.questions, course);
    if (quiz.status !== S.DRAFT && !questions.length) throw badRequest('VALIDATION_ERROR', '已發布的測驗至少要有一題');
    quiz.questions = questions;
  }
  await quiz.save();
  return getQuiz(user, quiz._id);
}

async function notifyPublished(quiz, course, user) {
  const enrollments = await Enrollment.find({ courseId: course._id, status: ENROLLMENT_STATUSES.ACTIVE }).select('studentId').lean();
  const students = await User.find({ _id: { $in: enrollments.map((e) => e.studentId) }, isActive: true }).select('_id').lean();
  if (!students.length) return 0;
  await Notification.insertMany(
    students.map((s) => ({
      recipientId: s._id,
      source: NOTIFICATION_SOURCES.QUIZ_PUBLISHED,
      title: truncate(`【${course.title}】新測驗：${quiz.title}`, 120),
      content: `共 ${quiz.questions.length} 題，交卷後可以看到答案與解析，也能跳到影片中講解的地方。`,
      createdBy: user._id,
      courseIds: [course._id],
      link: `/quizzes?quiz=${quiz._id}`,
      dedupeKey: `quiz:${quiz._id}`,
    })),
    { ordered: false },
  );
  return students.length;
}

async function publishQuiz(user, quizId) {
  const { quiz, course } = await loadManagedQuiz(user, quizId);
  if (course.status !== COURSE_STATUSES.PUBLISHED) {
    throw conflict('COURSE_NOT_PUBLISHED', '課程尚未發布，學生看不到測驗。請先在「設定」中發布課程');
  }
  if (!quiz.questions.length) throw badRequest('QUIZ_EMPTY', '測驗至少要有一題才能發布');
  if (quiz.status === S.PUBLISHED) return getQuiz(user, quiz._id);
  const firstTime = !quiz.publishedAt;
  quiz.status = S.PUBLISHED;
  quiz.publishedAt = quiz.publishedAt || new Date();
  quiz.closedAt = null;
  await quiz.save();
  if (firstTime) await notifyPublished(quiz, course, user);
  return getQuiz(user, quiz._id);
}

async function closeQuiz(user, quizId) {
  const { quiz } = await loadManagedQuiz(user, quizId);
  if (quiz.status !== S.PUBLISHED) throw conflict('QUIZ_NOT_PUBLISHED', '只有發布中的測驗可以關閉');
  quiz.status = S.CLOSED;
  quiz.closedAt = new Date();
  await quiz.save();
  return getQuiz(user, quiz._id);
}

async function deleteQuiz(user, quizId) {
  const { quiz } = await loadManagedQuiz(user, quizId);
  const [attempts] = await Promise.all([
    QuizAttempt.deleteMany({ quizId: quiz._id }),
    Notification.deleteMany({ dedupeKey: `quiz:${quiz._id}` }),
  ]);
  await Quiz.deleteOne({ _id: quiz._id });
  return { id: String(quiz._id), deleted: true, attemptsDeleted: attempts.deletedCount || 0 };
}

/* ------------------------------------------------------------------ AI drafting */

const GENERATE_SYSTEM = '你是大學課程的助教，負責依照課堂逐字稿出單選題，檢查學生是否真的理解這一講。只能根據逐字稿的內容出題。';

function generatePrompt(video, segments, count) {
  return [
    `影片：《${video.title}》`,
    '逐字稿（[分:秒] 內容）：',
    transcriptForPrompt(segments),
    '',
    `請出 ${count} 題單選題，只輸出 JSON：{"questions": [{"prompt": "題目", "options": ["選項", "選項", "選項", "選項"], "answer": 0, "explanation": "解析", "start": "MM:SS"}]}`,
    '規則：',
    '1. 每題 4 個選項，只有一個正確；answer 是正確選項的索引（0 到 3）。',
    '2. 考觀念的理解與應用，不要考「講者提到第幾點」或影片標題這類記憶細節。',
    '3. 錯誤選項要像學生常見的誤解，不能明顯離譜，也不能和正確答案意思相同。',
    '4. explanation 說明為什麼正確答案對、其他選項錯在哪裡，100 字以內。',
    '5. start 是逐字稿中講到這個觀念的時間。',
    '6. 用繁體中文，專有名詞可保留英文。題目之間不要重複考同一件事。',
  ].join('\n');
}

/** Moves the right answer to a random position: models tend to put it first. */
function shuffleOptions(options, answerIndex, random = Math.random) {
  const order = options.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return { options: order.map((i) => options[i]), answerIndex: order.indexOf(answerIndex) };
}

/** Model output -> clean questions; anything malformed is dropped, not repaired. */
function normalizeGenerated(parsed, video, random = Math.random) {
  const items = Array.isArray(parsed?.questions) ? parsed.questions : [];
  const limit = video.durationSec ? video.durationSec + 5 : Infinity;
  const questions = [];
  for (const item of items) {
    const prompt = truncate(String(item?.prompt ?? '').trim(), 500);
    const options = Array.isArray(item?.options) ? item.options.map((o) => truncate(String(o ?? '').trim(), 200)) : [];
    const answer = Number(item?.answer ?? item?.answerIndex);
    if (!prompt || options.length < MIN_OPTIONS || options.length > MAX_OPTIONS || options.some((o) => !o)) continue;
    if (new Set(options).size !== options.length || !Number.isInteger(answer) || answer < 0 || answer >= options.length) continue;
    const start = parseClock(item?.start ?? item?.startSec);
    questions.push({
      prompt,
      ...shuffleOptions(options, answer, random),
      explanation: truncate(String(item?.explanation ?? '').trim(), 1000),
      videoId: video._id,
      startSec: start !== null && start <= limit ? Math.floor(start) : null,
    });
  }
  return questions;
}

async function generateQuiz(user, courseId, body = {}) {
  const course = await loadCourse(courseId);
  assertCanManageCourse(user, course);
  if (!body.videoId) throw badRequest('VALIDATION_ERROR', '請選擇要出題的影片');
  const video = await loadCourseVideo(course, body.videoId);
  if (video.processing?.status !== VIDEO_PROCESSING_STATUSES.COMPLETED) throw conflict('VIDEO_NOT_READY', '影片處理完成、有逐字稿之後才能出題');
  const count = Math.min(MAX_AI_QUESTIONS, Math.max(1, Number.parseInt(body.count, 10) || DEFAULT_AI_QUESTIONS));
  if (!llm.isModelProvider()) {
    throw new AppError(503, 'QUIZ_AI_NOT_CONFIGURED', 'AI 出題需要設定語言模型（GEMINI_API_KEY）；也可以按「手動新增」自己出題');
  }
  const segments = await VideoSegment.find({ videoId: String(video._id) }).sort({ startSec: 1 }).select('startSec text').limit(5000).lean();
  if (!segments.length) throw conflict('TRANSCRIPT_EMPTY', '這支影片沒有逐字稿，無法出題');
  let questions = [];
  try {
    const result = await llm.generate({
      system: GENERATE_SYSTEM,
      messages: [{ role: 'user', content: generatePrompt(video, segments, count) }],
      json: true,
      temperature: 0.5,
      timeoutMs: 120_000,
      attemptTimeoutMs: 60_000,
    });
    questions = normalizeGenerated(llm.parseModelJson(result.text), video);
  } catch (error) {
    logger.warn('quiz_generation_failed', { videoId: String(video._id), error: error.message });
    if (error.code === 'ANSWER_PROVIDER_NOT_CONFIGURED') {
      throw new AppError(503, 'QUIZ_AI_NOT_CONFIGURED', 'AI 出題需要設定語言模型（GEMINI_API_KEY）；也可以按「手動新增」自己出題');
    }
    throw new AppError(error.statusCode === 429 ? 429 : 502, 'QUIZ_GENERATION_FAILED', `AI 出題失敗：${error.message}`);
  }
  if (!questions.length) throw new AppError(502, 'QUIZ_GENERATION_FAILED', 'AI 沒有產生可用的題目，請再試一次');
  const quiz = await Quiz.create({
    courseId: course._id,
    videoId: video._id,
    title: truncate(`《${video.title}》隨堂測驗`, 120),
    questions: questions.slice(0, count),
    source: 'ai',
    createdBy: user._id,
  });
  return getQuiz(user, quiz._id);
}

/* ------------------------------------------------------------------ answering */

/** answers: [choice, ...] in question order, or { questionId: choice }. */
function readAnswers(quiz, raw) {
  const choices = quiz.questions.map((q, index) => {
    const value = Array.isArray(raw) ? raw[index] : raw && typeof raw === 'object' ? raw[String(q._id)] : undefined;
    return value === null || value === undefined || value === '' ? null : Number(value);
  });
  const missing = choices.filter((c) => c === null).length;
  if (missing) throw badRequest('QUIZ_INCOMPLETE', `還有 ${missing} 題沒有作答`);
  choices.forEach((choice, index) => {
    if (!Number.isInteger(choice) || choice < 0 || choice >= quiz.questions[index].options.length) {
      throw badRequest('VALIDATION_ERROR', `第 ${index + 1} 題的答案不正確`);
    }
  });
  return choices;
}

/**
 * Grades a submission. Students' tries are stored; a teacher previewing the quiz gets the
 * same graded sheet without anything being saved.
 */
async function submitAttempt(user, quizId, body = {}) {
  const { quiz, course, staff } = await loadVisibleQuiz(user, quizId);
  if (quiz.status !== S.PUBLISHED && !(staff && quiz.status === S.DRAFT)) {
    throw conflict('QUIZ_CLOSED', '這份測驗已經關閉，不能再作答');
  }
  if (!quiz.questions.length) throw badRequest('QUIZ_EMPTY', '測驗還沒有題目');
  const choices = readAnswers(quiz, body.answers);
  const answers = quiz.questions.map((q, index) => ({ questionId: q._id, choice: choices[index], correct: choices[index] === q.answerIndex }));
  const score = answers.filter((a) => a.correct).length;
  if (!isStudent(user)) {
    if (!staff) throw forbidden('QUIZ_ANSWER_DENIED', '只有修課學生可以作答');
    return { ...reviewOf(quiz, { _id: 'preview', answers, score, total: answers.length, createdAt: new Date() }), saved: false };
  }
  const attempt = await QuizAttempt.create({ quizId: quiz._id, courseId: course._id, studentId: user._id, answers, score, total: answers.length });
  return { ...reviewOf(quiz, attempt), saved: true };
}

/* ------------------------------------------------------------------ results */

async function quizResults(user, quizId) {
  const { quiz, course } = await loadManagedQuiz(user, quizId);
  const attempts = await QuizAttempt.find({ quizId: quiz._id }).sort({ createdAt: 1 }).lean();
  const firstBy = new Map();
  const byStudent = new Map();
  for (const attempt of attempts) {
    const key = String(attempt.studentId);
    if (!firstBy.has(key)) firstBy.set(key, attempt);
    const row = byStudent.get(key) || { attempts: 0, bestScore: 0, lastAt: null, total: attempt.total };
    row.attempts += 1;
    row.bestScore = Math.max(row.bestScore, attempt.score);
    row.lastAt = attempt.createdAt;
    byStudent.set(key, row);
  }
  const firsts = [...firstBy.values()];
  const perQuestion = quiz.questions.map((q) => {
    const counts = q.options.map(() => 0);
    let answered = 0;
    let correct = 0;
    for (const attempt of firsts) {
      const answer = attempt.answers.find((a) => sameId(a.questionId, q._id));
      if (!answer) continue;
      answered += 1;
      if (answer.choice < counts.length) counts[answer.choice] += 1;
      if (answer.correct) correct += 1;
    }
    return {
      ...presentQuestion(q, { withAnswer: true }),
      answered,
      correctRate: answered ? Math.round((correct / answered) * 100) : null,
      choiceCounts: counts,
    };
  });
  const students = await User.find({ _id: { $in: [...byStudent.keys()] } }).select('name email').lean();
  const studentBy = new Map(students.map((s) => [String(s._id), s]));
  const enrolled = await Enrollment.countDocuments({ courseId: course._id, status: ENROLLMENT_STATUSES.ACTIVE });
  return {
    quiz: presentQuiz(quiz),
    summary: {
      enrolledCount: enrolled,
      studentCount: firsts.length,
      attemptCount: attempts.length,
      averageFirstPercent: firsts.length ? Math.round((firsts.reduce((sum, a) => sum + a.score / a.total, 0) / firsts.length) * 100) : null,
    },
    questions: perQuestion,
    students: [...byStudent.entries()]
      .map(([id, row]) => ({
        student: studentBy.has(id) ? { id, name: studentBy.get(id).name, email: studentBy.get(id).email } : { id, name: '（已刪除的帳號）', email: '' },
        firstScore: firstBy.get(id).score,
        bestScore: row.bestScore,
        total: row.total,
        attempts: row.attempts,
        lastAt: row.lastAt,
      }))
      .sort((a, b) => a.firstScore - b.firstScore || String(a.student.name).localeCompare(String(b.student.name))),
  };
}

/** Course deletion: quizzes, tries and their notifications go with the course. */
async function purgeCourseQuizzes(courseId) {
  const quizzes = await Quiz.find({ courseId }).select('_id').lean();
  await Promise.all([
    QuizAttempt.deleteMany({ courseId }),
    Notification.deleteMany({ dedupeKey: { $in: quizzes.map((q) => `quiz:${q._id}`) } }),
  ]);
  const { deletedCount } = await Quiz.deleteMany({ courseId });
  return deletedCount;
}

/** Per-quiz numbers for the teacher dashboard of one course. */
async function courseQuizSummary(courseId) {
  const quizzes = await Quiz.find({ courseId, status: { $in: VISIBLE_TO_STUDENTS } }).sort({ publishedAt: -1 }).limit(20).lean();
  const stats = await staffStats(quizzes.map((q) => q._id));
  return quizzes.map((q) => ({
    id: String(q._id),
    title: q.title,
    status: q.status,
    questionCount: q.questions.length,
    ...(stats.get(String(q._id)) || { studentCount: 0, attemptCount: 0, averagePercent: 0 }),
  }));
}

module.exports = {
  listQuizzes,
  listMyQuizzes,
  getQuiz,
  createQuiz,
  updateQuiz,
  publishQuiz,
  closeQuiz,
  deleteQuiz,
  generateQuiz,
  submitAttempt,
  quizResults,
  purgeCourseQuizzes,
  courseQuizSummary,
  normalizeGenerated,
  shuffleOptions,
};
