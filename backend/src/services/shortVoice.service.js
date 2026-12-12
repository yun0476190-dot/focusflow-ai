'use strict';

/**
 * AI narration for shorts made from a script: each beat's narration becomes one WAV clip
 * (Gemini text-to-speech), which the browser plays under the drawn frames and records into
 * the video. Clips are cached on disk per script, so a second take, a rehearsal or another
 * teacher of the course costs nothing.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { env } = require('../config/env');
const { USAGE_EVENTS } = require('../constants/enums');
const UsageLog = require('../models/usageLog.model');
const { AppError, badRequest, notFound, tooMany } = require('../utils/appError');
const { startOfTaipeiDay } = require('../utils/time');
const logger = require('../utils/logger');
const { recordUsage } = require('./usageLog.service');
const { loadManageableScript } = require('./shortScript.service');

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const SAMPLE_RATE = 24_000;
const MAX_TEXT_LENGTH = 400;
const CACHE_VERSION = 1;

/** Gemini prebuilt voices offered to teachers (id -> how it sounds). */
const VOICES = Object.freeze({
  Kore: '沉穩',
  Charon: '知性',
  Sulafat: '溫暖',
  Puck: '活潑',
});
const DEFAULT_VOICE = 'Kore';

const SPEED_STYLES = Object.freeze({
  slow: '語速稍慢，咬字清楚',
  normal: '語速自然',
  fast: '語速稍快，有精神',
});
const BASE_STYLE = '用台灣口音的華語，像老師為學生講解重點，親切清楚';

/** gemini | mock | null (off). auto uses Gemini whenever GEMINI_API_KEY is set. */
function voiceProvider() {
  const provider = env.shortVoice.provider;
  if (provider === 'mock') return 'mock';
  if (provider === 'auto' || provider === 'gemini') return env.geminiApiKey ? 'gemini' : null;
  return null;
}

/** What the SPA needs to offer AI narration (no secrets). */
function publicStatus() {
  const provider = voiceProvider();
  return {
    enabled: Boolean(provider),
    provider,
    defaultVoice: DEFAULT_VOICE,
    voices: Object.entries(VOICES).map(([id, label]) => ({ id, label })),
  };
}

/* ------------------------------------------------------------------ WAV */

function wavFromPcm(pcm, sampleRate = SAMPLE_RATE, channels = 1) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

const isWav = (buffer) => buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WAVE';

/** Finds the fmt and data chunks; a streamed WAV may leave the data size unset (0 or 0xFFFFFFFF). */
function readWav(buffer) {
  if (!isWav(buffer)) return null;
  let offset = 12;
  let byteRate = null;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ' && body + 16 <= buffer.length) byteRate = buffer.readUInt32LE(body + 8);
    if (id === 'data') {
      const available = buffer.length - body;
      const dataSize = size === 0 || size === 0xffffffff || size > available ? available : size;
      return { byteRate, dataOffset: body, dataSize, declaredSize: size };
    }
    offset = body + size + (size % 2);
  }
  return null;
}

function wavDurationSec(buffer) {
  const wav = readWav(buffer);
  if (!wav?.byteRate) return null;
  return Math.round((wav.dataSize / wav.byteRate) * 1000) / 1000;
}

/**
 * Gemini returns a complete WAV (3.8 models) or headerless 16-bit little-endian PCM labelled
 * audio/L16;rate=24000 (earlier models). Either way the browser gets a WAV with correct sizes.
 */
function normalizeAudio(base64, mimeType = '') {
  const bytes = Buffer.from(String(base64 || ''), 'base64');
  if (!bytes.length) return null;
  if (isWav(bytes)) {
    const wav = readWav(bytes);
    if (!wav) return null;
    if (wav.declaredSize === wav.dataSize) return bytes;
    const fixed = Buffer.from(bytes.subarray(0, wav.dataOffset + wav.dataSize));
    fixed.writeUInt32LE(fixed.length - 8, 4);
    fixed.writeUInt32LE(wav.dataSize, wav.dataOffset - 4);
    return fixed;
  }
  const type = String(mimeType).toLowerCase();
  if (type && !/l16|pcm|raw/.test(type)) return null;
  const rate = Number(type.match(/rate=(\d+)/)?.[1]) || SAMPLE_RATE;
  const pcm = bytes.length % 2 ? bytes.subarray(0, bytes.length - 1) : bytes;
  return wavFromPcm(pcm, rate);
}

/* ------------------------------------------------------------------ providers */

const PAUSES = { '，': 0.16, '、': 0.12, '；': 0.2, '：': 0.16, ',': 0.16, '。': 0.32, '！': 0.32, '？': 0.32, '.': 0.32, '!': 0.32, '?': 0.32, '…': 0.4 };
const MOCK_CHARS_PER_SECOND = { slow: 3.5, normal: 4.5, fast: 5.5 };

/**
 * Stand-in narration for development and tests (SHORT_VOICE_PROVIDER=mock): a soft hum per
 * character with pauses at punctuation, so timing, playback and recording behave like speech.
 */
