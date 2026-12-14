'use strict';

/** Daily study goals, weekly true/false quizzes and friends. The model is stubbed at fetch level. */
const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const { env } = require('../src/config/env');
const { resetFriendThrottle } = require('../src/services/friend.service');
const { taipeiDateKey, taipeiWeekStartKey, addDaysToKey, isDateKey } = require('../src/utils/time');

const realFetch = globalThis.fetch;
const savedAnswer = { ...env.answer };
let modelCalls = 0;
let lastPrompt = '';

function stubModel(questions) {
  modelCalls = 0;
  globalThis.fetch = async (url, init) => {
    if (!/generativelanguage\.googleapis\.com/.test(String(url))) return realFetch(url, init);
    modelCalls += 1;
    lastPrompt = String(init.body);
    return new Response(
      JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ questions }) }] } }], usageMetadata: { totalTokenCount: 10 } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
  Object.assign(env.answer, { provider: 'gemini', model: 'model-a', fallbackModels: [], attemptTimeoutMs: 5000, timeoutMs: 15000 });
  env.geminiApiKey = 'test-key';
}

before(h.startServer);
after(h.stopServer);
beforeEach(() => {
  resetFriendThrottle();
  return h.resetDb();
});
afterEach(() => {
  globalThis.fetch = realFetch;
  Object.assign(env.answer, savedAnswer);
  env.geminiApiKey = '';
});

const today = () => taipeiDateKey();

// --- time helpers -----------------------------------------------------------------------------

test('weeks start on Monday in Taipei time', () => {
  // 2026-12-13 is a Sunday: its week began Monday 2026-12-07; 2026-12-14 (Monday) starts a new one.
  assert.equal(taipeiWeekStartKey(new Date('2026-12-13T10:00:00+08:00')), '2026-12-07');
  assert.equal(taipeiWeekStartKey(new Date('2026-12-14T00:30:00+08:00')), '2026-12-14');
  // 23:30 UTC on Sunday is already Monday in Taipei.
  assert.equal(taipeiWeekStartKey(new Date('2026-12-13T23:30:00Z')), '2026-12-14');
  assert.equal(addDaysToKey('2026-12-31', 1), '2027-01-01');
  assert.equal(isDateKey('2026-02-30'), false);
  assert.equal(isDateKey('2026-02-28'), true);
});

// --- study goals ------------------------------------------------------------------------------

test('students plan, tick, annotate and delete daily goals; others cannot touch them', async () => {
  const { token } = await h.createUser('student');
  const other = await h.createUser('student');
  const date = today();

  const created = await h.call('POST', '/api/study-goals', { token, body: { date, title: '複習 3NF', content: '第 2 講', startTime: '20:00' } });
  assert.equal(created.status, 201);
  const goalId = created.body.data.id;
  assert.equal(created.body.data.isDone, false);

  const month = await h.call('GET', '/api/study-goals', { token, query: undefined });
  assert.equal(month.status, 200);
  assert.deepEqual(month.body.data.days[date], { total: 1, done: 0 });

  const ticked = await h.call('PATCH', `/api/study-goals/${goalId}`, { token, body: { isDone: true, note: 'BCNF 還不太懂' } });
  assert.equal(ticked.body.data.isDone, true);
  assert.equal(ticked.body.data.note, 'BCNF 還不太懂');
  assert.ok(ticked.body.data.doneAt);

  const untick = await h.call('PATCH', `/api/study-goals/${goalId}`, { token, body: { isDone: false } });
  assert.equal(untick.body.data.doneAt, null);

  // Another student gets 404, not 403: the goal's existence is private.
  assert.equal((await h.call('PATCH', `/api/study-goals/${goalId}`, { token: other.token, body: { isDone: true } })).status, 404);
  assert.equal((await h.call('DELETE', `/api/study-goals/${goalId}`, { token: other.token })).status, 404);

  assert.equal((await h.call('DELETE', `/api/study-goals/${goalId}`, { token })).status, 200);
  const after = await h.call('GET', '/api/study-goals', { token });
  assert.equal(after.body.data.items.length, 0);
});

