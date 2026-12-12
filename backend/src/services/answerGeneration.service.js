'use strict';

const { env } = require('../config/env');
const { formatTimestamp } = require('../utils/time');
const { truncate } = require('../utils/textEncoding');
const llm = require('./llmClient.service');
const { contentFeatures } = require('../utils/mockEmbedding');
const { representativeSegments } = require('../utils/overviewIntent');
const logger = require('../utils/logger');
const { ANSWER_SOURCES } = require('../constants/enums');

const NO_ANSWER_TEXT = '目前資料庫片段不足以回答這個問題。';
const FALLBACK_NOTICE = '（AI 助教目前忙碌，以下直接摘錄課程影片的相關片段。）';
/** Starts every general-knowledge answer, so no reader (web, LINE, CSV export) takes it for the lecture. */
const GENERAL_NOTICE = '（課程影片沒有提到這個問題，以下是一般說明，請以老師的說法為準。）';
/** Provider outages that the extractive answer can cover; config errors still surface. */
const OUTAGE_CODES = new Set(['ANSWER_GENERATION_FAILED', 'ANSWER_GENERATION_TIMEOUT', 'ANSWER_PROVIDER_RATE_LIMITED']);
const NO_USAGE = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
/** Overview answers cite one segment per lecture, so they may cite more than QA_CITATION_LIMIT. */
const OVERVIEW_CITATION_LIMIT = 10;
const OVERVIEW_HINTS = {
  course: '（這是整理整門課重點的問題：請依影片順序逐講條列，每講一到兩句，可以超過 150 字。）',
  video: '（這是整理影片重點的問題：請依時間順序條列這支影片的重點。）',
};