function mockSpeech(text, speed = 'normal') {
  const syllable = 1 / (MOCK_CHARS_PER_SECOND[speed] || MOCK_CHARS_PER_SECOND.normal);
  const pieces = [];
  let index = 0;
  for (const char of String(text)) {
    if (/\s/.test(char)) continue;
    const pause = PAUSES[char];
    if (pause !== undefined) {
      pieces.push({ seconds: pause, f0: 0 });
      continue;
    }
    if (/[「」『』（）()《》"'“”]/.test(char)) continue;
    pieces.push({ seconds: syllable, f0: 150 + 35 * Math.sin(index * 1.7) + (index % 3) * 12 });
    index += 1;
  }
  const total = Math.max(1, Math.round(pieces.reduce((sum, p) => sum + p.seconds, 0) * SAMPLE_RATE));
  const pcm = Buffer.alloc(total * 2);
  let at = 0;
  for (const piece of pieces) {
    const count = Math.round(piece.seconds * SAMPLE_RATE);
    for (let i = 0; i < count && at < total; i += 1, at += 1) {
      if (!piece.f0) continue;
      const x = i / count;
      const envelope = Math.min(1, x / 0.08) * Math.min(1, (1 - x) / 0.35);
      const t = i / SAMPLE_RATE;
      const wave = Math.sin(2 * Math.PI * piece.f0 * t) + 0.45 * Math.sin(4 * Math.PI * piece.f0 * t) + 0.2 * Math.sin(6 * Math.PI * piece.f0 * t);
      pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, wave * envelope * 0.18)) * 32767), at * 2);
    }
  }
  return wavFromPcm(pcm);
}

