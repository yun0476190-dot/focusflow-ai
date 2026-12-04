'use strict';

const { env } = require('../config/env');
const { formatTimestamp } = require('../utils/time');
const { truncate } = require('../utils/textEncoding');
const llm = require('./llmClient.service');
const { contentFeatures } = require('../utils/mockEmbedding');
const logger = require('../utils/logger');

const NO_ANSWER_TEXT = '目前資料庫片段不足以回答這個問題。';
const FALLBACK_NOTICE = '（AI 助教目前忙碌，以下直接摘錄課程影片的相關片段。）';
/** Provider outages that the extractive answer can cover; config errors still surface. */
const OUTAGE_CODES = new Set(['ANSWER_GENERATION_FAILED', 'ANSWER_GENERATION_TIMEOUT', 'ANSWER_PROVIDER_RATE_LIMITED']);
const NO_USAGE = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

const ANSWER_SCHEMA = {
  type: 'OBJECT',
  properties: {
    answer: { type: 'STRING' },
    used: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['answer', 'used'],
};

/** qa_prompt_v3 - grounded answering over numbered transcript segments. */
function buildSystemPrompt(courseTitle) {
  return [
    `你是「FocusFlow AI」的課程助教，正在回答課程「${courseTitle}」學生的問題。`,
    '規則：',
    '1. 只能根據使用者訊息中編號為 S1、S2… 的課程影片逐字稿片段回答，不可使用片段以外的知識或自行補充。',
    `2. 如果片段不足以回答，answer 必須完全等於「${NO_ANSWER_TEXT}」，used 為空陣列。`,
    '3. 使用繁體中文，語氣清楚友善，150 字以內為佳；可以用條列整理重點。',
    '4. 逐字稿可能有語音辨識錯字，請依上下文理解，但不要捏造內容。',
    '5. answer 內文不要出現 S1、S2 等編號；把實際用到的片段編號放在 used。',
    '6. 只輸出 JSON：{"answer": "...", "used": ["S1", "S3"]}。',
  ].join('\n');
}

function labelSegments(hits, videosById) {
  return hits.map((hit, index) => ({
    ...hit,
    label: `S${index + 1}`,
    videoTitle: videosById.get(String(hit.videoId))?.title || '課程影片',
  }));
}

function buildUserPrompt(question, labeled) {
  const blocks = labeled.map(
    (segment) =>
      `[${segment.label}] 《${segment.videoTitle}》 ${formatTimestamp(segment.startSec)}–${formatTimestamp(segment.endSec)}\n${segment.text}`,
  );
  return `課程影片片段：\n${blocks.join('\n\n')}\n\n學生問題：${question}`;
}

function isNoAnswerReply(answer) {
  const value = String(answer || '').replace(/\s+/g, '');
  return !value || value.includes(NO_ANSWER_TEXT.replace(/\s+/g, '')) || value.includes('資料庫片段不足以回答');
}

function sanitizeUsed(used, labeled) {
  const valid = new Set(labeled.map((s) => s.label));
  const list = Array.isArray(used) ? used : [];
  return [...new Set(list.map((label) => String(label).trim().toUpperCase()).filter((label) => valid.has(label)))];
}

function stripLabels(answer) {
  return String(answer || '')
    .replace(/[［\[(（]\s*S\d+(?:\s*[,，、]\s*S\d+)*\s*[］\])）]/gi, '')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

/**
 * Template provider: an extractive answer built from the best segments. Lets the whole system
 * run without an LLM key, and never invents content.
 */
function generateTemplateAnswer(labeled, question) {
  const asked = contentFeatures(question);
  const overlaps = (text) => {
    const features = contentFeatures(text);
    for (const feature of asked) if (features.has(feature)) return true;
    return false;
  };
  const relevant = labeled
    .filter((s) => s.score >= env.qa.minRelevanceScore && overlaps(s.text))
    .slice(0, env.qa.citationLimit);
  if (!relevant.length) return { answer: NO_ANSWER_TEXT, used: [] };
  const lines = relevant.map((s) => `• ${truncate(s.text.replace(/\s+/g, ' '), 110)}（《${s.videoTitle}》${formatTimestamp(s.startSec)}）`);
  return { answer: `根據課程影片的內容：\n${lines.join('\n')}`, used: relevant.map((s) => s.label) };
}

/**
 * Generates an answer for already-retrieved hits.
 * history: [{ role: 'user'|'assistant', content }] of the current conversation (may be empty).
 * Returns { answer, usedLabels, labeled, noAnswer, provider, model, usage }.
 */
async function generateAnswer({ question, courseTitle, hits, videosById, history = [] }) {
  const labeled = labelSegments(hits, videosById);
  const { provider, model } = llm.activeModel();
  if (!labeled.length) {
    return { answer: NO_ANSWER_TEXT, usedLabels: [], labeled, noAnswer: true, provider, model, usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 } };
  }
  if (!llm.isModelProvider()) {
    const { answer, used } = generateTemplateAnswer(labeled, question);
    return { answer, usedLabels: used, labeled, noAnswer: !used.length, provider, model, usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 } };
  }
  const messages = [
    ...history.slice(-env.qa.maxConversationTurns * 2).map((m) => ({ role: m.role, content: truncate(m.content, 600) })),
    { role: 'user', content: buildUserPrompt(question, labeled) },
  ];
  let result;
  try {
    result = await llm.generate({ system: buildSystemPrompt(courseTitle), messages, json: true, schema: ANSWER_SCHEMA });
  } catch (error) {
    if (!env.answer.templateFallback || !OUTAGE_CODES.has(error.code)) throw error;
    // Every model failed: still answer from the transcript (never invents content), and say
    // so. Nothing relevant to quote -> keep the outage error (failed questions cost no quota).
    const { answer, used } = generateTemplateAnswer(labeled, question);
    if (!used.length) throw error;
    logger.warn('answer_template_fallback', { code: error.code, error: error.message });
    return {
      answer: `${FALLBACK_NOTICE}\n${answer}`,
      usedLabels: used,
      labeled,
      noAnswer: false,
      provider: 'template',
      model: 'extractive-v1',
      usage: NO_USAGE,
      fallback: error.code,
      attempts: error.attempts || [],
    };
  }
  const parsed = llm.parseModelJson(result.text);
  let answer;
  let used;
  if (parsed && typeof parsed.answer === 'string') {
    answer = stripLabels(parsed.answer);
    used = sanitizeUsed(parsed.used, labeled);
  } else {
    // Model ignored the JSON format: keep its text, recover labels it mentioned.
    answer = stripLabels(result.text);
    used = sanitizeUsed(result.text.match(/S\d+/gi), labeled);
  }
  const noAnswer = isNoAnswerReply(answer);
  if (noAnswer) {
    answer = NO_ANSWER_TEXT;
    used = [];
  }
  return { answer, usedLabels: used, labeled, noAnswer, provider: result.provider, model: result.model, usage: result.usage, attempts: result.attempts || [] };
}

