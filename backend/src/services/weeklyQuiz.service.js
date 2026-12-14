'use strict';

const crypto = require('crypto');
const WeeklyQuiz = require('../models/weeklyQuiz.model');
const UsageLog = require('../models/usageLog.model');
const Enrollment = require('../models/enrollment.model');
const Video = require('../models/video.model');
const VideoSegment = require('../models/videoSegment.model');
const Question = require('../models/question.model');
const { USAGE_EVENTS, QUESTION_STATUSES } = require('../constants/enums');
const { AppError, badRequest, notFound, conflict, unprocessable, tooMany } = require('../utils/appError');
const { assertObjectId } = require('../utils/objectId');
const { taipeiWeekStartKey, addDaysToKey, startOfTaipeiDateKey, startOfTaipeiDay } = require('../utils/time');
const llm = require('./llmClient.service');
const { recordUsage } = require('./usageLog.service');
const { assertWithinTokenBudget } = require('./askLimits.service');
const logger = require('../utils/logger');

const MIN_QUESTIONS = 5;
const MAX_QUESTIONS = 10;
const MAX_GENERATIONS_PER_WEEK = 3;
// Counts every run the model answered, also the ones without usable questions.
const MAX_RUNS_PER_DAY = 5;
const MAX_ATTEMPTS_KEPT = 20;
const MIN_MATERIAL_CHARS = 200;
const VIDEO_CHAR_BUDGET = 2600;
const TOTAL_CHAR_BUDGET = 9000;
const MAX_QA_ITEMS = 8;

function weekRange(weekStart) {
  return { from: startOfTaipeiDateKey(weekStart), to: startOfTaipeiDateKey(addDaysToKey(weekStart, 7)) };
}

/** Which week a request means: this week (default) or the previous one. */
function resolveWeekStart(week, now = new Date()) {
  const current = taipeiWeekStartKey(now);
  if (week === undefined || week === null || week === 'current') return current;
  if (week === 'previous') return addDaysToKey(current, -7);
  throw badRequest('VALIDATION_ERROR', 'week 只能是 current 或 previous', { field: 'week' });
}

function overlaps(segment, ranges) {
  if (!ranges.length) return true;
  const start = segment.startSec ?? 0;
  const end = segment.endSec ?? start;
  return ranges.some((r) => r.start < end && r.end > start);
}

/**
 * What the student actually did that week: the stretches of videos they played and the AI
 * answers they asked for. Returns labelled blocks the model can cite, plus a summary.
 */
async function gatherMaterial(user, weekStart) {
  const { from, to } = weekRange(weekStart);
  const logs = await UsageLog.find({ userId: user._id, event: USAGE_EVENTS.WATCH, timestamp: { $gte: from, $lt: to } })
    .select('courseId metadata')
    .lean();
  const videoCourse = new Map();
  for (const log of logs) {
    const videoId = log.metadata?.videoId;
    if (videoId && !videoCourse.has(videoId)) videoCourse.set(videoId, log.courseId ? String(log.courseId) : null);
  }
  const videoIds = [...videoCourse.keys()];

  const blocks = [];
  let budget = TOTAL_CHAR_BUDGET;
  if (videoIds.length) {
    const [videos, enrollments] = await Promise.all([
      Video.find({ _id: { $in: videoIds }, deletedAt: null }).select('title').lean(),
      Enrollment.find({ studentId: user._id }).select('videoStates').lean(),
    ]);
    const rangesByVideo = new Map();
    for (const enrollment of enrollments) {
      for (const state of enrollment.videoStates || []) rangesByVideo.set(String(state.videoId), state.watchedRanges || []);
    }
    for (const video of videos) {
      if (budget <= 0) break;
      const segments = await VideoSegment.find({ videoId: String(video._id) }).sort({ startSec: 1 }).select('text startSec endSec').lean();
      const ranges = rangesByVideo.get(String(video._id)) || [];
      const text = segments
        .filter((s) => s.text && overlaps(s, ranges))
        .map((s) => s.text)
        .join(' ')
        .slice(0, Math.min(VIDEO_CHAR_BUDGET, budget));
      if (text.length < 40) continue;
      budget -= text.length;
      blocks.push({
        label: `V${blocks.filter((b) => b.type === 'video').length + 1}`,
        type: 'video',
        title: video.title,
        videoId: String(video._id),
        courseId: videoCourse.get(String(video._id)) || null,
        text,
      });
    }
  }

  const qaRows = await Question.find({
    userId: user._id,
    status: QUESTION_STATUSES.ANSWERED,
    askedAt: { $gte: from, $lt: to },
    answer: { $ne: '' },
  })
    .sort({ askedAt: -1 })
    .limit(MAX_QA_ITEMS)
    .select('question answer')
    .lean();
  qaRows.forEach((row, index) => {
    if (budget <= 0) return;
    const text = `問：${row.question}\n答：${row.answer}`.slice(0, Math.min(700, budget));
    budget -= text.length;
    blocks.push({ label: `Q${index + 1}`, type: 'qa', title: '我問過 AI 助教的問題', text });
  });

  return {
    blocks,
    summary: {
      videos: blocks.filter((b) => b.type === 'video').length,
      qa: blocks.filter((b) => b.type === 'qa').length,
      chars: blocks.reduce((sum, b) => sum + b.text.length, 0),
    },
  };
}

