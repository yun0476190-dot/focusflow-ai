'use strict';

const crypto = require('crypto');
const Faq = require('../models/faq.model');
const Course = require('../models/course.model');
const { env } = require('../config/env');
const { computeCosineSimilarity } = require('../utils/vectorSimilarity');
const { notFound, badRequest, conflict } = require('../utils/appError');
const { normalizeQuestion } = require('../utils/textEncoding');
const { questionUnits, compareUnits, RELATED_SCORE, RELATED_SHARED } = require('../utils/questionMatch');
const { CJK_RANGES } = require('../utils/glossary');
const { isStop } = require('../utils/queryCorrection');
const { assertObjectId } = require('../utils/objectId');
const { loadCourse, assertCanManageCourse, assertCanAccessCourse } = require('./courseAccess.service');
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
  return Faq.findOne({ courseId, normalizedQuestion, cacheFingerprint: computeCacheFingerprint(), certified: { $ne: true } });
}

async function findFaqBySimilarEmbedding(courseId, embedding, threshold = env.qa.faqSimilarityThreshold) {
  if (!Array.isArray(embedding) || !embedding.length) return null;
  const faqs = await Faq.find({ courseId, cacheFingerprint: computeCacheFingerprint(), certified: { $ne: true } })
    .limit(env.qa.faqMaxPerCourse)
    .lean();
  let best = null;
  for (const faq of faqs) {
    const score = computeCosineSimilarity(embedding, faq.questionEmbedding);
    if (score !== null && score >= threshold && (!best || score > best.score)) best = { faq, score };
  }
  return best;
}

/** Most certified answers a course is searched for (they are never evicted). */
const CERTIFIED_SCAN_LIMIT = 500;

/** The course's teacher-certified answers in use (not withdrawn), loaded once per question and matched in memory. */
function listCertifiedFaqs(courseId) {
  return Faq.find({ courseId, certified: true, withdrawn: { $ne: true } })
    .select('question aliases normalizedQuestion normalizedAliases answer matches questionEmbedding hitCount certifiedAt updatedAt')
    .sort({ hitCount: -1, certifiedAt: -1 })
    .limit(CERTIFIED_SCAN_LIMIT)
    .lean();
}

/** Units of every wording of a certified answer (question and 其他問法), memoized by text. */
const unitCache = new Map();
function unitsOf(text) {
  let units = unitCache.get(text);
  if (!units) {
    units = questionUnits(text);
    if (unitCache.size > 5000) unitCache.clear();
    unitCache.set(text, units);
  }
  return units;
}
const wordingsOf = (faq) => [faq.question, ...(faq.aliases || [])].filter(Boolean);

/** Best wording of each certified answer for `text`: [{ faq, score, shared, confident }], best first. */
function rankCertifiedFaqs(faqs, text) {
  const asked = questionUnits(text);
  if (!asked.size) return [];
  const ranked = [];
  for (const faq of faqs) {
    let best = null;
    for (const wording of wordingsOf(faq)) {
      const result = compareUnits(asked, unitsOf(wording));
      if (!best || Number(result.confident) - Number(best.confident) > 0 || (result.confident === best.confident && result.score > best.score)) best = result;
    }
    if (best && best.shared) ranked.push({ faq, ...best });
  }
  return ranked.sort((a, b) => Number(b.confident) - Number(a.confident) || b.score - a.score);
}

/**
 * The teacher-certified answer for the question, from the list listCertifiedFaqs() gave:
 * the same wording (question or 其他問法; spaces, punctuation and case aside), then a confident
 * fuzzy match (utils/questionMatch: 期中考範圍是什麼 = 期中考考哪些範圍？), then, with an
 * embedding, the most similar certified question at or above FAQ_SIMILARITY_THRESHOLD.
 * Certified answers ignore the cache fingerprint: they do not depend on the model.
 * Returns { faq, how: 'exact' | 'fuzzy' | 'semantic', score } or null.
 */
function matchCertifiedFaq(faqs, { questions = [], embedding = null } = {}) {
  if (!faqs.length) return null;
  const texts = questions.filter(Boolean);
  const wanted = new Set(texts.map(normalizeQuestion).filter(Boolean));
  const exact = faqs.find((faq) => wanted.has(faq.normalizedQuestion) || (faq.normalizedAliases || []).some((alias) => wanted.has(alias)));
  if (exact) return { faq: exact, how: 'exact', score: null };
  for (const text of texts) {
    const [top] = rankCertifiedFaqs(faqs, text);
    if (top?.confident) return { faq: top.faq, how: 'fuzzy', score: top.score };
  }
  if (!Array.isArray(embedding) || !embedding.length) return null;
  let best = null;
  for (const faq of faqs) {
    const score = computeCosineSimilarity(embedding, faq.questionEmbedding);
    if (score !== null && score >= env.qa.faqSimilarityThreshold && (!best || score > best.score)) best = { faq, how: 'semantic', score: Number(score.toFixed(4)) };
  }
  return best;
}

