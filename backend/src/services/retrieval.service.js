'use strict';

const VideoSegment = require('../models/videoSegment.model');
const VideoSegmentParent = require('../models/videoSegmentParent.model');
const { env } = require('../config/env');
const { AppError } = require('../utils/appError');
const { computeCosineSimilarity, atlasScoreToCosine } = require('../utils/vectorSimilarity');
const { tokenizeUnits } = require('../utils/mockEmbedding');
const logger = require('../utils/logger');
const { contractFilter, segmentMatchesContract } = require('./embedding.service');

const SEGMENT_FIELDS = 'segmentId chunkId videoId courseId startSec endSec text';
const MEMORY_SCAN_LIMIT = 20_000;

function toHit(segment, score, method) {
  return {
    segmentId: segment.segmentId || segment.chunkId || String(segment._id),
    chunkId: segment.chunkId || segment.segmentId || String(segment._id),
    videoId: segment.videoId,
    startSec: segment.startSec ?? 0,
    endSec: segment.endSec ?? segment.startSec ?? 0,
    text: segment.text || '',
    score: Number.isFinite(score) ? Number(score.toFixed(6)) : 0,
    method,
  };
}

/**
 * Lexical fallback used when no stored embedding is comparable with the query (e.g. the
 * provider changed and segments were not re-embedded yet). Scores are an overlap ratio.
 */
function keywordScore(questionUnits, text) {
  if (!questionUnits.size) return 0;
  const units = new Set(tokenizeUnits(text));
  let hits = 0;
  for (const unit of questionUnits) if (units.has(unit)) hits += 1;
  return hits / questionUnits.size;
}

async function memorySearch({ allowedVideoIds, queryVector, questionText, topK, restrictChunkIds = null }) {
  const filter = { videoId: { $in: allowedVideoIds } };
  if (restrictChunkIds) filter.chunkId = { $in: restrictChunkIds };
  const compatible = await VideoSegment.find({ ...filter, ...contractFilter() })
    .select(`${SEGMENT_FIELDS} embedding embeddingProvider embeddingModel embeddingDimension`)
    .limit(MEMORY_SCAN_LIMIT)
    .lean();
  const scored = [];
  for (const segment of compatible) {
    if (!segmentMatchesContract(segment)) continue;
    const score = computeCosineSimilarity(queryVector, segment.embedding);
    if (score !== null) scored.push(toHit(segment, score, 'vector_memory'));
  }
  if (scored.length) {
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, topK);
  }
  // Nothing comparable: degrade to keyword overlap instead of failing the question.
  const all = await VideoSegment.find(filter).select(SEGMENT_FIELDS).limit(MEMORY_SCAN_LIMIT).lean();
  if (!all.length) return [];
  logger.warn('retrieval_keyword_fallback', { segments: all.length });
  const units = new Set(tokenizeUnits(questionText));
  return all
    .map((segment) => toHit(segment, keywordScore(units, segment.text), 'keyword'))
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

async function atlasSearch({ allowedVideoIds, queryVector, topK }) {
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
        numCandidates: Math.max(env.qa.numCandidates, topK * 10),
        limit: topK,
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
    return docs.map((doc) => toHit(doc, atlasScoreToCosine(doc.score), 'vector_atlas'));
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

/**
 * Returns up to topK hits restricted to the course scope. allowedVideoIds is the only gate:
 * a segment outside it can never be returned, whatever the search mode.
 */
async function retrieveSegments({ allowedVideoIds, queryVector, questionText, topK = env.qa.topK }) {
  if (!allowedVideoIds.length) return { hits: [], method: 'empty_scope', parentIds: [] };
  if (env.qa.hierarchicalRetrievalEnabled) {
    const candidates = await hierarchicalCandidates({ allowedVideoIds, queryVector });
    if (candidates && candidates.chunkIds.length) {
      const hits = await memorySearch({ allowedVideoIds, queryVector, questionText, topK, restrictChunkIds: candidates.chunkIds });
      if (hits.length) return { hits, method: 'hierarchical', parentIds: candidates.parentIds };
    }
  }
  const hits =
    env.qa.vectorSearchMode === 'atlas'
      ? await atlasSearch({ allowedVideoIds, queryVector, topK })
      : await memorySearch({ allowedVideoIds, queryVector, questionText, topK });
  return { hits, method: hits[0]?.method || env.qa.vectorSearchMode, parentIds: [] };
}

module.exports = { retrieveSegments, keywordScore };
