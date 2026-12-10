'use strict';

const crypto = require('crypto');
const Faq = require('../models/faq.model');
const Course = require('../models/course.model');
const { env } = require('../config/env');
const { computeCosineSimilarity } = require('../utils/vectorSimilarity');
const { notFound } = require('../utils/appError');
const { assertObjectId } = require('../utils/objectId');
const { loadCourse, assertCanManageCourse } = require('./courseAccess.service');
const { activeModel } = require('./llmClient.service');

/**
 * Everything that changes what an answer would look like. A cached answer made under a
 * different fingerprint is treated as a miss, so switching model/prompt/topK self-invalidates
 * the cache instead of relying on someone remembering to clear it.
 */
function computeCacheFingerprint() {
  const { provider, model } = activeModel();
  const parts = [
    provider,
    model,
    env.qa.promptVersion,
    env.qa.topK,
    env.embedding.provider,
    env.embedding.model,
    env.embedding.dimension,
    env.embedding.contractVersion,
    env.qa.minRelevanceScore,
    env.qa.citationLimit,
  ];
  return crypto.createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 16);
}

function findFaqByExactQuestion(courseId, normalizedQuestion) {
  return Faq.findOne({ courseId, normalizedQuestion, cacheFingerprint: computeCacheFingerprint() });
}

async function findFaqBySimilarEmbedding(courseId, embedding, threshold = env.qa.faqSimilarityThreshold) {
  if (!Array.isArray(embedding) || !embedding.length) return null;
  const faqs = await Faq.find({ courseId, cacheFingerprint: computeCacheFingerprint() })
    .limit(env.qa.faqMaxPerCourse)
    .lean();
  let best = null;
  for (const faq of faqs) {
    const score = computeCosineSimilarity(embedding, faq.questionEmbedding);
    if (score !== null && score >= threshold && (!best || score > best.score)) best = { faq, score };
  }
  return best;
}

async function recordFaqHit(faqId) {
  await Faq.updateOne({ _id: faqId }, { $inc: { hitCount: 1 }, $set: { lastHitAt: new Date() } });
}

/** Upserts a cache entry and evicts the least-hit entries above FAQ_MAX_PER_COURSE. */
async function saveFaqEntry({ courseId, question, normalizedQuestion, answer, matches, questionEmbedding }) {
  await Faq.findOneAndUpdate(
    { courseId, normalizedQuestion },
    {
      $set: {
        question,
        answer,
        matches,
        questionEmbedding: questionEmbedding || [],
        cacheFingerprint: computeCacheFingerprint(),
        lastAnsweredAt: new Date(),
      },
      $setOnInsert: { hitCount: 0 },
    },
    { upsert: true, setDefaultsOnInsert: true },
  );
  const total = await Faq.countDocuments({ courseId });
  const overflow = total - env.qa.faqMaxPerCourse;
  if (overflow > 0) {
    const victims = await Faq.find({ courseId }).sort({ hitCount: 1, lastAnsweredAt: 1 }).limit(overflow).select('_id').lean();
    await Faq.deleteMany({ _id: { $in: victims.map((v) => v._id) } });
  }
}

async function clearCourseFaqs(courseId) {
  const { deletedCount } = await Faq.deleteMany({ courseId });
  return deletedCount;
}

/** Clears the FAQ cache of every course that contains the video (primary or mounted). */
async function clearFaqsForVideoCourses(video) {
  const courseIds = await findCourseIdsContainingVideo(video);
  if (!courseIds.length) return 0;
  const { deletedCount } = await Faq.deleteMany({ courseId: { $in: courseIds } });
  return deletedCount;
}

async function findCourseIdsContainingVideo(video) {
  const courses = await Course.find({ $or: [{ _id: video.courseId }, { videoIds: video._id }] }).select('_id').lean();
  return courses.map((c) => c._id);
}

async function listCourseFaqs(user, courseId) {
  const course = await loadCourse(courseId);
  assertCanManageCourse(user, course);
  const faqs = await Faq.find({ courseId: course._id }).sort({ hitCount: -1, updatedAt: -1 }).limit(100).lean();
  const fingerprint = computeCacheFingerprint();
  return faqs.map((faq) => ({
    id: String(faq._id),
    question: faq.question,
    answer: faq.answer,
    hitCount: faq.hitCount,
    lastHitAt: faq.lastHitAt,
    lastAnsweredAt: faq.lastAnsweredAt,
    current: faq.cacheFingerprint === fingerprint,
  }));
}

async function clearCourseFaqsByUser(user, courseId) {
  const course = await loadCourse(courseId);
  assertCanManageCourse(user, course);
  return { deleted: await clearCourseFaqs(course._id) };
}

/** Drops one cached answer (e.g. one students rated 👎) without clearing the whole cache. */
async function deleteCourseFaq(user, courseId, faqId) {
  const course = await loadCourse(courseId);
  assertCanManageCourse(user, course);
  const id = assertObjectId(faqId, 'faqId');
  const { deletedCount } = await Faq.deleteOne({ _id: id, courseId: course._id });
  if (!deletedCount) throw notFound('FAQ_NOT_FOUND', '找不到這筆快取，可能已被清除');
  return { id: String(id), deleted: true };
}

module.exports = {
  computeCacheFingerprint,
  findFaqByExactQuestion,
  findFaqBySimilarEmbedding,
  recordFaqHit,
  saveFaqEntry,
  clearCourseFaqs,
  clearFaqsForVideoCourses,
  findCourseIdsContainingVideo,
  listCourseFaqs,
  clearCourseFaqsByUser,
  deleteCourseFaq,
};
