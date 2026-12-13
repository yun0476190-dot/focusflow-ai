'use strict';

const { env } = require('../config/env');
const { AppError } = require('../utils/appError');
const logger = require('../utils/logger');

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const OPENAI_URL = 'https://api.openai.com/v1/chat/completions';

/** Which model actually answers, for runtime metadata and cache fingerprints. */
function activeModel() {
  const provider = env.answer.provider;
  if (provider === 'gemini') return { provider, model: env.answer.model };
  if (provider === 'openai') return { provider, model: env.answer.openaiModel };
  return { provider: 'template', model: 'extractive-v1' };
}

function isModelProvider() {
  return ['gemini', 'openai'].includes(env.answer.provider);
}

function timeoutError() {
  return new AppError(504, 'ANSWER_GENERATION_TIMEOUT', 'AI 回答逾時，請稍後再試');
}

function upstreamError(message, status) {
  if (status === 429) return new AppError(429, 'ANSWER_PROVIDER_RATE_LIMITED', 'AI 服務目前忙碌，請稍後再試');
  return new AppError(502, 'ANSWER_GENERATION_FAILED', `AI 回答產生失敗：${message}`);
}

/**
 * Marks whether another model (or a later try) may succeed: overloads, rate limits, timeouts,
 * network errors and unknown/retired models are retryable; a rejected key or a blocked
 * location (401/403) is not.
 */
function retryable(error, retry) {
  error.retryable = retry;
  return error;
}

async function postJson(url, headers, body, timeoutMs) {
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') throw retryable(timeoutError(), true);
    throw retryable(upstreamError(error.message), true);
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = upstreamError(payload.error?.message || `HTTP ${response.status}`, response.status);
    error.upstreamStatus = response.status;
    throw retryable(error, ![401, 403].includes(response.status));
  }
  return payload;
}

/** ANSWER_MODEL first, then ANSWER_FALLBACK_MODELS, without duplicates. */
function geminiModelChain() {
  const chain = [env.answer.model, ...env.answer.fallbackModels].map((m) => String(m || '').replace(/^models\//, '').trim()).filter(Boolean);
  return [...new Set(chain)];
}

/**
 * Tries each model of the chain within one overall budget (timeoutMs); each model gets at
 * most ANSWER_ATTEMPT_TIMEOUT_MS. Free-tier models are often "experiencing high demand".
 */
async function generateWithGemini(options) {
  if (!env.geminiApiKey) throw new AppError(503, 'ANSWER_PROVIDER_NOT_CONFIGURED', '尚未設定 GEMINI_API_KEY');
  const deadline = Date.now() + options.timeoutMs;
  // Every failed model, kept on the result/error so question records show why (admin view).
  const attempts = [];
  let lastError = null;
  for (const model of geminiModelChain()) {
    const remaining = deadline - Date.now();
    if (remaining < 1500) break;
    const startedAt = Date.now();
    try {
      const result = await generateWithGeminiModel(model, options, Math.min(remaining, options.attemptTimeoutMs || env.answer.attemptTimeoutMs));
      if (attempts.length) result.attempts = attempts;
      return result;
    } catch (error) {
      lastError = error;
      attempts.push({ model, code: error.code, status: error.upstreamStatus || null, ms: Date.now() - startedAt, message: String(error.message).slice(0, 240) });
      if (!error.retryable) break;
      logger.warn('answer_model_unavailable', { model, code: error.code, error: error.message });
    }
  }
  const error = lastError || timeoutError();
  error.attempts = attempts;
  throw error;
}

async function generateWithGeminiModel(model, { system, messages, json, schema, temperature }, timeoutMs) {
  const generationConfig = { temperature };
  if (json) {
    generationConfig.responseMimeType = 'application/json';
    if (schema) generationConfig.responseSchema = schema;
  }
  const payload = await postJson(
    `${GEMINI_BASE}/models/${encodeURIComponent(model)}:generateContent`,
    { 'x-goog-api-key': env.geminiApiKey },
    {
      systemInstruction: { parts: [{ text: system }] },
      contents: messages.map((m) => ({ role: m.role === 'assistant' || m.role === 'model' ? 'model' : 'user', parts: [{ text: m.content }] })),
      generationConfig,
    },
    timeoutMs,
  );
  const candidate = payload.candidates?.[0];
  const text = (candidate?.content?.parts || []).map((part) => part.text || '').join('').trim();
  if (!text) {
    const reason = candidate?.finishReason || payload.promptFeedback?.blockReason || 'EMPTY';
    throw retryable(upstreamError(`模型沒有回傳內容（${reason}）`), true);
  }
  const usage = payload.usageMetadata || {};
  return {
    text,
    provider: 'gemini',
    model,
    usage: {
      promptTokens: usage.promptTokenCount || 0,
      completionTokens: (usage.candidatesTokenCount || 0) + (usage.thoughtsTokenCount || 0),
      totalTokens: usage.totalTokenCount || 0,
    },
  };
}

async function generateWithOpenAI({ system, messages, json, temperature, timeoutMs }) {
  if (!env.openaiApiKey) throw new AppError(503, 'ANSWER_PROVIDER_NOT_CONFIGURED', '尚未設定 OPENAI_API_KEY');
  const model = env.answer.openaiModel;
  const body = {
    model,
    temperature,
    messages: [
      { role: 'system', content: system },
      ...messages.map((m) => ({ role: m.role === 'model' || m.role === 'assistant' ? 'assistant' : 'user', content: m.content })),
    ],
  };
  if (json) body.response_format = { type: 'json_object' };
  const payload = await postJson(OPENAI_URL, { authorization: `Bearer ${env.openaiApiKey}` }, body, timeoutMs);
  const text = String(payload.choices?.[0]?.message?.content || '').trim();
  if (!text) throw upstreamError('模型沒有回傳內容');
  const usage = payload.usage || {};
  return {
    text,
    provider: 'openai',
    model,
    usage: {
      promptTokens: usage.prompt_tokens || 0,
      completionTokens: usage.completion_tokens || 0,
      totalTokens: usage.total_tokens || 0,
    },
  };
}

/**
 * One call to the configured chat model. messages: [{ role: 'user'|'assistant', content }].
 * Throws AppError 5xx/429 on provider problems; never returns an empty text.
 */
async function generate({ system, messages, json = false, schema = null, temperature = env.answer.temperature, timeoutMs = env.answer.timeoutMs, attemptTimeoutMs = null }) {
  const options = { system, messages, json, schema, temperature, timeoutMs, attemptTimeoutMs };
  if (env.answer.provider === 'gemini') return generateWithGemini(options);
  if (env.answer.provider === 'openai') return generateWithOpenAI(options);
  throw new AppError(503, 'ANSWER_PROVIDER_NOT_CONFIGURED', '目前沒有設定可用的語言模型');
}

/** Tolerant JSON extraction: strips code fences and falls back to the outermost {...}. */
function parseModelJson(text) {
  const raw = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try {
    return JSON.parse(raw);
  } catch {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(raw.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

/** Rough token estimate for budget accounting when no provider usage is available. */
function estimateTokens(text) {
  const value = String(text || '');
  const cjk = (value.match(/[㐀-鿿豈-﫿]/g) || []).length;
  return Math.ceil(cjk * 1.1 + (value.length - cjk) / 4);
}

module.exports = { generate, parseModelJson, activeModel, isModelProvider, estimateTokens, geminiModelChain };
