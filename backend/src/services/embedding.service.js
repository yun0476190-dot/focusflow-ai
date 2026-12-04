'use strict';

const { env } = require('../config/env');
const { AppError } = require('../utils/appError');
const { mockEmbed } = require('../utils/mockEmbedding');
const { l2Normalize } = require('../utils/vectorSimilarity');

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';

/**
 * retrieval_prefix_v1 - asymmetric instructions for gemini-embedding-2, which has no taskType.
 * STT_Whisper/src/embedding_contract.py uses the same strings for documents. The mock provider
 * embeds raw text: shared prefix tokens would only add noise to a lexical hash.
 */
const PREFIXES = {
  retrieval_prefix_v1: {
    query: (text) => `task: question answering | query: ${text}`,
    document: (text, title) => `title: ${title || 'none'} | text: ${text}`,
  },
};

function prefixesFor(version = env.embedding.instructionVersion) {
  return PREFIXES[version] || PREFIXES.retrieval_prefix_v1;
}

/** The contract every stored segment embedding must match to be comparable with a query. */
function currentContract() {
  return {
    provider: env.embedding.provider,
    model: env.embedding.provider === 'mock' ? 'mock-hash-v1' : env.embedding.model,
    dimension: env.embedding.dimension,
    instructionVersion: env.embedding.instructionVersion,
    normalizationVersion: env.embedding.normalizationVersion,
    contractVersion: env.embedding.contractVersion,
  };
}

/** Mongo filter selecting segments whose embedding was produced under the current contract. */
function contractFilter() {
  const contract = currentContract();
  return {
    embeddingProvider: contract.provider,
    embeddingModel: contract.model,
    embeddingDimension: contract.dimension,
  };
}

function segmentMatchesContract(segment) {
  const contract = currentContract();
  return (
    segment.embeddingProvider === contract.provider &&
    segment.embeddingModel === contract.model &&
    segment.embeddingDimension === contract.dimension &&
    Array.isArray(segment.embedding) &&
    segment.embedding.length === contract.dimension
  );
}

async function geminiEmbed(text) {
  if (!env.geminiApiKey) throw new AppError(503, 'EMBEDDING_UNAVAILABLE', '尚未設定 GEMINI_API_KEY，無法產生問題向量');
  const model = env.embedding.model.replace(/^models\//, '');
  let response;
  try {
    response = await fetch(`${GEMINI_BASE}/models/${encodeURIComponent(model)}:embedContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': env.geminiApiKey },
      body: JSON.stringify({
        model: `models/${model}`,
        content: { parts: [{ text }] },
        outputDimensionality: env.embedding.dimension,
      }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (error) {
    throw new AppError(503, 'EMBEDDING_UNAVAILABLE', `向量服務連線失敗：${error.message}`);
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const status = response.status === 429 ? 429 : 503;
    throw new AppError(status, status === 429 ? 'EMBEDDING_RATE_LIMITED' : 'EMBEDDING_UNAVAILABLE', `向量服務錯誤：${body.error?.message || response.status}`);
  }
  const values = body.embedding?.values;
  if (!Array.isArray(values) || values.length !== env.embedding.dimension) {
    throw new AppError(503, 'EMBEDDING_UNAVAILABLE', '向量服務回傳的維度與設定不符');
  }
  return l2Normalize(values);
}

/** Embeds a user question under the current contract. */
async function embedQuery(text) {
  const contract = currentContract();
  if (contract.provider === 'mock') return { vector: mockEmbed(text, contract.dimension), contract };
  if (contract.provider === 'gemini') return { vector: await geminiEmbed(prefixesFor().query(text)), contract };
  throw new AppError(503, 'EMBEDDING_UNAVAILABLE', `不支援的 EMBEDDING_PROVIDER：${contract.provider}`);
}

/** Embeds document text (used by short-script topic grouping and dev tooling). */
async function embedDocument(text, title) {
  const contract = currentContract();
  if (contract.provider === 'mock') return { vector: mockEmbed(text, contract.dimension), contract };
  return { vector: await geminiEmbed(prefixesFor().document(text, title)), contract };
}

module.exports = { embedQuery, embedDocument, currentContract, contractFilter, segmentMatchesContract, prefixesFor };
