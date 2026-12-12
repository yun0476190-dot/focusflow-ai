'use strict';

const VideoSegment = require('../models/videoSegment.model');
const VideoSegmentParent = require('../models/videoSegmentParent.model');
const { env } = require('../config/env');
const { AppError } = require('../utils/appError');
const { computeCosineSimilarity, atlasScoreToCosine } = require('../utils/vectorSimilarity');
const logger = require('../utils/logger');
const { contractFilter, segmentMatchesContract } = require('./embedding.service');
const { representativeSegments, spreadSegments, referencedVideos } = require('../utils/overviewIntent');
const { buildLexicalIndex, planQuery, scoreQuery, segmentKey } = require('../utils/lexicalIndex');

const SEGMENT_FIELDS = 'segmentId chunkId videoId courseId startSec endSec text';
const MEMORY_SCAN_LIMIT = 20_000;
/** Most segments an overview answer is built from (same budget as a normal question). */
const OVERVIEW_SEGMENT_LIMIT = 15;
/** Reciprocal rank fusion constant (the usual 60: ranks matter, raw scores do not). */
const RRF_K = 60;
/** Neighbouring segments of the best hits are added as context: an explanation often spans two. */
const NEIGHBOR_ANCHORS = 3;
const NEIGHBOR_LIMIT = 4;
/** A lecture the question names is searched alone when one of its segments covers this much. */
const LECTURE_FOCUS_COVERAGE = 0.5;
const INDEX_CACHE_LIMIT = 30;
const INDEX_CACHE_TTL_MS = 10 * 60 * 1000;

function toHit(segment, score, method, extra = {}) {
  return {
    segmentId: segment.segmentId || segment.chunkId || String(segment._id),
    chunkId: segment.chunkId || segment.segmentId || String(segment._id),
    videoId: segment.videoId,
    startSec: segment.startSec ?? 0,
    endSec: segment.endSec ?? segment.startSec ?? 0,
    text: segment.text || '',
    score: Number.isFinite(score) ? Number(score.toFixed(6)) : 0,
    method,
    ...extra,
  };
}

const round = (value, digits = 4) => Number(value.toFixed(digits));

/**
 * Keyword index of the scope's segments, cached per scope and rebuilt when a segment is
 * added, removed or edited (count, newest _id and newest updatedAt), or after ten minutes.
 */
const indexCache = new Map();
async function lexicalIndexFor(videoIds) {
  const ids = [...new Set(videoIds.map(String))].sort();
  const cacheKey = ids.join(',');
  const [stats] = await VideoSegment.aggregate([
    { $match: { videoId: { $in: ids } } },
    { $group: { _id: null, count: { $sum: 1 }, lastId: { $max: '$_id' }, lastUpdate: { $max: '$updatedAt' } } },
  ]);
  const signature = stats ? `${stats.count}:${stats.lastId}:${stats.lastUpdate ? new Date(stats.lastUpdate).getTime() : ''}` : 'empty';
  const cached = indexCache.get(cacheKey);
  if (cached && cached.signature === signature && Date.now() - cached.at < INDEX_CACHE_TTL_MS) {
    indexCache.delete(cacheKey);
    indexCache.set(cacheKey, cached);
    return cached.index;
  }
  const segments = stats
    ? await VideoSegment.find({ videoId: { $in: ids } }).select(SEGMENT_FIELDS).sort({ _id: 1 }).limit(MEMORY_SCAN_LIMIT).lean()
    : [];
  const index = buildLexicalIndex(segments);
  indexCache.delete(cacheKey);
  indexCache.set(cacheKey, { signature, index, at: Date.now() });
  while (indexCache.size > INDEX_CACHE_LIMIT) indexCache.delete(indexCache.keys().next().value);
  return index;
}

/** Cosine of every comparable segment in scope: Map<key, { score, segment }>. */
async function memoryVectorScores({ allowedVideoIds, queryVector, restrictChunkIds = null }) {
  const filter = { videoId: { $in: allowedVideoIds } };
  if (restrictChunkIds) filter.chunkId = { $in: restrictChunkIds };
  const compatible = await VideoSegment.find({ ...filter, ...contractFilter() })
    .select(`${SEGMENT_FIELDS} embedding embeddingProvider embeddingModel embeddingDimension`)
    .limit(MEMORY_SCAN_LIMIT)
    .lean();
  const scores = new Map();
  for (const segment of compatible) {
    if (!segmentMatchesContract(segment)) continue;
    const score = computeCosineSimilarity(queryVector, segment.embedding);
    if (score !== null) scores.set(segmentKey(segment), { score, segment });
  }
  return scores;
}