test('goal input is validated', async () => {
  const { token } = await h.createUser('student');
  const date = today();
  const bad = async (body) => (await h.call('POST', '/api/study-goals', { token, body })).status;
  assert.equal(await bad({ date: '2026-13-01', title: 'x' }), 400);
  assert.equal(await bad({ date, title: '   ' }), 400);
  assert.equal(await bad({ date, title: 'x'.repeat(101) }), 400);
  assert.equal(await bad({ date, title: 'ok', startTime: '25:99' }), 400);
  assert.equal(await bad({ date, title: 'ok', courseId: '665f0c0f2a8b4c3d2e1f0a9b' }), 422); // not enrolled
  assert.equal((await h.call('GET', '/api/study-goals', { token, raw: undefined })).status, 200);
});

test('a goal can link a course the student joined and a video of it', async () => {
  const teacher = await h.createUser('teacher');
  const { user, token } = await h.createUser('student');
  const course = await h.createCourse(teacher.user);
  await h.enroll(user, course);
  const video = await h.createProcessedVideo(course, teacher.user, ['第一段內容足夠長的逐字稿文字。']);
  const res = await h.call('POST', '/api/study-goals', { token, body: { date: today(), title: '看第一講', courseId: String(course._id), videoId: String(video._id) } });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.courseId, String(course._id));
  assert.equal(res.body.data.videoId, String(video._id));

  // A video of some other course is refused, whether or not it exists there.
  const elsewhere = await h.createProcessedVideo(await h.createCourse(teacher.user), teacher.user, ['別門課的影片逐字稿，這位學生沒有修。']);
  const refused = await h.call('POST', '/api/study-goals', { token, body: { date: today(), title: '別門課', courseId: String(course._id), videoId: String(elsewhere._id) } });
  assert.equal(refused.status, 404);
  assert.equal(refused.body.error.code, 'VIDEO_NOT_IN_COURSE');
});

test('unfinished goals carry over to the next day, finished ones stay', async () => {
  const { token } = await h.createUser('student');
  const date = '2026-12-12';
  const a = await h.call('POST', '/api/study-goals', { token, body: { date, title: '未完成' } });
  const b = await h.call('POST', '/api/study-goals', { token, body: { date, title: '已完成' } });
  await h.call('PATCH', `/api/study-goals/${b.body.data.id}`, { token, body: { isDone: true } });
  const moved = await h.call('POST', '/api/study-goals/carry-over', { token, body: { from: date } });
  assert.equal(moved.body.data.moved, 1);
  assert.equal(moved.body.data.to, '2026-12-13');
  const list = await h.call('GET', '/api/study-goals', { token, raw: undefined });
  assert.ok(list.status === 200);
  const range = await h.call('GET', '/api/study-goals?from=2026-12-12&to=2026-12-13', { token });
  const byId = Object.fromEntries(range.body.data.items.map((g) => [g.id, g.date]));
  assert.equal(byId[a.body.data.id], '2026-12-13');
  assert.equal(byId[b.body.data.id], '2026-12-12');
});

test('study planner routes are for students only', async () => {
  const teacher = await h.createUser('teacher');
  assert.equal((await h.call('GET', '/api/study-goals', { token: teacher.token })).status, 403);
  assert.equal((await h.call('GET', '/api/friends', { token: teacher.token })).status, 403);
  assert.equal((await h.call('GET', '/api/weekly-quizzes', { token: teacher.token })).status, 403);
  assert.equal((await h.call('GET', '/api/study-goals', {})).status, 401);
});

// --- weekly quiz ------------------------------------------------------------------------------

const LONG_TEXTS = [
  '外來鍵最重要的功能是維持參考完整性，資料庫會檢查參考的值真的存在於另一張表，若不存在就會拒絕這筆新增或修改，也可以設定刪除時一併刪除相關資料。',
  '交易必須滿足 ACID：原子性代表要嘛全部完成要嘛全部不做，一致性代表交易前後資料都符合限制，隔離性代表同時執行的交易互不干擾，持久性代表提交後資料不會遺失。',
  '第三正規化要求非主鍵欄位不可以相依於其他非主鍵欄位，以避免傳遞相依造成的更新異常，常見的做法是把相依的欄位拆到另一張表，再用外來鍵連結起來。',
];

async function studiedStudent() {
  const teacher = await h.createUser('teacher');
  const student = await h.createUser('student');
  const course = await h.createCourse(teacher.user);
  await h.enroll(student.user, course);
  const video = await h.createProcessedVideo(course, teacher.user, LONG_TEXTS, { title: '資料庫第一講' });
  await h.models.UsageLog.create({ userId: student.user._id, courseId: course._id, event: 'watch', durationSec: 600, metadata: { videoId: String(video._id) } });
  return { student, course, video };
}