function modelChain() {
  const chain = [env.shortVoice.model, ...env.shortVoice.fallbackModels].map((m) => String(m || '').replace(/^models\//, '').trim()).filter(Boolean);
  return [...new Set(chain)];
}

function providerError(status, message) {
  const error = new Error(message);
  error.upstreamStatus = status;
  // A rejected key or a blocked location (401/403) fails on every model; anything else
  // (busy, out of quota, retired model, unsupported field, timeout) may work on the next one.
  error.retryable = ![401, 403].includes(status);
  return error;
}

async function postTts(model, body, timeoutMs) {
  let response;
  try {
    response = await fetch(`${GEMINI_BASE}/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': env.geminiApiKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw providerError(null, error.name === 'TimeoutError' || error.name === 'AbortError' ? '逾時' : error.message);
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw providerError(response.status, payload.error?.message || `HTTP ${response.status}`);
  const parts = payload.candidates?.[0]?.content?.parts || [];
  const audio = parts.map((part) => part.inlineData || part.inline_data).find((data) => data?.data);
  const wav = audio ? normalizeAudio(audio.data, audio.mimeType || audio.mime_type) : null;
  if (!wav) {
    const reason = payload.candidates?.[0]?.finishReason || payload.promptFeedback?.blockReason || 'EMPTY';
    throw providerError(null, `模型沒有回傳語音（${reason}）`);
  }
  return wav;
}

function ttsBody(text, voice, style) {
  return {
    contents: [{ role: 'user', parts: [style ? { text, speechMetadata: { style } } : { text }] }],
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
    },
  };
}

/**
 * One clip from the first model of SHORT_VOICE_MODEL + SHORT_VOICE_FALLBACK_MODELS that works,
 * within SHORT_VOICE_TIMEOUT_MS. The speaking style goes in speechMetadata (Gemini 3.8 TTS);
 * a model that rejects it (400) is asked again with the plain text.
 */
async function synthesizeWithGemini(text, { voice, style }) {
  const deadline = Date.now() + env.shortVoice.timeoutMs;
  const attempts = [];
  let lastError = null;
  for (const model of modelChain()) {
    const remaining = deadline - Date.now();
    if (remaining < 3000) break;
    try {
      try {
        return { wav: await postTts(model, ttsBody(text, voice, style), remaining), model };
      } catch (error) {
        if (error.upstreamStatus !== 400 || !style || deadline - Date.now() < 3000) throw error;
        return { wav: await postTts(model, ttsBody(text, voice, null), deadline - Date.now()), model };
      }
    } catch (error) {
      lastError = error;
      attempts.push({ model, status: error.upstreamStatus, message: String(error.message).slice(0, 200) });
      logger.warn('short_voice_model_failed', { model, status: error.upstreamStatus, error: error.message });
      if (!error.retryable) break;
    }
  }
  const reason = attempts.length ? attempts.map((a) => `${a.model}：${a.status ? `HTTP ${a.status} ` : ''}${a.message}`).join('；') : '逾時';
  if (attempts.length && attempts.every((a) => a.status === 429)) {
    const first = attempts[0];
    throw new AppError(
      429,
      'SHORT_VOICE_RATE_LIMITED',
      `AI 配音服務目前忙碌或額度已用完，請稍後再試；已產生的段落會保留。（${first.model}：${first.message.slice(0, 120)}）`,
      { attempts },
    );
  }
  if (lastError && [401, 403].includes(lastError.upstreamStatus)) {
    throw new AppError(502, 'SHORT_VOICE_FAILED', `AI 配音服務拒絕了請求，請檢查 GEMINI_API_KEY（${reason}）`, { attempts });
  }
  throw new AppError(502, 'SHORT_VOICE_FAILED', `AI 配音產生失敗（${reason}）`, { attempts });
}

/* ------------------------------------------------------------------ API */

const cacheFile = (scriptId, key) => path.join(env.upload.dir, 'short-voice', String(scriptId), `${key}.wav`);

const inFlight = new Map(); // cache key -> promise, so a double click asks the model once

async function assertDailyLimit(user) {
  const limit = env.shortVoice.dailyLimit;
  if (limit < 0) return;
  const used = await UsageLog.countDocuments({ userId: user._id, event: USAGE_EVENTS.SHORT_VOICE_GENERATE, timestamp: { $gte: startOfTaipeiDay() } });
  if (used >= limit) throw tooMany('SHORT_VOICE_DAILY_LIMIT', `今天產生的 AI 配音已達 ${limit} 段上限，明天再試；已產生過的段落可以繼續使用。`, { limit, used });
}

function presentClip(wav, extra) {
  return { audio: wav.toString('base64'), mimeType: 'audio/wav', durationSec: wavDurationSec(wav), ...extra };
}

/**
 * POST /short-scripts/:scriptId/voiceover { versionNo, beatIndex, voice, speed }:
 * the narration of one beat as a WAV clip (base64).
 */
async function synthesizeBeat(user, scriptId, body = {}) {
  const provider = voiceProvider();
  if (!provider) throw new AppError(503, 'SHORT_VOICE_NOT_CONFIGURED', 'AI 配音尚未設定：需要在後端設定 GEMINI_API_KEY');
  const { script, course } = await loadManageableScript(user, scriptId);
  const versionNo = Number(body.versionNo);
  const version = (script.versions || []).find((v) => v.versionNo === versionNo);
  if (!version) throw notFound('SHORT_SCRIPT_VERSION_NOT_FOUND', '找不到這個腳本版本');
  const beats = version.payload?.beats || [];
  const beatIndex = Number(body.beatIndex);
  if (!Number.isInteger(beatIndex) || beatIndex < 0 || beatIndex >= beats.length) throw badRequest('VALIDATION_ERROR', `beatIndex 必須是 0 到 ${beats.length - 1}`);
  const voice = body.voice ?? DEFAULT_VOICE;
  if (!Object.hasOwn(VOICES, voice)) throw badRequest('VALIDATION_ERROR', `voice 只能是 ${Object.keys(VOICES).join('、')}`);
  const speed = body.speed ?? 'normal';
  if (!Object.hasOwn(SPEED_STYLES, speed)) throw badRequest('VALIDATION_ERROR', 'speed 只能是 slow、normal 或 fast');
  const text = String(beats[beatIndex].narration || '').trim();
  if (!text) throw badRequest('SHORT_VOICE_EMPTY', '這一段沒有旁白');
  if (text.length > MAX_TEXT_LENGTH) throw badRequest('VALIDATION_ERROR', `一段旁白最多 ${MAX_TEXT_LENGTH} 字`);

  const key = crypto.createHash('sha256').update(JSON.stringify([CACHE_VERSION, provider, voice, speed, text])).digest('hex').slice(0, 40);
  const file = cacheFile(script._id, key);
  const meta = { provider, voice, speed, beatIndex };
  const cached = await fs.promises.readFile(file).catch(() => null);
  if (cached && isWav(cached)) return presentClip(cached, { ...meta, cached: true });

  const flightKey = `${script._id}:${key}`;
  if (!inFlight.has(flightKey)) {
    const job = (async () => {
      await assertDailyLimit(user);
      const style = `${BASE_STYLE}，${SPEED_STYLES[speed]}`;
      const { wav, model } = provider === 'mock' ? { wav: mockSpeech(text, speed), model: 'mock-tones' } : await synthesizeWithGemini(text, { voice, style });
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      await fs.promises.writeFile(file, wav).catch((error) => logger.warn('short_voice_cache_failed', { error: error.message }));
      await recordUsage({
        userId: user._id,
        courseId: course._id,
        event: USAGE_EVENTS.SHORT_VOICE_GENERATE,
        durationSec: wavDurationSec(wav),
        metadata: { scriptId: String(script._id), versionNo, beatIndex, provider, model, voice, speed, chars: text.length },
      });
      return { wav, model };
    })();
    inFlight.set(flightKey, job);
    job.finally(() => inFlight.delete(flightKey)).catch(() => {});
  }
  const { wav, model } = await inFlight.get(flightKey);
  return presentClip(wav, { ...meta, model, cached: false });
}

module.exports = {
  VOICES,
  DEFAULT_VOICE,
  voiceProvider,
  publicStatus,
  synthesizeBeat,
  wavFromPcm,
  wavDurationSec,
  normalizeAudio,
  mockSpeech,
  modelChain,
};
