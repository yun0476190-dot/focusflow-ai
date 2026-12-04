'use strict';

const crypto = require('crypto');
const ShortScript = require('../models/shortScript.model');
const Question = require('../models/question.model');
const VideoSegment = require('../models/videoSegment.model');
const { env } = require('../config/env');
const { SHORT_SCRIPT_STATUSES, SHORT_SCRIPT_FEEDBACK_TYPES, QUESTION_STATUSES, QUESTION_SOURCES, USAGE_EVENTS } = require('../constants/enums');
const { badRequest, conflict, notFound, unprocessable } = require('../utils/appError');
const { assertObjectId } = require('../utils/objectId');
const { normalizeQuestion, truncate } = require('../utils/textEncoding');
const { computeCosineSimilarity } = require('../utils/vectorSimilarity');
const { loadCourse, assertCanManageCourse } = require('./courseAccess.service');
const { collectScopedVideos } = require('./bridgeScope.service');
const { embedQuery } = require('./embedding.service');
const { retrieveSegments } = require('./retrieval.service');
const { recordUsage } = require('./usageLog.service');
const generation = require('./shortScriptGeneration.service');

const ST = SHORT_SCRIPT_STATUSES;
const TOPIC_WINDOW_DAYS = 90;
const MAX_TOPIC_LENGTH = 60;

function topicKeyOf(topic) {
  const normalized = normalizeQuestion(topic);
  return normalized.length <= 80 ? normalized : crypto.createHash('sha1').update(normalized).digest('hex');
}

function presentScript(script, { full = true } = {}) {
  const latest = script.versions[script.versions.length - 1] || null;
  const base = {
    id: String(script._id),
    courseId: String(script.courseId),
    topic: script.topic,
    status: script.status,
    sourceQuestions: script.sourceQuestions || [],
    versionCount: script.versions.length,
    latestVersionNo: latest ? latest.versionNo : null,
    title: latest?.payload?.title || null,
    dismissReason: script.dismissReason || null,
    createdAt: script.createdAt,
    updatedAt: script.updatedAt,
  };
  if (!full) return base;
  return {
    ...base,
    selectionReason: script.selectionReason || null,
    evidence: script.evidence.map((e) => ({
      code: e.code,
      chunkId: e.chunkId,
      videoId: e.videoId,
      videoTitle: e.videoTitle,
      startSec: e.startSec,
      endSec: e.endSec,
      rawText: e.rawText,
      expandedFrom: e.expandedFrom || null,
    })),
    evidenceFrozenAt: script.evidenceFrozenAt,
    visualMetaphor: script.visualMetaphor || null,
    versions: script.versions.map((v) => ({
      versionNo: v.versionNo,
      payload: v.payload,
      generatedAt: v.generatedAt,
      provider: v.provider,
      feedback: v.feedback,
      feedbackType: v.feedbackType,
      reviewedAt: v.reviewedAt,
      rejectedAsAsset: Boolean(v.rejectedAsAsset),
    })),
  };
}

async function loadManageableScript(user, scriptId) {
  const id = assertObjectId(scriptId, 'scriptId');
  const script = await ShortScript.findById(id);
  if (!script) throw notFound('SHORT_SCRIPT_NOT_FOUND', '找不到短影片腳本');
  const course = await loadCourse(String(script.courseId));
  assertCanManageCourse(user, course);
  return { script, course };
}

/* ------------------------------------------------------------------ topics */

/**
 * Groups recent student questions into candidate topics. Questions with an embedding join
 * the first cluster whose seed is similar enough (SHORT_SCRIPT_TOPIC_SIMILARITY); questions
 * without one (exact FAQ hits) join by normalized text.
 */