const MODEL_QUESTIONS = Array.from({ length: 6 }, (_, i) => ({
  statement: `這是第 ${i + 1} 題的敘述，內容與影片有關`,
  answer: i % 2 === 0,
  explanation: `因為影片提到第 ${i + 1} 點`,
  source: 'V1',
}));

test('a quiz is built from this week\'s watched video, hides answers, and grades attempts', async () => {
  const { student, video } = await studiedStudent();
  stubModel(MODEL_QUESTIONS);

  const made = await h.call('POST', '/api/weekly-quizzes/generate', { token: student.token, body: {} });
  assert.equal(made.status, 201);
  const quiz = made.body.data.quiz;
  assert.equal(quiz.questions.length, 6);
  assert.equal(quiz.review, null);
  assert.ok(quiz.questions.every((q) => !('answer' in q) && !('explanation' in q)), 'answers must not leak before an attempt');
  assert.equal(quiz.questions[0].videoId, String(video._id));
  assert.equal(quiz.weekStart, taipeiWeekStartKey());

  const wrong = await h.call('POST', `/api/weekly-quizzes/${quiz.id}/attempts`, { token: student.token, body: { answers: { [quiz.questions[0].id]: true } } });
  assert.equal(wrong.status, 400); // unanswered questions

  // Answer every question "true": the stub's even-indexed statements (0, 2, 4) are true.
  const answers = Object.fromEntries(quiz.questions.map((q) => [q.id, true]));
  const graded = await h.call('POST', `/api/weekly-quizzes/${quiz.id}/attempts`, { token: student.token, body: { answers } });
  assert.equal(graded.status, 200);
  assert.equal(graded.body.data.lastAttempt.score, 3);
  assert.equal(graded.body.data.review.filter((r) => r.correct).length, 3);
  assert.ok(graded.body.data.review[1].explanation.includes('第 2 點'));

  const again = await h.call('POST', '/api/weekly-quizzes/generate', { token: student.token, body: {} });
  assert.equal(again.status, 200);
  assert.equal(again.body.data.created, false);
  assert.equal(modelCalls, 1, 'an existing quiz must not call the model again');
});

test('quiz generation includes the AI questions asked this week', async () => {
  const { student, course } = await studiedStudent();
  await h.models.Question.create({ userId: student.user._id, courseId: course._id, question: '外來鍵是什麼？', answer: '外來鍵用來維持兩張表之間的參考完整性。', status: 'answered' });
  stubModel(MODEL_QUESTIONS);
  const made = await h.call('POST', '/api/weekly-quizzes/generate', { token: student.token, body: {} });
  assert.equal(made.status, 201);
  assert.equal(made.body.data.quiz.sourceSummary.qa, 1);
  assert.equal(made.body.data.quiz.sourceSummary.videos, 1);
  assert.ok(lastPrompt.includes('外來鍵是什麼'), 'the AI question must be part of the material');
  assert.ok(lastPrompt.includes('維持參考完整性'), 'the watched transcript must be part of the material');
  const list = await h.call('GET', '/api/weekly-quizzes', { token: student.token });
  assert.equal(list.body.data.items[0].questionCount, 6);
});

test('only the stretches that were played, and only this week\'s AI questions, are used', async () => {
  const teacher = await h.createUser('teacher');
  const student = await h.createUser('student');
  const course = await h.createCourse(teacher.user);
  await h.enroll(student.user, course);
  const played = '索引可以加速查詢，因為資料庫不必逐列掃描整張表，而是沿著 B 樹快速找到符合條件的資料列；但是索引也會讓新增與修改變慢，因為每次異動都要同步維護索引。'.repeat(3);
  const skipped = '視圖是儲存起來的查詢，本身不存放資料，每次使用時才執行底層的查詢結果。';
  const video = await h.createProcessedVideo(course, teacher.user, [played, skipped], { title: '索引與視圖' });
  await h.models.UsageLog.create({ userId: student.user._id, courseId: course._id, event: 'watch', durationSec: 30, metadata: { videoId: String(video._id) } });
  await h.models.Enrollment.updateOne({ studentId: student.user._id, courseId: course._id }, { $set: { videoStates: [{ videoId: video._id, watchedRanges: [{ start: 0, end: 30 }], coveredSec: 30 }] } });
  await h.models.Question.create({ userId: student.user._id, courseId: course._id, question: '上個月問的舊問題', answer: '舊答案', status: 'answered', askedAt: new Date(Date.now() - 20 * 86400000) });

  stubModel(MODEL_QUESTIONS);
  lastPrompt = '';
  const res = await h.call('POST', '/api/weekly-quizzes/generate', { token: student.token, body: {} });
  assert.equal(res.status, 201);
  assert.ok(lastPrompt.includes('索引可以加速查詢'));
  assert.ok(!lastPrompt.includes('視圖是儲存起來的查詢'), 'unplayed parts of a video must not be quizzed');
  assert.ok(!lastPrompt.includes('上個月問的舊問題'), 'questions from other weeks must not be used');
});