async function atlasVectorScores({ allowedVideoIds, queryVector, limit }) {
  if (!env.qa.atlasVectorIndexName) {
    throw new AppError(503, 'VECTOR_INDEX_NOT_CONFIGURED', 'QA_VECTOR_SEARCH_MODE=atlas 需要設定 QA_ATLAS_VECTOR_INDEX_NAME');
  }
  const contract = contractFilter();
  const pipeline = [
    {
      $vectorSearch: {
        index: env.qa.atlasVectorIndexName,
        path: 'embedding',
        queryVector,
        numCandidates: Math.max(env.qa.numCandidates, limit * 10),
        limit,
        filter: {
          videoId: { $in: allowedVideoIds },
          embeddingProvider: contract.embeddingProvider,
          embeddingModel: contract.embeddingModel,
          embeddingDimension: contract.embeddingDimension,
        },
      },
    },
    { $project: { segmentId: 1, chunkId: 1, videoId: 1, courseId: 1, startSec: 1, endSec: 1, text: 1, score: { $meta: 'vectorSearchScore' } } },
  ];
  try {
    const docs = await VideoSegment.aggregate(pipeline);
    return new Map(docs.map((doc) => [segmentKey(doc), { score: atlasScoreToCosine(doc.score), segment: doc }]));
  } catch (error) {
    logger.error('atlas_vector_search_failed', { error: error.message });
    throw new AppError(503, 'VECTOR_SEARCH_FAILED', '向量檢索失敗，請稍後再試');
  }
}

/**
 * Optional two-stage retrieval (HIERARCHICAL_RETRIEVAL_ENABLED): rank active parent summaries
 * first, then search only their child chunks. Falls back to flat retrieval when the course
 * has no comparable parents.
 */
async function hierarchicalCandidates({ allowedVideoIds, queryVector }) {
  const parents = await VideoSegmentParent.find({
    videoId: { $in: allowedVideoIds },
    isActive: true,
    embeddingDimension: queryVector.length,
  })
    .select('parentId childChunkIds embedding')
    .limit(2000)
    .lean();
  const ranked = parents
    .map((parent) => ({ parent, score: computeCosineSimilarity(queryVector, parent.embedding) }))
    .filter((entry) => entry.score !== null)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);
  if (!ranked.length) return null;
  return {
    parentIds: ranked.map((entry) => entry.parent.parentId),
    chunkIds: [...new Set(ranked.flatMap((entry) => entry.parent.childChunkIds || []))],
  };
}

/** Previous and next segment of the best hits, for context (never quoted by the template). */
function neighborHits(index, ranked, vectorScores, lexical) {
  const taken = new Set(ranked.map((entry) => entry.key));
  const hits = [];
  for (const anchor of ranked.slice(0, NEIGHBOR_ANCHORS)) {
    const list = index.byVideo.get(String(anchor.segment.videoId)) || [];
    const at = list.findIndex((doc) => doc.key === anchor.key);
    if (at === -1) continue;
    for (const doc of [list[at - 1], list[at + 1]]) {
      if (!doc || taken.has(doc.key) || hits.length >= NEIGHBOR_LIMIT) continue;
      taken.add(doc.key);
      hits.push(
        toHit(doc.segment, vectorScores.get(doc.key)?.score ?? 0, 'neighbor', {
          coverage: round(lexical.get(doc.key)?.coverage || 0),
          neighborOf: anchor.key,
        }),
      );
    }
  }
  return hits;
}

/**
 * Hybrid retrieval: vector similarity and BM25 keyword scores are fused by rank (RRF), then
 * reranked by coverage (how much of the question a segment talks about). The question is
 * first corrected (homophone typos) and expanded with glossary synonyms; when that changed
 * it, `embed` (text -> vector) re-embeds the corrected wording for the vector side.
 *
 * Returns { hits, method, parentIds, query } where every hit has score (cosine, 0 when the
 * segment was found by keywords only), coverage (0-1) and fused (the ranking score), and
 * query = { corrections, expansions, lectureFocus, reembedded }.
 */
