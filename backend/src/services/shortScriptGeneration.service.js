'use strict';

const { env } = require('../config/env');
const { AppError, unprocessable } = require('../utils/appError');
const { formatTimestamp } = require('../utils/time');
const { truncate } = require('../utils/textEncoding');
const logger = require('../utils/logger');
const llm = require('./llmClient.service');

/** The fixed 8-beat "misconception -> turn" arc of a 45–60 s teaching short. */
const BEATS = Object.freeze([
  { no: 1, key: 'hook', label: '開場提問', needsEvidence: false },
  { no: 2, key: 'context', label: '情境', needsEvidence: true },
  { no: 3, key: 'misconception', label: '常見誤解', needsEvidence: true },
  { no: 4, key: 'turn', label: '轉折', needsEvidence: true },
  { no: 5, key: 'concept', label: '核心觀念', needsEvidence: true },
  { no: 6, key: 'example', label: '例子', needsEvidence: true },
  { no: 7, key: 'recap', label: '重點回顧', needsEvidence: true },
  { no: 8, key: 'cta', label: '行動呼籲', needsEvidence: false },
]);

const TRANSITION_CUES = ['但是', '然而', '不過', '其實', '可是', '反而', '事實上', '相反', '卻', '並不是', '不是', 'however', 'but', 'actually'];
const MAX_NARRATION = 120;
const MAX_TOTAL_NARRATION = 650;

function findTransitionCue(text) {
  const lower = String(text || '').toLowerCase();
  return TRANSITION_CUES.find((cue) => lower.includes(cue)) || null;
}

/**
 * The arc needs a real contrast in the source material; without one the "turn" beat would be
 * invented. Returns the evidence item carrying the cue, or throws 422.
 */
function assertArcApplicable(evidence) {
  const carrier = evidence.find((item) => findTransitionCue(item.rawText));
  if (!carrier) {
    throw unprocessable('SHORT_SCRIPT_ARC_NOT_APPLICABLE', '證據片段中沒有轉折語句（如「但是」「其實」），不適合八段式「誤解→轉折」短影片，請換一個主題或調整證據');
  }
  return carrier;
}

/** Returns a list of problems; an empty list means the payload is valid. */
function validatePayload(payload, evidence) {
  const problems = [];
  const codes = new Set(evidence.map((e) => e.code));
  if (!payload || typeof payload !== 'object') return ['輸出不是 JSON 物件'];
  if (!String(payload.title || '').trim()) problems.push('缺少 title');
  if (!Array.isArray(payload.beats) || payload.beats.length !== BEATS.length) {
    problems.push(`beats 必須剛好 ${BEATS.length} 段`);
    return problems;
  }
  let total = 0;
  payload.beats.forEach((beat, index) => {
    const spec = BEATS[index];
    if (!beat || beat.key !== spec.key) problems.push(`第 ${index + 1} 段的 key 必須是 ${spec.key}`);
    const narration = String(beat?.narration || '').trim();
    total += narration.length;
    if (!narration) problems.push(`第 ${index + 1} 段缺少 narration`);
    if (narration.length > MAX_NARRATION) problems.push(`第 ${index + 1} 段 narration 超過 ${MAX_NARRATION} 字`);
    const cited = Array.isArray(beat?.evidence) ? beat.evidence : [];
    const unknown = cited.filter((code) => !codes.has(code));
    if (unknown.length) problems.push(`第 ${index + 1} 段引用了不存在的證據 ${unknown.join(',')}`);
    if (spec.needsEvidence && !cited.some((code) => codes.has(code))) problems.push(`第 ${index + 1} 段（${spec.label}）必須引用至少一個證據`);
  });
  if (total > MAX_TOTAL_NARRATION) problems.push(`旁白總長 ${total} 字，超過 ${MAX_TOTAL_NARRATION} 字`);
  return problems;
}

function normalizePayload(payload) {
  return {
    title: truncate(String(payload.title || '').trim(), 60),
    visualMetaphor: payload.visualMetaphor ? truncate(String(payload.visualMetaphor).trim(), 200) : null,
    beats: payload.beats.map((beat, index) => ({
      no: index + 1,
      key: BEATS[index].key,
      label: BEATS[index].label,
      narration: String(beat.narration || '').trim(),
      onScreenText: truncate(String(beat.onScreenText || '').trim(), 40),
      evidence: [...new Set((beat.evidence || []).map(String))],
    })),
  };
}

const endSentence = (text) => (/[。！？!?…]$/.test(text) ? text : `${text}。`);

function firstSentence(text, max = 70) {
  const sentence = String(text || '').split(/(?<=[。！？!?])/)[0] || text;
  return truncate(sentence.replace(/\s+/g, ' ').trim(), max);
}