function buildPrompt(blocks) {
  const system = [
    '你是大學課程的學習助教，要根據學生「這週實際學過的內容」出是非題，幫助他複習。',
    '規則：',
    `1. 出 ${MIN_QUESTIONS} 到 ${MAX_QUESTIONS} 題是非題；內容少時出 ${MIN_QUESTIONS} 題即可，不要硬湊。`,
    '2. 每題必須能從提供的內容直接判斷對錯，不可使用內容以外的知識，不可出模稜兩可的題目。',
    '3. 正確與錯誤的題數要大致均衡；錯誤的題目要是「看起來合理但與內容不符」的敘述（例如把概念、數字或因果顛倒），不可只是加上「不」字。',
    '4. 每題一個完整的繁體中文陳述句，不超過 80 字；不要在題目裡暴露答案。',
    '5. explanation 用一到兩句話說明為什麼對或錯。',
    '6. source 填該題依據的內容代號（例如 V1 或 Q2）。',
    '只輸出 JSON：{"questions":[{"statement":"…","answer":true,"explanation":"…","source":"V1"}]}，不要輸出其他文字。',
  ].join('\n');
  const material = blocks.map((b) => `【${b.label}｜${b.title}】\n${b.text}`).join('\n\n');
  return { system, messages: [{ role: 'user', content: `這週的學習內容如下：\n\n${material}` }] };
}

/** Keeps only well-formed questions whose source is one of the blocks we sent. */
function sanitizeQuestions(raw, blocks) {
  const list = Array.isArray(raw?.questions) ? raw.questions : [];
  const byLabel = new Map(blocks.map((b) => [b.label, b]));
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (!item || typeof item.statement !== 'string' || typeof item.answer !== 'boolean') continue;
    const statement = item.statement.trim();
    if (statement.length < 6 || statement.length > 200 || seen.has(statement)) continue;
    const block = byLabel.get(String(item.source || '').trim().toUpperCase()) || null;
    seen.add(statement);
    out.push({
      id: crypto.randomBytes(4).toString('hex'),
      statement,
      answer: item.answer,
      explanation: typeof item.explanation === 'string' ? item.explanation.trim().slice(0, 300) : '',
      sourceType: block?.type === 'qa' ? 'qa' : 'video',
      sourceTitle: block?.title || '',
      courseId: block?.courseId || null,
      videoId: block?.videoId || null,
    });
    if (out.length >= MAX_QUESTIONS) break;
  }
  return out;
}

// Students with a generation in progress (one server process): a second click must not pay twice.
const running = new Set();

