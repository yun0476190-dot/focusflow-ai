'use strict';

const Question = require('../models/question.model');
const UsageLog = require('../models/usageLog.model');
const { env } = require('../config/env');
const { QUESTION_STATUSES, QUESTION_SOURCES, USAGE_EVENTS, ROLES } = require('../constants/enums');
const { AppError, badRequest } = require('../utils/appError');
const { looksLikeBrokenEncoding, normalizeQuestion, truncate } = require('../utils/textEncoding');
const logger = require('../utils/logger');
const { contentFeatures } = require('../utils/mockEmbedding');
const { loadCourse, assertCanAccessCourse } = require('./courseAccess.service');
const { collectScopedVideos, countScopedSegments } = require('./bridgeScope.service');
const { assertWithinDailyLimit, assertWithinTokenBudget, getAskQuota } = require('./askLimits.service');
const faqCache = require('./faqCache.service');
const { embedQuery } = require('./embedding.service');
const { retrieveSegments } = require('./retrieval.service');
const answerGeneration = require('./answerGeneration.service');
const llm = require('./llmClient.service');

const { NO_ANSWER_TEXT } = answerGeneration;
const REFERENTIAL = /(這個|那個|這些|那些|它|他們|它們|剛剛|剛才|上面|前面|同樣|那麼|那如果|還有呢|為什麼|怎麼說|舉例|例子|呢[?？]?$)/;

function validateQuestion(raw) {
  const question = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!question) throw badRequest('VALIDATION_ERROR', '請輸入問題');
  if (looksLikeBrokenEncoding(question)) throw badRequest('QUESTION_ENCODING_INVALID', '問題文字編碼異常，請重新輸入');
  if ([...question].length > env.qa.maxQuestionLength) {
    throw badRequest('QUESTION_TOO_LONG', `問題請在 ${env.qa.maxQuestionLength} 字以內`, { maxLength: env.qa.maxQuestionLength });
  }
  return question;
}

/**
 * Follow-up questions ("那它的缺點呢？") are rewritten into a standalone retrieval query.
 * With an LLM the model rewrites it; otherwise the previous user question is prepended when
 * the new one is referential ("那它呢") or short with almost no content of its own ("為什麼？").
 * A short but self-contained question ("串列的索引從幾開始？") is left alone.
 */
async function buildStandaloneQuestion(question, history) {
  const previousUser = [...history].reverse().find((m) => m.role === 'user');
  if (!previousUser) return { text: question, rewritten: false, usage: null };
  if (llm.isModelProvider()) {
    try {
      const transcript = history
        .slice(-env.qa.maxConversationTurns * 2)
        .map((m) => `${m.role === 'user' ? '學生' : '助教'}：${truncate(m.content, 200)}`)
        .join('\n');
      const result = await llm.generate({
        system: '你負責把對話中的最後一個問題改寫成「不需要上下文也能理解」的單一問題。只輸出改寫後的問題，不要回答、不要加任何說明。',
        messages: [{ role: 'user', content: `對話紀錄：\n${transcript}\n\n最後的問題：${question}` }],
        temperature: 0,
        timeoutMs: Math.min(env.answer.timeoutMs, 15_000),
      });
      const text = result.text.split('\n')[0].replace(/^["「『]|["」』]$/g, '').trim();
      if (text && text.length <= 200) return { text, rewritten: text !== question, usage: result.usage };
    } catch (error) {
      logger.warn('question_rewrite_failed', { error: error.message });
    }
  }
  const lacksContent = [...question].length <= 12 && contentFeatures(question).size < 2;
  if (lacksContent || REFERENTIAL.test(question)) {
    return { text: `${previousUser.content} ${question}`, rewritten: true, usage: null };
  }
  return { text: question, rewritten: false, usage: null };
}

function snapshotMatches(hits, videosById) {
  return hits.slice(0, 5).map((hit) => ({
    segmentId: hit.segmentId,
    videoId: String(hit.videoId),
    videoTitle: videosById.get(String(hit.videoId))?.title || null,
    startSec: hit.startSec,
    endSec: hit.endSec,
    score: hit.score,
  }));
}