/**
 * "老師回答過相似的問題": certified questions close to `text` but not close enough to answer
 * it on their own. [{ id, question }], at most `limit`. The student sends one to get the
 * teacher's answer (an exact match, so free).
 */
function relatedCertifiedFaqs(faqs, text, { exclude = null, limit = 3 } = {}) {
  if (!faqs.length || !text) return [];
  return rankCertifiedFaqs(faqs, text)
    .filter((entry) => entry.score >= RELATED_SCORE && entry.shared >= RELATED_SHARED && String(entry.faq._id) !== String(exclude))
    .slice(0, limit)
    .map(({ faq }) => ({ id: String(faq._id), question: faq.question }));
}

/**
 * Search score of the student FAQ list: question overlap, or the words found anywhere in it.
 * Results below SEARCH_MIN_SCORE, or below half the best one, are left out.
 */
const SEARCH_MIN_SCORE = 0.25;
const SEARCH_RELATIVE_CUTOFF = 0.5;
/** A word-only hit stays below half a close match (期末 alone does not keep 期末報告 next to 期末考). */
const SEARCH_WORD_WEIGHT = 0.45;
const CJK_CHAR = new RegExp(`[${CJK_RANGES}]`);
function searchScore(entryScore, faq, query) {
  const needle = normalizeQuestion(query);
  if (!needle) return entryScore;
  const haystack = [faq.normalizedQuestion, ...(faq.normalizedAliases || [])];
  if (haystack.some((text) => text.includes(needle))) return Math.max(entryScore, 0.9);
  if (normalizeQuestion(faq.answer).includes(needle)) return Math.max(entryScore, 0.5);
  // Share of the query's two-character words found in the question, its other wordings or the
  // answer (小抄 手寫 finds the answer that mentions both). Words with a function character
  // (可以, 請假嗎) do not count: they would match almost anything.
  const all = haystack.join('') + normalizeQuestion(faq.answer);
  const words = new Set();
  for (let i = 0; i + 1 < needle.length; i += 1) {
    const a = needle[i];
    const b = needle[i + 1];
    if (CJK_CHAR.test(a) && CJK_CHAR.test(b) && !isStop(a) && !isStop(b)) words.add(a + b);
  }
  if (!words.size) return entryScore;
  return Math.max(entryScore, (SEARCH_WORD_WEIGHT * [...words].filter((word) => all.includes(word)).length) / words.size);
}

function presentCommonQuestion(faq) {
  return {
    id: String(faq._id),
    question: faq.question,
    aliases: faq.aliases || [],
    answer: faq.answer,
    certifiedAt: faq.certifiedAt || null,
    updatedAt: faq.updatedAt || null,
  };
}

/**
 * 常見問題 for students: the course's teacher-certified answers, most asked first, or ranked
 * for ?q=. Reading them costs no AI question.
 */
async function listCommonQuestions(user, courseId, { q = '' } = {}) {
  const course = await loadCourse(courseId);
  await assertCanAccessCourse(user, course);
  const faqs = await listCertifiedFaqs(course._id);
  const query = String(q || '').trim().slice(0, 200);
  if (!query) return faqs.map(presentCommonQuestion);
  const scores = new Map(rankCertifiedFaqs(faqs, query).map((entry) => [String(entry.faq._id), entry.score]));
  const ranked = faqs.map((faq) => ({ faq, score: searchScore(scores.get(String(faq._id)) || 0, faq, query) })).sort((a, b) => b.score - a.score);
  const cutoff = Math.max(SEARCH_MIN_SCORE, (ranked[0]?.score || 0) * SEARCH_RELATIVE_CUTOFF);
  return ranked.filter((entry) => entry.score >= cutoff).map(({ faq }) => presentCommonQuestion(faq));
}

async function recordFaqHit(faqId) {
  await Faq.updateOne({ _id: faqId }, { $inc: { hitCount: 1 }, $set: { lastHitAt: new Date() } });
}

/** Upserts a cache entry and evicts the least-hit entries above FAQ_MAX_PER_COURSE. */
async function saveFaqEntry({ courseId, question, normalizedQuestion, answer, matches, questionEmbedding }) {
  // Never overwrite a certified answer: the filter then misses, the upsert collides with the
  // unique (courseId, normalizedQuestion) index and the generated answer is simply not cached.
  const saved = await Faq.findOneAndUpdate(
    { courseId, normalizedQuestion, certified: { $ne: true } },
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
  ).catch((error) => {
    if (error.code === 11000) return null;
    throw error;
  });
  if (!saved) return;
  const total = await Faq.countDocuments({ courseId, certified: { $ne: true } });
  const overflow = total - env.qa.faqMaxPerCourse;
  if (overflow > 0) {
    const victims = await Faq.find({ courseId, certified: { $ne: true } }).sort({ hitCount: 1, lastAnsweredAt: 1 }).limit(overflow).select('_id').lean();
    await Faq.deleteMany({ _id: { $in: victims.map((v) => v._id) } });
  }
}