async function suggestTopics(user, courseId, { limit = 10 } = {}) {
  const course = await loadCourse(courseId);
  assertCanManageCourse(user, course);
  const since = new Date(Date.now() - TOPIC_WINDOW_DAYS * 24 * 3600 * 1000);
  const questions = await Question.find({
    courseId: course._id,
    askedAt: { $gte: since },
    status: { $in: [QUESTION_STATUSES.ANSWERED, QUESTION_STATUSES.NO_MATCH] },
    source: { $in: [QUESTION_SOURCES.API, QUESTION_SOURCES.LINE] },
  })
    .sort({ askedAt: -1 })
    .limit(2000)
    .select('userId question questionEmbedding status')
    .lean();

  const clusters = [];
  const byText = new Map();
  for (const q of questions) {
    const normalized = normalizeQuestion(q.question);
    let cluster = byText.get(normalized);
    if (!cluster && q.questionEmbedding?.length) {
      cluster = clusters.find((c) => c.seed && (computeCosineSimilarity(c.seed, q.questionEmbedding) ?? 0) >= env.shortScript.topicSimilarityThreshold);
    }
    if (!cluster) {
      cluster = { seed: q.questionEmbedding?.length ? q.questionEmbedding : null, questions: new Map(), askers: new Set(), noMatch: 0 };
      clusters.push(cluster);
    }
    if (!cluster.seed && q.questionEmbedding?.length) cluster.seed = q.questionEmbedding;
    byText.set(normalized, cluster);
    const entry = cluster.questions.get(normalized) || { question: q.question, askCount: 0, askers: new Set() };
    entry.askCount += 1;
    entry.askers.add(String(q.userId));
    cluster.questions.set(normalized, entry);
    cluster.askers.add(String(q.userId));
    if (q.status === QUESTION_STATUSES.NO_MATCH) cluster.noMatch += 1;
  }

  const existing = new Set((await ShortScript.find({ courseId: course._id }).select('topicKey').lean()).map((s) => s.topicKey));
  return clusters
    .map((cluster) => {
      const sourceQuestions = [...cluster.questions.values()]
        .sort((a, b) => b.askCount - a.askCount)
        .map((e) => ({ question: e.question, askCount: e.askCount, uniqueAskerCount: e.askers.size }));
      const askCount = sourceQuestions.reduce((sum, q) => sum + q.askCount, 0);
      const topic = truncate(sourceQuestions[0].question, MAX_TOPIC_LENGTH);
      return {
        topic,
        topicKey: topicKeyOf(topic),
        askCount,
        uniqueAskerCount: cluster.askers.size,
        noMatchCount: cluster.noMatch,
        sourceQuestions: sourceQuestions.slice(0, 8),
      };
    })
    .filter((t) => !existing.has(t.topicKey))
    .sort((a, b) => b.uniqueAskerCount - a.uniqueAskerCount || b.askCount - a.askCount)
    .slice(0, Math.min(Math.max(Number(limit) || 10, 1), 30));
}

/* ------------------------------------------------------------------ evidence */

/**
 * Retrieves evidence in the course scope and freezes it as E1..En. The top hits are
 * expanded with the following segment of the same video so a thought is not cut mid-way.
 */
async function collectEvidence(course, queryText) {
  const videos = await collectScopedVideos(course, { onlyCompleted: true });
  const videosById = new Map(videos.map((v) => [String(v._id), v]));
  const allowedVideoIds = [...videosById.keys()];
  if (!allowedVideoIds.length) throw unprocessable('SHORT_SCRIPT_EVIDENCE_INSUFFICIENT', '課程還沒有處理完成的影片，無法擷取證據');
  const { vector } = await embedQuery(queryText);
  const { hits } = await retrieveSegments({ allowedVideoIds, queryVector: vector, questionText: queryText, topK: env.shortScript.evidenceTopK });
  const relevant = hits.filter((h) => h.score >= env.qa.minRelevanceScore);
  if (!relevant.length) throw unprocessable('SHORT_SCRIPT_EVIDENCE_INSUFFICIENT', '課程影片中找不到與此主題相關的片段');

  const evidence = [];
  const seen = new Set();
  const push = (segment, expandedFrom = null) => {
    const key = segment.chunkId || segment.segmentId;
    if (seen.has(key)) return;
    seen.add(key);
    evidence.push({
      code: `E${evidence.length + 1}`,
      chunkId: key,
      videoId: String(segment.videoId),
      videoTitle: videosById.get(String(segment.videoId))?.title || null,
      startSec: segment.startSec,
      endSec: segment.endSec,
      rawText: segment.text,
      expandedFrom,
    });
  };
  relevant.forEach((hit) => push(hit));
  for (const hit of relevant.slice(0, 2)) {
    const next = await VideoSegment.findOne({ videoId: hit.videoId, startSec: { $gte: hit.endSec } })
      .sort({ startSec: 1 })
      .select('segmentId chunkId videoId startSec endSec text')
      .lean();
    const code = evidence.find((e) => e.chunkId === (hit.chunkId || hit.segmentId))?.code;
    if (next && evidence.length < env.shortScript.evidenceTopK + 2) push(next, code);
  }
  return evidence;
}