test('no study material means a clear 422 and no model call', async () => {
  const { token } = await h.createUser('student');
  stubModel(MODEL_QUESTIONS);
  const res = await h.call('POST', '/api/weekly-quizzes/generate', { token, body: {} });
  assert.equal(res.status, 422);
  assert.equal(res.body.error.code, 'NO_STUDY_MATERIAL');
  assert.equal(modelCalls, 0);
});

test('without a configured model the quiz says so instead of inventing questions', async () => {
  const { student } = await studiedStudent();
  const res = await h.call('POST', '/api/weekly-quizzes/generate', { token: student.token, body: {} });
  assert.equal(res.status, 503);
  assert.equal(res.body.error.code, 'QUIZ_PROVIDER_NOT_CONFIGURED');
});

test('malformed model output is dropped; too few valid questions fails cleanly', async () => {
  const { student } = await studiedStudent();
  stubModel([
    { statement: '只有一題合格的敘述內容', answer: true, explanation: 'ok', source: 'V1' },
    { statement: '答案不是布林值的題目敘述', answer: 'yes', explanation: 'bad', source: 'V1' },
    { statement: '短', answer: true, explanation: 'too short', source: 'V1' },
  ]);
  const res = await h.call('POST', '/api/weekly-quizzes/generate', { token: student.token, body: {} });
  assert.equal(res.status, 502);
  assert.equal(res.body.error.code, 'QUIZ_GENERATION_FAILED');
  assert.equal(await h.models.WeeklyQuiz.countDocuments({}), 0);

  // Failed runs cost tokens too: they are logged, and five a day is the end of it.
  const log = await h.models.UsageLog.findOne({ userId: student.user._id, event: 'weekly_quiz_generate' }).lean();
  assert.equal(log.metadata.ok, false);
  assert.equal(log.metadata.totalTokens, 20); // two model calls of 10
  for (let i = 0; i < 4; i += 1) assert.equal((await h.call('POST', '/api/weekly-quizzes/generate', { token: student.token, body: {} })).status, 502);
  const calls = modelCalls;
  const capped = await h.call('POST', '/api/weekly-quizzes/generate', { token: student.token, body: {} });
  assert.equal(capped.status, 429);
  assert.equal(capped.body.error.code, 'QUIZ_DAILY_LIMIT');
  assert.equal(modelCalls, calls);
});

test('clicking twice generates once', async () => {
  const { student } = await studiedStudent();
  stubModel(MODEL_QUESTIONS);
  const results = await Promise.all([1, 2, 3].map(() => h.call('POST', '/api/weekly-quizzes/generate', { token: student.token, body: {} })));
  assert.equal(modelCalls, 1);
  assert.equal(results.filter((r) => r.status === 201).length, 1);
  assert.equal(await h.models.WeeklyQuiz.countDocuments({}), 1);
});

test('weekly quizzes and the teacher\'s course quizzes live side by side', async () => {
  const { student, course } = await studiedStudent();
  stubModel(MODEL_QUESTIONS);
  const weekly = (await h.call('POST', '/api/weekly-quizzes/generate', { token: student.token, body: {} })).body.data.quiz;
  const teacher = await h.models.User.findById(course.teacherId);
  await Promise.all([h.models.Quiz.init(), h.models.WeeklyQuiz.init()]);
  for (const title of ['小考一', '小考二']) await h.models.Quiz.create({ courseId: course._id, title, createdBy: teacher._id, status: 'published', questions: [{ prompt: '題目', options: ['甲', '乙'], answerIndex: 0 }] });
  const listed = await h.call('GET', `/api/courses/${course._id}/quizzes`, { token: student.token });
  assert.deepEqual(listed.body.data.map((q) => q.title).sort(), ['小考一', '小考二'].sort());
  assert.equal((await h.call('GET', `/api/quizzes/${weekly.id}`, { token: student.token })).status, 404);
  assert.equal((await h.call('GET', '/api/weekly-quizzes', { token: student.token })).body.data.items.length, 1);
});