/** Drops the generated answers of a course; teacher-certified answers stay. */
async function clearCourseFaqs(courseId) {
  const { deletedCount } = await Faq.deleteMany({ courseId, certified: { $ne: true } });
  return deletedCount;
}

/** Clears the FAQ cache of every course that contains the video (primary or mounted). */
async function clearFaqsForVideoCourses(video) {
  const courseIds = await findCourseIdsContainingVideo(video);
  if (!courseIds.length) return 0;
  const { deletedCount } = await Faq.deleteMany({ courseId: { $in: courseIds }, certified: { $ne: true } });
  return deletedCount;
}

async function findCourseIdsContainingVideo(video) {
  const courses = await Course.find({ $or: [{ _id: video.courseId }, { videoIds: video._id }] }).select('_id').lean();
  return courses.map((c) => c._id);
}

async function listCourseFaqs(user, courseId) {
  const course = await loadCourse(courseId);
  assertCanManageCourse(user, course);
  const faqs = await Faq.find({ courseId: course._id }).sort({ certified: -1, withdrawn: 1, hitCount: -1, updatedAt: -1 }).limit(100).lean();
  const fingerprint = computeCacheFingerprint();
  return faqs.map((faq) => presentFaq(faq, fingerprint));
}

function presentFaq(faq, fingerprint = computeCacheFingerprint()) {
  return {
    id: String(faq._id),
    question: faq.question,
    answer: faq.answer,
    hitCount: faq.hitCount,
    lastHitAt: faq.lastHitAt,
    lastAnsweredAt: faq.lastAnsweredAt,
    aliases: faq.aliases || [],
    certified: Boolean(faq.certified),
    certifiedAt: faq.certifiedAt || null,
    withdrawn: Boolean(faq.withdrawn),
    withdrawnAt: faq.withdrawnAt || null,
    current: Boolean(faq.certified) || faq.cacheFingerprint === fingerprint,
  };
}

const MAX_FAQ_QUESTION = 500;
const MAX_FAQ_ANSWER = 4000;
const MAX_FAQ_ALIASES = 10;
const MAX_FAQ_ALIAS = 200;

function cleanFaqText(value, label, max) {
  const text = String(value ?? '').replace(/\r\n?/g, '\n').trim();
  if (!text) throw badRequest('VALIDATION_ERROR', `請輸入${label}`);
  if ([...text].length > max) throw badRequest('VALIDATION_ERROR', `${label}不可超過 ${max} 字`);
  return text;
}

/**
 * 其他問法: an array or one wording per line. Blank lines, repeats and the question itself
 * are dropped. undefined -> undefined (keep the stored ones).
 */
function cleanAliases(value, question) {
  if (value === undefined || value === null) return undefined;
  const lines = Array.isArray(value) ? value : String(value).split(/\r?\n/);
  const seen = new Set([normalizeQuestion(question)]);
  const aliases = [];
  for (const line of lines) {
    const text = String(line ?? '').trim();
    const normalized = normalizeQuestion(text);
    if (!normalized || seen.has(normalized)) continue;
    if ([...text].length > MAX_FAQ_ALIAS) throw badRequest('VALIDATION_ERROR', `每個其他問法不可超過 ${MAX_FAQ_ALIAS} 字`);
    seen.add(normalized);
    aliases.push({ text, normalized });
  }
  if (aliases.length > MAX_FAQ_ALIASES) throw badRequest('VALIDATION_ERROR', `其他問法最多 ${MAX_FAQ_ALIASES} 個`);
  return aliases;
}

/** A wording may belong to one certified answer only, or which one answers would be a toss-up. */
async function assertWordingsFree(courseId, normalizedWordings, ownId) {
  if (!normalizedWordings.length) return;
  const taken = await Faq.findOne({
    courseId,
    certified: true,
    ...(ownId ? { _id: { $ne: ownId } } : {}),
    $or: [{ normalizedQuestion: { $in: normalizedWordings } }, { normalizedAliases: { $in: normalizedWordings } }],
  })
    .select('question withdrawn')
    .lean();
  if (taken) {
    throw conflict('FAQ_WORDING_TAKEN', `這個問法已經是另一題老師答案「${taken.question}」${taken.withdrawn ? '（已撤下）' : ''}的問法`);
  }
}