/** Daily cap and monthly token budget, checked before the model is called. */
async function assertMayGenerate(user) {
  const runs = await UsageLog.countDocuments({ userId: user._id, event: USAGE_EVENTS.WEEKLY_QUIZ_GENERATE, timestamp: { $gte: startOfTaipeiDay() } });
  if (runs >= MAX_RUNS_PER_DAY) throw tooMany('QUIZ_DAILY_LIMIT', `今天已經請 AI 出題 ${MAX_RUNS_PER_DAY} 次了，明天再試`);
  await assertWithinTokenBudget(user);
}

async function generateQuestions(user, blocks) {
  const { system, messages } = buildPrompt(blocks);
  let parsed = null;
  let model = null;
  let totalTokens = 0;
  try {
    for (let attempt = 1; attempt <= 2 && !parsed; attempt += 1) {
      const result = await llm.generate({ system, messages, json: true, temperature: 0.4, timeoutMs: 45000 });
      model = result.model || llm.activeModel().model;
      totalTokens += result.usage?.totalTokens || 0;
      const candidate = sanitizeQuestions(llm.parseModelJson(result.text), blocks);
      if (candidate.length >= MIN_QUESTIONS) parsed = { questions: candidate, model };
      else logger.warn('quiz_generation_too_few_questions', { attempt, got: candidate.length });
    }
  } finally {
    if (model) await recordUsage({ userId: user._id, event: USAGE_EVENTS.WEEKLY_QUIZ_GENERATE, metadata: { model, totalTokens, ok: Boolean(parsed) } });
  }
  if (!parsed) throw new AppError(502, 'QUIZ_GENERATION_FAILED', 'AI 這次沒有產生足夠的題目，請稍後再試一次');
  return parsed;
}

function presentSummary(quiz) {
  const scores = quiz.attempts.map((a) => a.score);
  return {
    id: String(quiz._id),
    weekStart: quiz.weekStart,
    questionCount: quiz.questions.length,
    attemptCount: quiz.attempts.length,
    lastScore: quiz.attempts.length ? quiz.attempts[quiz.attempts.length - 1].score : null,
    bestScore: scores.length ? Math.max(...scores) : null,
    createdAt: quiz.createdAt,
  };
}

/** Questions never carry the answer; the review of the latest attempt does. */
function presentQuiz(quiz) {
  const last = quiz.attempts[quiz.attempts.length - 1] || null;
  const questions = quiz.questions.map((q) => ({
    id: q.id,
    statement: q.statement,
    sourceType: q.sourceType,
    sourceTitle: q.sourceTitle,
    courseId: q.courseId || null,
    videoId: q.videoId || null,
  }));
  const review = last
    ? quiz.questions.map((q) => ({
        id: q.id,
        yourAnswer: last.answers?.[q.id] ?? null,
        correct: last.answers?.[q.id] === q.answer,
        answer: q.answer,
        explanation: q.explanation,
      }))
    : null;
  return {
    ...presentSummary(quiz),
    generationCount: quiz.generationCount,
    canRegenerate: quiz.generationCount < MAX_GENERATIONS_PER_WEEK,
    sourceSummary: quiz.sourceSummary || {},
    questions,
    lastAttempt: last ? { score: last.score, total: last.total, takenAt: last.takenAt } : null,
    review,
  };
}

async function listQuizzes(user, now = new Date()) {
  const quizzes = await WeeklyQuiz.find({ userId: user._id }).sort({ weekStart: -1 }).limit(8).lean();
  const current = taipeiWeekStartKey(now);
  return {
    currentWeekStart: current,
    previousWeekStart: addDaysToKey(current, -7),
    items: quizzes.map((q) => presentSummary({ ...q, questions: q.questions || [], attempts: q.attempts || [] })),
  };
}

async function getQuiz(user, quizId) {
  const quiz = await WeeklyQuiz.findOne({ _id: assertObjectId(quizId, 'quizId'), userId: user._id });
  if (!quiz) throw notFound('NOT_FOUND', '找不到這份測驗');
  return presentQuiz(quiz);
}

/**
 * Builds (or, with regenerate, rebuilds) the quiz of a week from what the student studied.
 * An existing quiz is returned as is, so a double click never spends model calls twice.
 */