test('regenerating replaces the questions, clears attempts, and is capped', async () => {
  const { student } = await studiedStudent();
  stubModel(MODEL_QUESTIONS);
  const first = (await h.call('POST', '/api/weekly-quizzes/generate', { token: student.token, body: {} })).body.data.quiz;
  const answers = Object.fromEntries(first.questions.map((q) => [q.id, true]));
  await h.call('POST', `/api/weekly-quizzes/${first.id}/attempts`, { token: student.token, body: { answers } });

  const second = await h.call('POST', '/api/weekly-quizzes/generate', { token: student.token, body: { regenerate: true } });
  assert.equal(second.status, 201);
  assert.equal(second.body.data.quiz.id, first.id);
  assert.equal(second.body.data.quiz.attemptCount, 0);
  assert.notDeepEqual(second.body.data.quiz.questions.map((q) => q.id), first.questions.map((q) => q.id));

  assert.equal((await h.call('POST', '/api/weekly-quizzes/generate', { token: student.token, body: { regenerate: true } })).status, 201);
  const capped = await h.call('POST', '/api/weekly-quizzes/generate', { token: student.token, body: { regenerate: true } });
  assert.equal(capped.status, 429);
  assert.equal(capped.body.error.code, 'QUIZ_REGENERATE_LIMIT');
});

test('quizzes belong to their owner', async () => {
  const { student } = await studiedStudent();
  const other = await h.createUser('student');
  stubModel(MODEL_QUESTIONS);
  const quiz = (await h.call('POST', '/api/weekly-quizzes/generate', { token: student.token, body: {} })).body.data.quiz;
  assert.equal((await h.call('GET', `/api/weekly-quizzes/${quiz.id}`, { token: other.token })).status, 404);
  assert.equal((await h.call('POST', `/api/weekly-quizzes/${quiz.id}/attempts`, { token: other.token, body: { answers: {} } })).status, 404);
  assert.equal((await h.call('POST', '/api/weekly-quizzes/generate', { token: student.token, body: { week: 'last-year' } })).status, 400);
});

// --- friends ----------------------------------------------------------------------------------

const codeOf = async (token) => (await h.call('GET', '/api/friends/code', { token })).body.data.friendCode;

test('every student gets one stable, well-formed friend code', async () => {
  const a = await h.createUser('student');
  const b = await h.createUser('student');
  const codeA = await codeOf(a.token);
  assert.match(codeA, /^FF-[A-HJKMNPQRTUVWXY346789]{6}$/);
  assert.equal(await codeOf(a.token), codeA);
  assert.notEqual(await codeOf(b.token), codeA);
});

test('request → accept makes friends who see each other\'s numbers, and only numbers', async () => {
  const a = await h.createUser('student', { name: '小明' });
  const b = await h.createUser('student', { name: '小華' });
  await h.models.StudyGoal.create({ userId: b.user._id, date: today(), title: '這是私人的目標標題', note: '私人註解', isDone: true, doneAt: new Date() });
  await h.models.UsageLog.create({ userId: b.user._id, event: 'watch', durationSec: 1800, metadata: { videoId: 'x' } });
  await h.models.CheckIn.create({ userId: b.user._id, day: today(), reason: 'focus' });

  const sent = await h.call('POST', '/api/friends/requests', { token: a.token, body: { code: (await codeOf(b.token)).toLowerCase() } });
  assert.equal(sent.status, 201);
  assert.equal(sent.body.data.status, 'pending');

  // The receiver is notified and sees the incoming request.
  const bList = (await h.call('GET', '/api/friends', { token: b.token })).body.data;
  assert.equal(bList.incoming.length, 1);
  assert.equal(bList.incoming[0].user.name, '小明');
  assert.equal(bList.friends.length, 0);
  const notice = await h.models.Notification.findOne({ recipientId: b.user._id, source: 'friend_request' });
  assert.ok(notice);

  // Until accepted, the requester sees no progress.
  assert.equal((await h.call('GET', '/api/friends', { token: a.token })).body.data.friends.length, 0);

  assert.equal((await h.call('POST', `/api/friends/requests/${bList.incoming[0].id}/accept`, { token: b.token })).status, 200);
  const aList = (await h.call('GET', '/api/friends', { token: a.token })).body.data;
  assert.equal(aList.friends.length, 1);
  const progress = aList.friends[0].progress;
  assert.equal(progress.weekWatchMinutes >= 0, true);
  assert.deepEqual(progress.todayGoals, { total: 1, done: 1 });
  // The same number the friend sees on their own 專注打卡 page.
  assert.equal(progress.streakDays, 1);
  assert.equal((await h.call('GET', '/api/focus', { token: b.token })).body.data.streak, progress.streakDays);
  const text = JSON.stringify(aList);
  assert.ok(!text.includes('私人'), 'goal titles and notes must never reach a friend');
  assert.ok(!text.includes(b.user.email), 'emails must never reach a friend');
  assert.ok(await h.models.Notification.findOne({ recipientId: a.user._id, source: 'friend_accepted' }));
});