const ANSWER_SCHEMA = {
  type: 'OBJECT',
  properties: {
    mode: { type: 'STRING', enum: ['transcript', 'general', 'none'] },
    answer: { type: 'STRING' },
    used: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['mode', 'answer', 'used'],
};

/**
 * qa_prompt_v4 - graded answering. The model names the case (mode): "transcript" (grounded in
 * the numbered segments), "general" (the subject but not the lectures; only when the course
 * allows it, labelled for the student) or "none" (unrelated, or logistics only the teacher knows).
 */
/** One line per table of the course's sample database, for the prompt. */
function describeSchema(tables = []) {
  return tables
    .map((table) => {
      const columns = (table.columns || []).map((c) => `${c.name}${c.type ? ` ${c.type}` : ''}${c.pk ? ' 主鍵' : ''}`).join(', ');
      return `  ${table.name}(${columns})${table.kind === 'view' ? '［檢視表］' : ''}，${table.rowCount ?? 0} 筆`;
    })
    .join('\n');
}

/** Prompt lines for courses with code practice (course.sandbox): what the AI's code runs on. */
function sandboxRules(sandbox) {
  if (!sandbox) return [];
  const lines = [];
  if (sandbox.sqlEnabled) {
    const schema = describeSchema(sandbox.sqlSchema);
    lines.push(
      schema
        ? `- 這門課有一個 SQLite 範例資料庫，學生可以在網頁上直接執行 SQL。資料表：\n${truncate(schema, 1500)}`
        : '- 這門課有一個空的 SQLite 練習資料庫，學生可以在網頁上直接執行 SQL。',
    );
    lines.push('- 需要 SQL 範例時（transcript 模式也可以用它說明片段裡的觀念），請用上面的資料表寫 SQLite 能直接執行的語法，放在 ```sql 程式碼區塊；系統會實際執行並把結果顯示給學生，不要自己寫出執行結果。');
  }
  if (sandbox.pythonEnabled) {
    lines.push('- 需要 Python 範例時放在 ```python 程式碼區塊，學生可以在網頁上直接執行（只有標準函式庫，不支援 input()）。');
  }
  return lines;
}

function buildSystemPrompt(courseTitle, { allowGeneral = false, courseDescription = '', sandbox = null } = {}) {
  const lines = [`你是「FocusFlow AI」的課程助教，正在回答課程「${courseTitle}」學生的問題。`];
  if (courseDescription) lines.push(`課程簡介：${truncate(courseDescription.replace(/\s+/g, ' '), 300)}`);
  lines.push('先判斷問題屬於哪一種情況，寫在 JSON 的 mode：');
  lines.push('1. mode="transcript"：使用者訊息中編號 S1、S2… 的課程影片逐字稿片段足以回答。只能根據這些片段回答，不可加入片段以外的說法；used 列出實際用到的片段編號。');
  if (allowGeneral) {
    lines.push('2. mode="general"：片段不足以回答，但問題屬於這門課的學科範圍（相關的觀念、工具、語法或延伸知識）。用正確的一般專業知識簡要回答，不要說影片有提到；used 為空陣列。');
    lines.push(`3. mode="none"：問題與這門課的學科無關，或是課務問題（考試範圍、作業期限、成績、點名等只有老師知道的事）。answer 必須完全等於「${NO_ANSWER_TEXT}」，used 為空陣列。`);
  } else {
    lines.push(`2. mode="none"：片段不足以回答，或問題與課程無關。answer 必須完全等於「${NO_ANSWER_TEXT}」，used 為空陣列。`);
  }
  lines.push('其他規則：');
  lines.push('- 使用繁體中文，語氣清楚友善，150 字以內為佳；可以用條列整理重點。');
  lines.push('- 逐字稿可能有語音辨識錯字，請依上下文理解，但不要捏造內容。');
  lines.push('- answer 內文不要出現 S1、S2 等編號。');
  lines.push(...sandboxRules(sandbox));
  lines.push('- 只輸出 JSON：{"mode": "transcript", "answer": "...", "used": ["S1", "S3"]}。');
  return lines.join('\n');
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
  const material = blocks.length ? blocks.join('\n\n') : '（沒有找到相關的片段）';
  return `課程影片片段：\n${material}\n\n學生問題：${question}`;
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

/** A hybrid hit covering this much of the question is quoted even when its cosine is low. */
const TEMPLATE_STRONG_COVERAGE = 0.8;
/** Quotes must rank close to the best one (fused score), so a weak extra hit is left out. */
const TEMPLATE_RELATIVE_SCORE = 0.6;

/**
 * Template provider: an extractive answer built from the best segments. Lets the whole system
 * run without an LLM key, and never invents content.
 *
 * Hybrid hits (with coverage) qualify when they cover most of the question, or cover part of
 * it and are semantically close; other hits need the cosine floor and a shared content word.
 * Neighbouring segments are context for a model and are never quoted.
 */
function generateTemplateAnswer(labeled, question) {
  const asked = contentFeatures(question);
  const overlaps = (text) => {
    const features = contentFeatures(text);
    for (const feature of asked) if (features.has(feature)) return true;
    return false;
  };
  const qualifies = (s) => {
    if (s.method === 'neighbor') return false;
    if (typeof s.coverage === 'number') {
      return s.coverage >= TEMPLATE_STRONG_COVERAGE || (s.coverage > 0 && s.score >= env.qa.minRelevanceScore);
    }
    return s.score >= env.qa.minRelevanceScore && overlaps(s.text);
  };
  const candidates = labeled.filter(qualifies);
  const best = candidates[0];
  const relevant = candidates
    .filter((s) => typeof s.fused !== 'number' || typeof best.fused !== 'number' || s.fused >= best.fused * TEMPLATE_RELATIVE_SCORE)
    .slice(0, env.qa.citationLimit);
  if (!relevant.length) return { answer: NO_ANSWER_TEXT, used: [] };
  const lines = relevant.map((s) => `• ${truncate(s.text.replace(/\s+/g, ' '), 110)}（《${s.videoTitle}》${formatTimestamp(s.startSec)}）`);
  return { answer: `根據課程影片的內容：\n${lines.join('\n')}`, used: relevant.map((s) => s.label) };
}

/**
 * Template overview: one line per lecture for the whole course, or the main points of the
 * named video(s) in playback order. Quotes the transcript only, like the template answer.
 */
function generateOverviewTemplate(labeled, overview) {
  const groups = [];
  const byVideo = new Map();
  for (const segment of labeled) {
    const key = String(segment.videoId);
    if (!byVideo.has(key)) {
      const group = { title: segment.videoTitle, segments: [] };
      byVideo.set(key, group);
      groups.push(group);
    }
    byVideo.get(key).segments.push(segment);
  }
  if (!groups.length) return { answer: NO_ANSWER_TEXT, used: [] };
  const quote = (segment, max) => truncate(segment.text.replace(/\s+/g, ' '), max);
  if (overview.scope === 'course') {
    const picks = groups.map((group) => ({ group, segment: representativeSegments(group.segments, group.title, 1)[0] }));
    const total = overview.videos?.length || groups.length;
    const head = total > groups.length ? `這門課共有 ${total} 支影片，以下是前 ${groups.length} 支的重點：` : `這門課共有 ${total} 支影片，各講重點如下：`;
    const lines = picks.map(({ group, segment }, i) => `${i + 1}. 《${group.title}》：${quote(segment, 80)}（${formatTimestamp(segment.startSec)}）`);
    return { answer: `${head}\n${lines.join('\n')}`, used: picks.map(({ segment }) => segment.label) };
  }
  const used = [];
  const sections = groups.map((group) => {
    const picks = representativeSegments(group.segments, group.title, groups.length === 1 ? 4 : 2);
    used.push(...picks.map((segment) => segment.label));
    const lines = picks.map((segment) => `• ${quote(segment, 110)}（${formatTimestamp(segment.startSec)}）`);
    return `《${group.title}》的重點依序是：\n${lines.join('\n')}`;
  });
  return { answer: sections.join('\n\n'), used };
}

/**
 * Generates an answer for already-retrieved hits.
 * history: [{ role: 'user'|'assistant', content }] of the current conversation (may be empty).
 * overview: from detectOverview, when the hits are an outline rather than search results.
 * allowGeneral: the course accepts labelled general-knowledge answers (course.aiGeneralAnswers).
 * sandbox: course.sandbox when the course has code practice (schema and rules go in the prompt).
 * repair: { previous, feedback } - ask again after the model's previous reply (raw text), e.g.
 *   with the errors its SQL raised; only meaningful with a model.
 * Returns { answer, usedLabels, labeled, noAnswer, answerSource, provider, model, usage, rawText }.
 */
async function generateAnswer({ question, courseTitle, courseDescription = '', hits, videosById, history = [], overview = null, allowGeneral = false, sandbox = null, repair = null }) {
  const template = (labeled) => (overview ? generateOverviewTemplate(labeled, overview) : generateTemplateAnswer(labeled, question));
  const groundedSource = overview ? ANSWER_SOURCES.OVERVIEW : ANSWER_SOURCES.TRANSCRIPT;
  const labeled = labelSegments(hits, videosById);
  const { provider, model } = llm.activeModel();
  // General answers need a model: without one (or without segments) nothing can be said.
  const generalAllowed = allowGeneral && !overview && llm.isModelProvider();
  if (!labeled.length && !generalAllowed) {
    return { answer: NO_ANSWER_TEXT, usedLabels: [], labeled, noAnswer: true, answerSource: null, provider, model, usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 } };
  }
  if (!llm.isModelProvider()) {
    const { answer, used } = template(labeled);
    return { answer, usedLabels: used, labeled, noAnswer: !used.length, answerSource: used.length ? groundedSource : null, provider, model, usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 } };
  }
  const messages = [
    ...history.slice(-env.qa.maxConversationTurns * 2).map((m) => ({ role: m.role, content: truncate(m.content, 600) })),
    { role: 'user', content: buildUserPrompt(overview ? `${question}\n${OVERVIEW_HINTS[overview.scope]}` : question, labeled) },
  ];
  if (repair) messages.push({ role: 'assistant', content: repair.previous }, { role: 'user', content: repair.feedback });
  let result;
  try {
    result = await llm.generate({ system: buildSystemPrompt(courseTitle, { allowGeneral: generalAllowed, courseDescription, sandbox }), messages, json: true, schema: ANSWER_SCHEMA });
  } catch (error) {
    if (!env.answer.templateFallback || !OUTAGE_CODES.has(error.code)) throw error;
    // Every model failed: still answer from the transcript (never invents content), and say
    // so. Nothing relevant to quote -> keep the outage error (failed questions cost no quota).
    const { answer, used } = template(labeled);
    if (!used.length) throw error;
    logger.warn('answer_template_fallback', { code: error.code, error: error.message });
    return {
      answer: `${FALLBACK_NOTICE}\n${answer}`,
      usedLabels: used,
      labeled,
      noAnswer: false,
      answerSource: groundedSource,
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
  let mode = '';
  if (parsed && typeof parsed.answer === 'string') {
    answer = stripLabels(parsed.answer);
    used = sanitizeUsed(parsed.used, labeled);
    mode = String(parsed.mode || '').trim().toLowerCase();
  } else {
    // Model ignored the JSON format: keep its text, recover labels it mentioned.
    answer = stripLabels(result.text);
    used = sanitizeUsed(result.text.match(/S\d+/gi), labeled);
  }
  let noAnswer = mode === 'none' || isNoAnswerReply(answer);
  let answerSource = groundedSource;
  if (!noAnswer && (mode === 'general' || !used.length)) {
    // Nothing from the lectures backs it: it may stand only as a labelled general answer.
    if (generalAllowed) {
      answerSource = ANSWER_SOURCES.GENERAL;
      used = [];
      answer = `${GENERAL_NOTICE}\n${answer}`;
    } else noAnswer = true;
  }
  if (noAnswer) {
    answer = NO_ANSWER_TEXT;
    used = [];
    answerSource = null;
  }
  return { answer, usedLabels: used, labeled, noAnswer, answerSource, mode: mode || null, provider: result.provider, model: result.model, usage: result.usage, attempts: result.attempts || [], rawText: result.text };
}

/** Citations = the used segments (in model order), capped by QA_CITATION_LIMIT by default. */
function buildCitations(labeled, usedLabels, videosById, limit = env.qa.citationLimit) {
  const byLabel = new Map(labeled.map((s) => [s.label, s]));
  return usedLabels
    .map((label) => byLabel.get(label))
    .filter(Boolean)
    .slice(0, limit)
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
  GENERAL_NOTICE,
  OVERVIEW_CITATION_LIMIT,
  generateAnswer,
  buildCitations,
  isNoAnswerReply,
  buildSystemPrompt,
  describeSchema,
  buildUserPrompt,
  labelSegments,
  stripLabels,
};