/** Writes the usage log first, then the question pointing at it (idempotent link). */
async function recordQuestion({ user, course, question, answer, status, source, matches, citations, runtime, questionEmbedding }) {
  const usage = await UsageLog.create({
    userId: user._id,
    courseId: course._id,
    event: USAGE_EVENTS.ASK,
    metadata: {
      source,
      status,
      cache: runtime.cache || null,
      totalTokens: runtime.tokens?.totalTokens || 0,
      provider: runtime.provider,
    },
    timestamp: new Date(),
  });
  const doc = await Question.create({
    userId: user._id,
    courseId: course._id,
    question,
    answer,
    status,
    source,
    matchCount: matches.length,
    topSegmentId: citations[0]?.segmentId || matches[0]?.segmentId || null,
    matches,
    runtime,
    questionEmbedding: questionEmbedding || [],
    sourceUsageLogId: usage._id,
    askedAt: new Date(),
  });
  return doc;
}

async function recordFailure({ user, course, question, source, error, runtime }) {
  try {
    await recordQuestion({
      user,
      course,
      question,
      answer: '',
      status: QUESTION_STATUSES.FAILED,
      source,
      matches: [],
      citations: [],
      runtime: {
        ...runtime,
        errorCode: error.code || 'INTERNAL_ERROR',
        errorMessage: truncate(error.message, 200),
        ...(error.attempts?.length ? { answerAttempts: error.attempts } : {}),
      },
    });
  } catch (recordError) {
    logger.error('question_failure_record_failed', { error: recordError.message });
  }
}

function presentResult({ doc, course, question, answer, status, citations, cache, quota, standalone, runtime, debug }) {
  const result = {
    questionId: String(doc._id),
    courseId: String(course._id),
    question,
    answer,
    status,
    noAnswer: status === QUESTION_STATUSES.NO_MATCH,
    citations,
    fromCache: cache || null,
    standaloneQuestion: standalone && standalone !== question ? standalone : null,
    quota,
    askedAt: doc.askedAt,
  };
  if (debug) result.runtime = runtime;
  return result;
}

/**
 * The QA flow (manual 7-2 / UC-04):
 * validate -> access -> daily limit -> scope -> FAQ exact -> token budget -> embedding ->
 * FAQ semantic -> retrieval -> generation -> citations -> record -> FAQ save.
 * history (conversation follow-ups) disables the FAQ cache in both directions.
 */