async function generateQuiz(user, options = {}, now = new Date()) {
  const key = String(user._id);
  if (running.has(key)) throw conflict('QUIZ_GENERATION_RUNNING', '正在出題，請稍候');
  running.add(key);
  try {
    return await buildQuiz(user, options, now);
  } finally {
    running.delete(key);
  }
}

async function buildQuiz(user, { week, regenerate = false }, now) {
  const weekStart = resolveWeekStart(week, now);
  const existing = await WeeklyQuiz.findOne({ userId: user._id, weekStart });
  if (existing && !regenerate) return { created: false, quiz: presentQuiz(existing) };
  if (existing && existing.generationCount >= MAX_GENERATIONS_PER_WEEK) {
    throw tooMany('QUIZ_REGENERATE_LIMIT', `每週的測驗最多重新產生 ${MAX_GENERATIONS_PER_WEEK - 1} 次`);
  }
  if (!llm.isModelProvider()) throw new AppError(503, 'QUIZ_PROVIDER_NOT_CONFIGURED', '尚未設定 AI 模型，目前無法產生測驗');
  await assertMayGenerate(user);

  const material = await gatherMaterial(user, weekStart);
  if (material.summary.chars < MIN_MATERIAL_CHARS) {
    throw unprocessable('NO_STUDY_MATERIAL', week === 'previous' ? '上週沒有足夠的學習紀錄可以出題' : '這週還沒有足夠的學習紀錄，先看幾支影片或問 AI 助教幾個問題再回來吧');
  }
  const { questions, model } = await generateQuestions(user, material.blocks);

  let quiz = existing;
  if (quiz) {
    quiz.questions = questions;
    quiz.attempts = [];
    quiz.generationCount += 1;
    quiz.sourceSummary = material.summary;
    quiz.model = model;
    await quiz.save();
  } else {
    try {
      quiz = await WeeklyQuiz.create({ userId: user._id, weekStart, questions, sourceSummary: material.summary, model });
    } catch (error) {
      if (error?.code !== 11000) throw error;
      // A concurrent request created it first: hand that one back.
      quiz = await WeeklyQuiz.findOne({ userId: user._id, weekStart });
      return { created: false, quiz: presentQuiz(quiz) };
    }
  }
  return { created: true, quiz: presentQuiz(quiz) };
}

async function submitAttempt(user, quizId, body = {}) {
  const quiz = await WeeklyQuiz.findOne({ _id: assertObjectId(quizId, 'quizId'), userId: user._id });
  if (!quiz) throw notFound('NOT_FOUND', '找不到這份測驗');
  const given = body.answers;
  if (!given || typeof given !== 'object' || Array.isArray(given)) throw badRequest('VALIDATION_ERROR', '請以 { 題目 id: true/false } 的格式作答', { field: 'answers' });
  const answers = {};
  for (const q of quiz.questions) {
    if (typeof given[q.id] !== 'boolean') throw badRequest('VALIDATION_ERROR', '還有題目沒有作答', { field: 'answers', questionId: q.id });
    answers[q.id] = given[q.id];
  }
  const score = quiz.questions.filter((q) => answers[q.id] === q.answer).length;
  quiz.attempts.push({ answers, score, total: quiz.questions.length, takenAt: new Date() });
  if (quiz.attempts.length > MAX_ATTEMPTS_KEPT) quiz.attempts = quiz.attempts.slice(-MAX_ATTEMPTS_KEPT);
  await quiz.save();
  return presentQuiz(quiz);
}

/** Latest quiz result a friend may see: score only. */
async function latestScore(userId) {
  const quiz = await WeeklyQuiz.findOne({ userId, 'attempts.0': { $exists: true } }).sort({ weekStart: -1 }).select('weekStart attempts').lean();
  if (!quiz) return null;
  const last = quiz.attempts[quiz.attempts.length - 1];
  return { weekStart: quiz.weekStart, score: last.score, total: last.total };
}

module.exports = { listQuizzes, getQuiz, generateQuiz, submitAttempt, latestScore, resolveWeekStart, gatherMaterial, sanitizeQuestions, MAX_GENERATIONS_PER_WEEK };