/** Deterministic script from the evidence; used when no LLM is configured. */
function generateTemplatePayload({ topic, evidence }) {
  const carrier = assertArcApplicable(evidence);
  const cue = findTransitionCue(carrier.rawText);
  const cueIndex = carrier.rawText.toLowerCase().indexOf(cue);
  // 「很多同學以為…，但是其實…」: the misconception is the clause before the cue, without its comma.
  const before = carrier.rawText.slice(0, cueIndex).replace(/[，,、；;：:\s]+$/, '').trim() || carrier.rawText;
  const after = carrier.rawText.slice(cueIndex).trim();
  const others = evidence.filter((e) => e.code !== carrier.code);
  const pick = (i) => others[i % Math.max(others.length, 1)] || carrier;
  const contextSource = pick(0);
  const conceptSource = pick(1);
  const exampleSource = pick(2);
  const payload = {
    title: truncate(`${topic}：一分鐘搞懂`, 60),
    visualMetaphor: `用「一個常見誤會被翻轉」的對比畫面呈現「${truncate(topic, 20)}」`,
    beats: [
      { key: 'hook', narration: truncate(`你真的懂「${topic}」嗎？很多同學都在這裡卡關。`, MAX_NARRATION), onScreenText: truncate(topic, 20), evidence: [] },
      { key: 'context', narration: firstSentence(contextSource.rawText), onScreenText: '先看情境', evidence: [contextSource.code] },
      { key: 'misconception', narration: truncate(`常見的想法是：${endSentence(firstSentence(before, 60))}`, MAX_NARRATION), onScreenText: '常見誤解', evidence: [carrier.code] },
      { key: 'turn', narration: firstSentence(after, 90), onScreenText: '關鍵轉折', evidence: [carrier.code] },
      { key: 'concept', narration: firstSentence(conceptSource.rawText), onScreenText: '核心觀念', evidence: [conceptSource.code] },
      { key: 'example', narration: truncate(`舉例來說，${firstSentence(exampleSource.rawText, 70)}`, MAX_NARRATION), onScreenText: '舉個例子', evidence: [exampleSource.code] },
      {
        key: 'recap',
        narration: truncate(`重點整理：${firstSentence(after, 40)}；${firstSentence(conceptSource.rawText, 40)}`, MAX_NARRATION),
        onScreenText: '重點回顧',
        evidence: [...new Set([carrier.code, conceptSource.code])],
      },
      {
        key: 'cta',
        narration: truncate(`想看完整說明，回到《${carrier.videoTitle || '課程影片'}》${formatTimestamp(carrier.startSec)} 的段落，或直接問 AI 助教！`, MAX_NARRATION),
        onScreenText: '回到課程影片',
        evidence: [carrier.code],
      },
    ],
  };
  return normalizePayload(payload);
}

function buildPrompt({ topic, sourceQuestions, evidence, feedback, previousPayload, problems }) {
  const evidenceText = evidence
    .map((e) => `[${e.code}] 《${e.videoTitle || '課程影片'}》${formatTimestamp(e.startSec)}–${formatTimestamp(e.endSec)}\n${e.rawText}`)
    .join('\n\n');
  const parts = [
    `主題：${topic}`,
    sourceQuestions?.length ? `學生常問：${sourceQuestions.slice(0, 5).map((q) => `「${q.question}」`).join('、')}` : '',
    `證據片段：\n${evidenceText}`,
  ];
  if (previousPayload && feedback) parts.push(`上一版腳本：${JSON.stringify(previousPayload)}\n老師的修改意見：${feedback}`);
  if (problems?.length) parts.push(`上一次輸出不合格，請修正：\n- ${problems.join('\n- ')}`);
  return parts.filter(Boolean).join('\n\n');
}

const SYSTEM_PROMPT = [
  '你是教學短影片編劇，要把課程逐字稿證據改寫成 45–60 秒的直式短影片腳本（繁體中文）。',
  '結構固定 8 段，key 依序為：hook, context, misconception, turn, concept, example, recap, cta。',
  '第 3 段寫學生的常見誤解、第 4 段用證據中的轉折（但是/其實…）翻轉它。',
  '每段 narration 不超過 120 字，全部合計不超過 650 字；onScreenText 是 12 字內的畫面字卡。',
  '第 2–7 段每段至少引用一個證據代碼（如 "E1"）在 evidence 陣列；只能引用提供的代碼，內容不可超出證據。',
  '只輸出 JSON：{"title": "...", "visualMetaphor": "...", "beats": [{"key": "hook", "narration": "...", "onScreenText": "...", "evidence": []}, ...]}',
].join('\n');

/**
 * Generates and validates a script payload. LLM output that fails validation is retried with
 * the list of problems, up to SHORT_SCRIPT_MAX_GENERATION_ATTEMPTS.
 */
async function generateScriptPayload({ topic, sourceQuestions, evidence, feedback = null, previousPayload = null }) {
  assertArcApplicable(evidence);
  if (!llm.isModelProvider()) {
    return { payload: generateTemplatePayload({ topic, evidence }), provider: 'template', attempts: 1, usage: { totalTokens: 0 } };
  }
  let problems = [];
  let totalTokens = 0;
  for (let attempt = 1; attempt <= env.shortScript.maxGenerationAttempts; attempt += 1) {
    const result = await llm.generate({
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: buildPrompt({ topic, sourceQuestions, evidence, feedback, previousPayload, problems }) }],
      json: true,
      temperature: 0.6,
    });
    totalTokens += result.usage?.totalTokens || 0;
    const parsed = llm.parseModelJson(result.text);
    problems = validatePayload(parsed, evidence);
    if (!problems.length) {
      return { payload: normalizePayload(parsed), provider: result.provider, attempts: attempt, usage: { totalTokens } };
    }
    logger.warn('short_script_invalid_output', { attempt, problems: problems.slice(0, 5) });
  }
  throw new AppError(502, 'SHORT_SCRIPT_GENERATION_INVALID', `AI 產生的腳本連續 ${env.shortScript.maxGenerationAttempts} 次不符合格式，請稍後再試`, { problems });
}

module.exports = {
  BEATS,
  TRANSITION_CUES,
  findTransitionCue,
  assertArcApplicable,
  validatePayload,
  generateTemplatePayload,
  generateScriptPayload,
};