async function askQuestion({ user, courseId, question: rawQuestion, source = QUESTION_SOURCES.API, history = [] }) {
  const startedAt = Date.now();
  const question = validateQuestion(rawQuestion);
  const course = await loadCourse(courseId);
  await assertCanAccessCourse(user, course);
  await assertWithinDailyLimit(user);

  const debug = user.role !== ROLES.STUDENT;
  const useCache = env.qa.faqCacheEnabled && history.length === 0;
  const normalized = normalizeQuestion(question);
  const runtime = { provider: llm.activeModel().provider, model: llm.activeModel().model, promptVersion: env.qa.promptVersion };
  const finish = async ({ answer, status, citations, matches, cache = null, standalone = null, questionEmbedding = null, extra = {} }) => {
    Object.assign(runtime, extra, { cache, latencyMs: Date.now() - startedAt });
    const doc = await recordQuestion({ user, course, question, answer, status, source, matches, citations, runtime, questionEmbedding });
    const quota = await getAskQuota(user);
    return presentResult({ doc, course, question, answer, status, citations, cache, quota, standalone, runtime, debug });
  };

  try {
    const videos = await collectScopedVideos(course, { onlyCompleted: true });
    const videosById = new Map(videos.map((v) => [String(v._id), v]));
    const allowedVideoIds = [...videosById.keys()];
    if (!(await countScopedSegments(allowedVideoIds))) {
      return await finish({
        answer: NO_ANSWER_TEXT,
        status: QUESTION_STATUSES.NO_MATCH,
        citations: [],
        matches: [],
        extra: { reason: 'empty_scope' },
      });
    }

    if (useCache && normalized) {
      const exact = await faqCache.findFaqByExactQuestion(course._id, normalized);
      if (exact) {
        await faqCache.recordFaqHit(exact._id);
        return await finish({
          answer: exact.answer,
          status: QUESTION_STATUSES.ANSWERED,
          citations: exact.matches || [],
          matches: [],
          cache: 'exact',
          extra: { faqId: String(exact._id) },
        });
      }
    }

    await assertWithinTokenBudget(user);
    const standalone = await buildStandaloneQuestion(question, history);
    const { vector, contract } = await embedQuery(standalone.text);

    if (useCache) {
      const similar = await faqCache.findFaqBySimilarEmbedding(course._id, vector);
      if (similar) {
        await faqCache.recordFaqHit(similar.faq._id);
        return await finish({
          answer: similar.faq.answer,
          status: QUESTION_STATUSES.ANSWERED,
          citations: similar.faq.matches || [],
          matches: [],
          cache: 'semantic',
          questionEmbedding: vector,
          extra: { faqScore: Number(similar.score.toFixed(4)), faqId: String(similar.faq._id) },
        });
      }
    }

    const retrieval = await retrieveSegments({ allowedVideoIds, queryVector: vector, questionText: standalone.text });
    const generation = await answerGeneration.generateAnswer({
      question,
      courseTitle: course.title,
      hits: retrieval.hits,
      videosById,
      history,
    });
    const citations = answerGeneration.buildCitations(generation.labeled, generation.usedLabels, videosById);
    const answered = !generation.noAnswer && citations.length > 0;
    const answer = answered ? generation.answer : NO_ANSWER_TEXT;
    const rewriteTokens = standalone.usage?.totalTokens || 0;
    const tokens = {
      promptTokens: generation.usage.promptTokens + (standalone.usage?.promptTokens || 0),
      completionTokens: generation.usage.completionTokens + (standalone.usage?.completionTokens || 0),
      totalTokens: generation.usage.totalTokens + rewriteTokens,
    };
    const result = await finish({
      answer,
      status: answered ? QUESTION_STATUSES.ANSWERED : QUESTION_STATUSES.NO_MATCH,
      citations: answered ? citations : [],
      matches: snapshotMatches(retrieval.hits, videosById),
      standalone: standalone.text,
      questionEmbedding: vector,
      extra: {
        provider: generation.provider,
        model: generation.model,
        answerFallback: generation.fallback || null,
        answerAttempts: generation.attempts?.length ? generation.attempts : undefined,
        retrievalMethod: retrieval.method,
        parentIds: retrieval.parentIds,
        hitCount: retrieval.hits.length,
        topScore: retrieval.hits[0]?.score ?? null,
        usedLabels: generation.usedLabels,
        embedding: { provider: contract.provider, model: contract.model, dimension: contract.dimension },
        tokens,
      },
    });
    // A fallback answer must not be served from the FAQ cache once the model is back.
    if (useCache && answered && normalized && !generation.fallback) {
      await faqCache
        .saveFaqEntry({ courseId: course._id, question, normalizedQuestion: normalized, answer, matches: citations, questionEmbedding: vector })
        .catch((error) => logger.warn('faq_save_failed', { error: error.message }));
    }
    return result;
  } catch (error) {
    // Limit/quota rejections are not questions; everything else is recorded as failed
    // (failed questions do not count toward the daily limit).
    if (!(error instanceof AppError) || error.statusCode >= 500 || error.code === 'ANSWER_PROVIDER_RATE_LIMITED' || error.code === 'EMBEDDING_RATE_LIMITED') {
      await recordFailure({ user, course, question, source, error, runtime: { ...runtime, latencyMs: Date.now() - startedAt } });
    }
    throw error;
  }
}

async function listMyQuestions(user, { courseId, limit = 20 } = {}) {
  const filter = { userId: user._id };
  if (courseId) filter.courseId = courseId;
  const docs = await Question.find(filter)
    .sort({ askedAt: -1 })
    .limit(Math.min(Math.max(Number(limit) || 20, 1), 100))
    .select('courseId question answer status source askedAt matchCount')
    .lean();
  return docs.map((d) => ({
    id: String(d._id),
    courseId: String(d.courseId),
    question: d.question,
    answer: d.answer,
    status: d.status,
    source: d.source,
    askedAt: d.askedAt,
  }));
}

module.exports = { askQuestion, validateQuestion, buildStandaloneQuestion, listMyQuestions, NO_ANSWER_TEXT };