test('adding someone who already asked you makes you friends at once', async () => {
  const a = await h.createUser('student');
  const b = await h.createUser('student');
  await h.call('POST', '/api/friends/requests', { token: a.token, body: { code: await codeOf(b.token) } });
  const back = await h.call('POST', '/api/friends/requests', { token: b.token, body: { code: await codeOf(a.token) } });
  assert.equal(back.body.data.status, 'accepted');
  assert.equal((await h.call('GET', '/api/friends', { token: a.token })).body.data.friends.length, 1);
});

test('friend request edge cases', async () => {
  const a = await h.createUser('student');
  const b = await h.createUser('student');
  const teacher = await h.createUser('teacher');
  const send = (token, code) => h.call('POST', '/api/friends/requests', { token, body: { code } });

  assert.equal((await send(a.token, await codeOf(a.token))).status, 400); // yourself
  assert.equal((await send(a.token, 'nonsense')).status, 400);
  assert.equal((await send(a.token, 'FF-AAAAAA')).status, 404);
  // Staff accounts have no code and are never findable.
  await h.models.User.updateOne({ _id: teacher.user._id }, { $set: { friendCode: 'FF-TTTTTT' } });
  assert.equal((await send(a.token, 'FF-TTTTTT')).status, 404);

  const code = await codeOf(b.token);
  assert.equal((await send(a.token, code)).status, 201);
  assert.equal((await send(a.token, code)).status, 409); // already sent
  const incoming = (await h.call('GET', '/api/friends', { token: b.token })).body.data.incoming[0];
  await h.call('POST', `/api/friends/requests/${incoming.id}/accept`, { token: b.token });
  assert.equal((await send(a.token, code)).status, 409); // already friends
  // A stranger cannot accept or cancel someone else's request.
  const c = await h.createUser('student');
  const d = await h.createUser('student');
  await send(c.token, await codeOf(d.token));
  const pending = (await h.call('GET', '/api/friends', { token: d.token })).body.data.incoming[0];
  assert.equal((await h.call('POST', `/api/friends/requests/${pending.id}/accept`, { token: a.token })).status, 404);
  assert.equal((await h.call('DELETE', `/api/friends/requests/${pending.id}`, { token: a.token })).status, 404);
  // The requester can cancel; the receiver can decline.
  assert.equal((await h.call('DELETE', `/api/friends/requests/${pending.id}`, { token: c.token })).status, 200);
});

test('either side can unfriend, and progress disappears for both', async () => {
  const a = await h.createUser('student');
  const b = await h.createUser('student');
  await h.call('POST', '/api/friends/requests', { token: a.token, body: { code: await codeOf(b.token) } });
  const pending = (await h.call('GET', '/api/friends', { token: b.token })).body.data.incoming[0];
  await h.call('POST', `/api/friends/requests/${pending.id}/accept`, { token: b.token });
  const friendship = (await h.call('GET', '/api/friends', { token: a.token })).body.data.friends[0];
  assert.equal((await h.call('DELETE', `/api/friends/${friendship.friendshipId}`, { token: b.token })).status, 200);
  assert.equal((await h.call('GET', '/api/friends', { token: a.token })).body.data.friends.length, 0);
  assert.equal((await h.call('DELETE', `/api/friends/${friendship.friendshipId}`, { token: a.token })).status, 404);
});

test('guessing friend codes is rate limited', async () => {
  const a = await h.createUser('student');
  let last;
  for (let i = 0; i < 11; i += 1) last = await h.call('POST', '/api/friends/requests', { token: a.token, body: { code: 'FF-AAAAAA' } });
  assert.equal(last.status, 429);
  assert.equal(last.body.error.code, 'FRIEND_LOOKUP_THROTTLED');
});