function validateTopic(raw) {
  const topic = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!topic) throw badRequest('VALIDATION_ERROR', '請輸入短影片主題');
  if (topic.length > MAX_TOPIC_LENGTH) throw badRequest('VALIDATION_ERROR', `主題不可超過 ${MAX_TOPIC_LENGTH} 字`);
  return topic;
}

async function createScript(user, courseId, body = {}) {
  const course = await loadCourse(courseId);
  assertCanManageCourse(user, course);
  const topic = validateTopic(body.topic);
  const topicKey = topicKeyOf(topic);
  if (await ShortScript.exists({ courseId: course._id, topicKey })) throw conflict('SHORT_SCRIPT_TOPIC_EXISTS', '此主題已經有短影片腳本');
  const sourceQuestions = (Array.isArray(body.sourceQuestions) ? body.sourceQuestions : [])
    .slice(0, 8)
    .map((q) => ({
      question: truncate(String(q.question || q || '').trim(), 100),
      askCount: Math.max(0, Number(q.askCount) || 0),
      uniqueAskerCount: Math.max(0, Number(q.uniqueAskerCount) || 0),
    }))
    .filter((q) => q.question);
  const queryText = [topic, ...sourceQuestions.slice(0, 3).map((q) => q.question)].join(' ');
  const evidence = await collectEvidence(course, queryText);
  try {
    const script = await ShortScript.create({
      courseId: course._id,
      topic,
      topicKey,
      sourceQuestions,
      selectionReason: body.selectionReason || {
        askCount: sourceQuestions.reduce((s, q) => s + q.askCount, 0),
        uniqueAskerCount: Math.max(0, ...sourceQuestions.map((q) => q.uniqueAskerCount)),
        manual: !sourceQuestions.length,
      },
      evidence,
      evidenceFrozenAt: new Date(),
      status: ST.EVIDENCE_READY,
      createdBy: user._id,
    });
    return presentScript(script);
  } catch (error) {
    if (error.code === 11000) throw conflict('SHORT_SCRIPT_TOPIC_EXISTS', '此主題已經有短影片腳本');
    throw error;
  }
}

async function listScripts(user, courseId, { status } = {}) {
  const course = await loadCourse(courseId);
  assertCanManageCourse(user, course);
  const filter = { courseId: course._id };
  if (status) filter.status = status;
  const scripts = await ShortScript.find(filter).sort({ updatedAt: -1 }).limit(200);
  return scripts.map((s) => presentScript(s, { full: false }));
}

async function getScript(user, scriptId) {
  const { script } = await loadManageableScript(user, scriptId);
  return presentScript(script);
}

/* ------------------------------------------------------------------ generation & review */

/**
 * Generates a new version. feedbackType=retrieval re-collects (and re-freezes) evidence with
 * the feedback as extra query; narrative keeps the frozen evidence and only rewrites.
 */
