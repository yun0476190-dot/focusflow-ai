'use strict';

const { env } = require('../config/env');
const { AppError } = require('../utils/appError');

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
    if (error.name === 'TimeoutError' || error.name === 'AbortError') throw timeoutError();
    throw upstreamError(error.message);
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw upstreamError(payload.error?.message || `HTTP ${response.status}`, response.status);
  return payload;
}

async function generateWithGemini({ system, messages, json, schema, temperature, timeoutMs }) {
  if (!env.geminiApiKey) throw new AppError(503, 'ANSWER_PROVIDER_NOT_CONFIGURED', '尚未設定 GEMINI_API_KEY');
  const model = env.answer.model.replace(/^models\//, '');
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
    throw upstreamError(`模型沒有回傳內容（${reason}）`);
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
async function generate({ system, messages, json = false, schema = null, temperature = env.answer.temperature, timeoutMs = env.answer.timeoutMs }) {
  const options = { system, messages, json, schema, temperature, timeoutMs };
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

module.exports = { generate, parseModelJson, activeModel, isModelProvider, estimateTokens };