async function retrieveSegments({ allowedVideoIds, queryVector, questionText, topK = env.qa.topK, videos = [], embed = null }) {
  if (!allowedVideoIds.length) return { hits: [], method: 'empty_scope', parentIds: [], query: null };

  const index = await lexicalIndexFor(allowedVideoIds);
  const refs = referencedVideos(questionText, videos);
  const plan = planQuery(questionText, index, { strip: refs.matched });
  let vector = queryVector;
  let reembedded = false;
  if (plan.changed && embed && plan.searchText) {
    try {
      vector = await embed(plan.searchText);
      reembedded = true;
    } catch (error) {
      logger.warn('retrieval_reembed_failed', { error: error.message });
    }
  }

  let method = env.qa.vectorSearchMode === 'atlas' ? 'hybrid_atlas' : 'hybrid_memory';
  let parentIds = [];
  let restrict = null;
  if (env.qa.hierarchicalRetrievalEnabled) {
    const candidates = await hierarchicalCandidates({ allowedVideoIds, queryVector: vector });
    if (candidates?.chunkIds.length) {
      restrict = new Set(candidates.chunkIds);
      parentIds = candidates.parentIds;
      method = 'hierarchical';
    }
  }
  const vectorScores =
    env.qa.vectorSearchMode === 'atlas' && !restrict
      ? await atlasVectorScores({ allowedVideoIds, queryVector: vector, limit: Math.max(topK * 3, 45) })
      : await memoryVectorScores({ allowedVideoIds, queryVector: vector, restrictChunkIds: restrict ? [...restrict] : null });
  const lexical = scoreQuery(index, plan);
  if (!vectorScores.size && index.n) {
    // Nothing comparable (e.g. the embedding provider changed and segments were not
    // re-embedded yet): keywords alone still answer instead of failing the question.
    logger.warn('retrieval_keyword_fallback', { segments: index.n });
    method = 'keyword';
  }

  const pool = new Map();
  for (const [key, { score, segment }] of vectorScores) pool.set(key, { key, segment, cosine: score, lexical: 0, coverage: 0 });
  for (const [key, entry] of lexical) {
    const doc = index.byKey.get(key);
    if (!doc || (restrict && !restrict.has(doc.segment.chunkId))) continue;
    const candidate = pool.get(key) || { key, segment: doc.segment, cosine: null, lexical: 0, coverage: 0 };
    candidate.lexical = entry.lexical;
    candidate.coverage = entry.coverage;
    pool.set(key, candidate);
  }
  let candidates = [...pool.values()];
  if (!candidates.length) {
    return { hits: [], method, parentIds, query: describePlan(plan, null, reembedded) };
  }

  let lectureFocus = null;
  if (refs.videos.length) {
    const ids = new Set(refs.videos.map((video) => String(video._id)));
    const focused = candidates.filter((c) => ids.has(String(c.segment.videoId)));
    if (focused.some((c) => c.coverage >= LECTURE_FOCUS_COVERAGE)) {
      candidates = focused;
      lectureFocus = [...ids];
    }
  }

  candidates
    .filter((c) => c.cosine !== null)
    .sort((a, b) => b.cosine - a.cosine)
    .forEach((c, i) => {
      c.vectorRank = i + 1;
    });
  candidates
    .filter((c) => c.lexical > 0)
    .sort((a, b) => b.lexical - a.lexical)
    .forEach((c, i) => {
      c.lexicalRank = i + 1;
    });
  for (const c of candidates) {
    const rrf = (c.vectorRank ? 1 / (RRF_K + c.vectorRank) : 0) + (c.lexicalRank ? 1 / (RRF_K + c.lexicalRank) : 0);
    c.fused = rrf * (1 + c.coverage);
  }
  candidates.sort((a, b) => b.fused - a.fused || b.coverage - a.coverage || (b.cosine ?? 0) - (a.cosine ?? 0));

  const ranked = candidates.slice(0, topK);
  const hits = ranked.map((c) =>
    toHit(c.segment, c.cosine ?? 0, method, { coverage: round(c.coverage), fused: round(c.fused, 6) }),
  );
  hits.push(...neighborHits(index, ranked, vectorScores, lexical));
  return { hits, method, parentIds, query: describePlan(plan, lectureFocus, reembedded) };
}

function describePlan(plan, lectureFocus, reembedded) {
  return {
    corrections: plan.corrections,
    expansions: plan.expansions,
    lectureFocus,
    reembedded,
  };
}

/**
 * Segments for an overview question (see utils/overviewIntent.js). Whole course: the one or
 * two segments per video that best match its title, in course order. Named videos: segments
 * spread evenly over each video. No similarity search: every video must be represented.
 */
async function overviewSegments(overview) {
  const videos = overview.videos.slice(0, OVERVIEW_SEGMENT_LIMIT);
  const ids = videos.map((video) => String(video._id));
  const segments = await VideoSegment.find({ videoId: { $in: ids } })
    .select(SEGMENT_FIELDS)
    .sort({ startSec: 1 })
    .limit(MEMORY_SCAN_LIMIT)
    .lean();
  const byVideo = new Map(ids.map((id) => [id, []]));
  const seen = new Set();
  for (const segment of segments) {
    const key = segmentKey(segment);
    if (seen.has(key) || !segment.text) continue;
    seen.add(key);
    byVideo.get(String(segment.videoId))?.push(segment);
  }
  const withText = videos.filter((video) => byVideo.get(String(video._id)).length);
  if (!withText.length) return [];
  const hits = [];
  if (overview.scope === 'course') {
    const perVideo = withText.length * 2 <= OVERVIEW_SEGMENT_LIMIT ? 2 : 1;
    for (const video of withText) {
      for (const segment of representativeSegments(byVideo.get(String(video._id)), video.title, perVideo)) hits.push(toHit(segment, 1, 'overview'));
    }
  } else {
    const perVideo = Math.max(1, Math.floor(OVERVIEW_SEGMENT_LIMIT / withText.length));
    for (const video of withText) {
      for (const segment of spreadSegments(byVideo.get(String(video._id)), perVideo)) hits.push(toHit(segment, 1, 'overview'));
    }
  }
  return hits;
}

/** Drops cached keyword indexes (tests, and after bulk transcript changes). */
function clearRetrievalCache() {
  indexCache.clear();
}

module.exports = { retrieveSegments, overviewSegments, clearRetrievalCache };