async function generateVersion(user, scriptId, body = {}) {
  const { script, course } = await loadManageableScript(user, scriptId);
  if (script.status === ST.DISMISSED) throw conflict('SHORT_SCRIPT_DISMISSED', '此腳本已捨棄');
  if (script.status === ST.APPROVED) throw conflict('SHORT_SCRIPT_ALREADY_APPROVED', '此腳本已核准，如需修改請先退回');
  const feedback = body.feedback ? truncate(String(body.feedback).trim(), 1000) : null;
  const feedbackType = body.feedbackType || null;
  if (feedbackType && !Object.values(SHORT_SCRIPT_FEEDBACK_TYPES).includes(feedbackType)) {
    throw badRequest('VALIDATION_ERROR', 'feedbackType 必須是 retrieval 或 narrative');
  }
  if (feedbackType === SHORT_SCRIPT_FEEDBACK_TYPES.RETRIEVAL) {
    script.evidence = await collectEvidence(course, `${script.topic} ${feedback || ''}`.trim());
    script.evidenceFrozenAt = new Date();
  }
  const previous = script.versions[script.versions.length - 1];
  const result = await generation.generateScriptPayload({
    topic: script.topic,
    sourceQuestions: script.sourceQuestions,
    evidence: script.evidence,
    feedback,
    previousPayload: feedback ? previous?.payload : null,
  });
  script.versions.push({
    versionNo: script.versions.length + 1,
    payload: result.payload,
    generatedAt: new Date(),
    provider: result.provider,
    feedback,
    feedbackType,
    evidenceFrozenAt: script.evidenceFrozenAt,
  });
  script.visualMetaphor = result.payload.visualMetaphor;
  script.status = ST.GENERATED;
  await script.save();
  await recordUsage({
    userId: user._id,
    courseId: course._id,
    event: USAGE_EVENTS.SHORT_SCRIPT_GENERATE,
    metadata: { scriptId: String(script._id), versionNo: script.versions.length, provider: result.provider, attempts: result.attempts, totalTokens: result.usage?.totalTokens || 0 },
  });
  return presentScript(script);
}

async function reviewScript(user, scriptId, body = {}) {
  const { script } = await loadManageableScript(user, scriptId);
  const decision = body.decision;
  if (!['approve', 'request_changes'].includes(decision)) throw badRequest('VALIDATION_ERROR', 'decision 必須是 approve 或 request_changes');
  if (![ST.GENERATED, ST.CHANGES_REQUESTED, ST.APPROVED].includes(script.status) || !script.versions.length) {
    throw conflict('SHORT_SCRIPT_NOT_REVIEWABLE', '腳本尚未產生，無法審核');
  }
  const latest = script.versions[script.versions.length - 1];
  if (body.versionNo !== undefined && Number(body.versionNo) !== latest.versionNo) {
    throw conflict('SHORT_SCRIPT_VERSION_STALE', '腳本已有更新版本，請重新整理後再審核', { latestVersionNo: latest.versionNo });
  }
  latest.reviewedBy = user._id;
  latest.reviewedAt = new Date();
  if (decision === 'approve') {
    script.status = ST.APPROVED;
  } else {
    const feedback = String(body.feedback || '').trim();
    if (!feedback) throw badRequest('VALIDATION_ERROR', '請填寫修改意見');
    latest.feedback = truncate(feedback, 1000);
    latest.feedbackType = Object.values(SHORT_SCRIPT_FEEDBACK_TYPES).includes(body.feedbackType) ? body.feedbackType : SHORT_SCRIPT_FEEDBACK_TYPES.NARRATIVE;
    script.status = ST.CHANGES_REQUESTED;
  }
  script.markModified('versions');
  await script.save();
  return presentScript(script);
}

async function dismissScript(user, scriptId, body = {}) {
  const { script } = await loadManageableScript(user, scriptId);
  if (script.status === ST.DISMISSED) return presentScript(script);
  script.status = ST.DISMISSED;
  script.dismissReason = truncate(String(body.reason || '').trim(), 300) || null;
  await script.save();
  return presentScript(script);
}

async function restoreScript(user, scriptId) {
  const { script } = await loadManageableScript(user, scriptId);
  if (script.status !== ST.DISMISSED) throw conflict('SHORT_SCRIPT_NOT_DISMISSED', '此腳本沒有被捨棄');
  script.status = script.versions.length ? ST.GENERATED : ST.EVIDENCE_READY;
  script.dismissReason = null;
  await script.save();
  return presentScript(script);
}

module.exports = {
  suggestTopics,
  createScript,
  listScripts,
  getScript,
  generateVersion,
  reviewScript,
  dismissScript,
  restoreScript,
  loadManageableScript,
  presentScript,
  topicKeyOf,
};