/** Citations = the used segments (in model order), capped by QA_CITATION_LIMIT. */
function buildCitations(labeled, usedLabels, videosById) {
  const byLabel = new Map(labeled.map((s) => [s.label, s]));
  return usedLabels
    .map((label) => byLabel.get(label))
    .filter(Boolean)
    .slice(0, env.qa.citationLimit)
    .map((segment) => {
      const video = videosById.get(String(segment.videoId));
      const youtubeVideoId = video?.youtubeVideoId && !String(video.youtubeVideoId).startsWith('mock_') ? video.youtubeVideoId : null;
      const startSec = Math.max(0, Math.floor(segment.startSec || 0));
      return {
        label: segment.label,
        videoId: String(segment.videoId),
        videoTitle: segment.videoTitle,
        segmentId: segment.segmentId,
        chunkId: segment.chunkId,
        startSec: segment.startSec,
        endSec: segment.endSec,
        timestamp: formatTimestamp(segment.startSec),
        transcript: truncate(segment.text, 300),
        score: segment.score,
        youtubeVideoId,
        jumpUrl: youtubeVideoId ? `https://www.youtube.com/watch?v=${youtubeVideoId}&t=${startSec}s` : null,
      };
    });
}

module.exports = {
  NO_ANSWER_TEXT,
  generateAnswer,
  buildCitations,
  isNoAnswerReply,
  buildSystemPrompt,
  buildUserPrompt,
  labelSegments,
  stripLabels,
};