const aliasFields = (aliases) => (aliases ? { aliases: aliases.map((a) => a.text), normalizedAliases: aliases.map((a) => a.normalized) } : {});

/**
 * Stores a teacher-certified answer for `question` (creating it, or certifying the cached
 * entry with the same wording). The question embedding lets similar wordings find it too.
 */
async function certifyAnswer({ courseId, question, answer, user, teacherQuestionId = null, aliases: rawAliases }) {
  const { embedQuery } = require('./embedding.service');
  const text = cleanFaqText(question, '問題', MAX_FAQ_QUESTION);
  const normalizedQuestion = normalizeQuestion(text);
  if (!normalizedQuestion) throw badRequest('VALIDATION_ERROR', '請輸入問題');
  const cleanAnswer = cleanFaqText(answer, '答案', MAX_FAQ_ANSWER);
  const aliases = cleanAliases(rawAliases, text);
  const own = await Faq.findOne({ courseId, normalizedQuestion }).select('_id').lean();
  await assertWordingsFree(courseId, [normalizedQuestion, ...(aliases || []).map((a) => a.normalized)], own?._id);
  const { vector } = await embedQuery(text);
  return Faq.findOneAndUpdate(
    { courseId, normalizedQuestion },
    {
      $set: {
        question: text,
        answer: cleanAnswer,
        ...aliasFields(aliases),
        matches: [],
        questionEmbedding: vector,
        cacheFingerprint: null,
        certified: true,
        certifiedBy: user._id,
        certifiedAt: new Date(),
        // Certifying the same question again puts a withdrawn answer back in use.
        withdrawn: false,
        withdrawnAt: null,
        lastAnsweredAt: new Date(),
        ...(teacherQuestionId ? { teacherQuestionId } : {}),
      },
      $setOnInsert: { hitCount: 0 },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  ).lean();
}

/** Teacher adds a certified Q&A by hand (e.g. "期中考考哪些範圍？"). */
async function createCertifiedFaq(user, courseId, body = {}) {
  const course = await loadCourse(courseId);
  assertCanManageCourse(user, course);
  const faq = await certifyAnswer({ courseId: course._id, question: body.question, answer: body.answer, aliases: body.aliases, user });
  return presentFaq(faq);
}

/**
 * Teacher rewrites a cached (or certified) answer; the result is certified. `withdrawn` 撤下 /
 * 恢復 a certified answer: a withdrawn one is kept (with its 其他問法) but neither served by the
 * assistant nor listed under 常見問題, and it still reserves its wordings.
 */
async function updateCourseFaq(user, courseId, faqId, body = {}) {
  const course = await loadCourse(courseId);
  assertCanManageCourse(user, course);
  const id = assertObjectId(faqId, 'faqId');
  const faq = await Faq.findOne({ _id: id, courseId: course._id });
  if (!faq) throw notFound('FAQ_NOT_FOUND', '找不到這筆快取，可能已被清除');
  if (body.withdrawn !== undefined && typeof body.withdrawn !== 'boolean') throw badRequest('VALIDATION_ERROR', 'withdrawn 必須是 true 或 false');
  if (body.withdrawn === true && !faq.certified) throw conflict('FAQ_NOT_CERTIFIED', '只有老師認證答案可以撤下；AI 的快取答案請直接刪除');
  faq.answer = cleanFaqText(body.answer ?? faq.answer, '答案', MAX_FAQ_ANSWER);
  const aliases = cleanAliases(body.aliases, faq.question);
  if (aliases) {
    await assertWordingsFree(course._id, [faq.normalizedQuestion, ...aliases.map((a) => a.normalized)], faq._id);
    Object.assign(faq, aliasFields(aliases));
  } else {
    await assertWordingsFree(course._id, [faq.normalizedQuestion], faq._id);
  }
  faq.certified = true;
  faq.certifiedBy = user._id;
  faq.certifiedAt = new Date();
  faq.cacheFingerprint = null;
  if (body.withdrawn !== undefined && Boolean(faq.withdrawn) !== body.withdrawn) {
    faq.withdrawn = body.withdrawn;
    faq.withdrawnAt = body.withdrawn ? new Date() : null;
  }
  await faq.save();
  return presentFaq(faq.toObject());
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
  listCertifiedFaqs,
  matchCertifiedFaq,
  relatedCertifiedFaqs,
  listCommonQuestions,
  certifyAnswer,
  createCertifiedFaq,
  updateCourseFaq,
  recordFaqHit,
  saveFaqEntry,
  clearCourseFaqs,
  clearFaqsForVideoCourses,
  findCourseIdsContainingVideo,
  listCourseFaqs,
  clearCourseFaqsByUser,
  deleteCourseFaq,
};
