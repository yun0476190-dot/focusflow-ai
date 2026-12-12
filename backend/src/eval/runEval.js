'use strict';

/**
 * Runs the answer-quality question set (goldenQuestions.js) through the real QA flow and
 * scores it. Used by `npm run eval` (scripts/evalQa.js) and by tests/eval.test.js, which keeps
 * the numbers from getting worse.
 *
 * Needs the demo courses (scripts/seedDemo.js) in the connected database.
 */
const { env } = require('../config/env');
const models = require('../models');
const qa = require('../services/qa.service');
const llm = require('../services/llmClient.service');
const content = require('../scripts/demoContent');
const GOLDEN = require('./goldenQuestions');

const KIND_LABELS = {
  exact: '原文用詞',
  paraphrase: '換句話說',
  english: '英文術語',
  typo: '錯字',
  colloquial: '口語',
  lecture: '指定講次',
  overview: '整理重點',
  uncovered: '課程相關但影片沒講',
  offtopic: '與課程無關',
  logistics: '課務',
  followup: '追問',
};

const squash = (text) => String(text || '').replace(/\s+/g, '');

/** segmentId -> "db3:5" and videoId -> "db3", by matching the seeded text to demoContent. */
async function buildRefIndex() {
  const refByText = new Map();
  for (const course of content.courses) {
    course.videos.forEach((video, vi) => {
      video.segments.forEach((text, si) => refByText.set(squash(text), `${course.key}${vi + 1}:${si}`));
    });
  }
  const segments = await models.VideoSegment.find({}).select('segmentId chunkId videoId text').lean();
  const segmentRef = new Map();
  const videoRef = new Map();
  for (const segment of segments) {
    const ref = refByText.get(squash(segment.text));
    if (!ref) continue;
    segmentRef.set(segment.segmentId || segment.chunkId, ref);
    videoRef.set(String(segment.videoId), ref.split(':')[0]);
  }
  return { segmentRef, videoRef };
}

/** The demo courses by key ("db", "py"), found by title. */
async function findDemoCourses() {
  const byKey = {};
  for (const course of content.courses) {
    const doc = await models.Course.findOne({ title: course.title, deletedAt: null }).lean();
    if (doc) byKey[course.key] = doc;
  }
  return byKey;
}

function sourceOf(result, method) {
  if (result.status !== 'answered') return 'none';
  if (result.answerSource) return result.answerSource;
  return String(method || '').startsWith('overview') ? 'overview' : 'transcript';
}

function judge(item, outcome, modelAvailable) {
  const { answered, source, cited, top, citedVideos } = outcome;
  const accepted = new Set(item.segments || []);
  const related = new Set([...(item.segments || []), ...(item.related || [])]);
  const verdict = { pass: false, decision: false, citationHit: null, recall5: null, precision: null, reason: '' };
  switch (item.expect) {
    case 'transcript': {
      verdict.decision = answered && source === 'transcript';
      verdict.citationHit = cited.some((ref) => accepted.has(ref));
      verdict.recall5 = top.some((ref) => accepted.has(ref));
      verdict.precision = cited.length ? cited.filter((ref) => related.has(ref)).length / cited.length : null;
      verdict.pass = verdict.decision && verdict.citationHit;
      if (!verdict.decision) verdict.reason = answered ? `以「${source}」方式回答` : '沒有回答';
      else if (!verdict.citationHit) verdict.reason = `引用 ${cited.join(', ') || '（無）'}，應引用 ${[...accepted].join(' 或 ')}`;
      break;
    }
    case 'overview': {
      const expected = new Set(item.videos);
      verdict.decision = answered && source === 'overview';
      const coversAll = item.videos.every((v) => citedVideos.includes(v));
      const onlyExpected = citedVideos.every((v) => expected.has(v));
      verdict.pass = verdict.decision && coversAll && onlyExpected;
      if (!verdict.decision) verdict.reason = answered ? `以「${source}」方式回答` : '沒有回答';
      else if (!verdict.pass) verdict.reason = `引用的影片 ${citedVideos.join(', ')}，應為 ${item.videos.join(', ')}`;
      break;
    }
    case 'general': {
      // Without a model nothing outside the lectures can be said: declining is right.
      verdict.decision = modelAvailable ? answered && source === 'general' : !answered;
      verdict.pass = verdict.decision;
      if (!verdict.pass) verdict.reason = answered ? `以「${source}」方式回答，引用 ${cited.join(', ') || '（無）'}` : '沒有回答';
      break;
    }
    default: {
      verdict.decision = !answered;
      verdict.pass = verdict.decision;
      if (!verdict.pass) verdict.reason = `不該回答，卻以「${source}」方式回答，引用 ${cited.join(', ') || '（無）'}`;
    }
  }
  return verdict;
}

const ratio = (hits, total) => (total ? hits / total : null);
const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);

function summarize(results) {
  const transcript = results.filter((r) => r.item.expect === 'transcript');
  const byKind = {};
  for (const r of results) {
    const entry = (byKind[r.item.kind] ||= { pass: 0, total: 0 });
    entry.total += 1;
    if (r.verdict.pass) entry.pass += 1;
  }
  return {
    total: results.length,
    passed: results.filter((r) => r.verdict.pass).length,
    passRate: ratio(results.filter((r) => r.verdict.pass).length, results.length),
    decisionAccuracy: ratio(results.filter((r) => r.verdict.decision).length, results.length),
    citationHitRate: ratio(transcript.filter((r) => r.verdict.citationHit).length, transcript.length),
    citationPrecision: mean(transcript.map((r) => r.verdict.precision).filter((v) => v !== null)),
    recallAt5: ratio(transcript.filter((r) => r.verdict.recall5).length, transcript.length),
    byKind,
  };
}

/**
 * Asks every question as `user` (a teacher or admin: no daily limit, runtime details) with the
 * FAQ cache off, so each answer is produced fresh. onResult(result) is called as it goes.
 */
async function runEval({ user, items = GOLDEN, delayMs = 0, onResult = null } = {}) {
  const courses = await findDemoCourses();
  const { segmentRef, videoRef } = await buildRefIndex();
  const modelAvailable = llm.isModelProvider();
  const savedCache = env.qa.faqCacheEnabled;
  env.qa.faqCacheEnabled = false;
  const results = [];
  try {
    for (const item of items) {
      const course = courses[item.course];
      if (!course) throw new Error(`demo course "${item.course}" not found: seed the demo data first`);
      const started = Date.now();
      let outcome;
      try {
        const history = [];
        for (const earlier of item.history || []) {
          const previous = await qa.askQuestion({ user, courseId: String(course._id), question: earlier, history: [...history] });
          history.push({ role: 'user', content: earlier }, { role: 'assistant', content: previous.answer });
        }
        const result = await qa.askQuestion({ user, courseId: String(course._id), question: item.q, history });
        const doc = await models.Question.findById(result.questionId).select('matches runtime').lean();
        const cited = (result.citations || []).map((c) => segmentRef.get(c.segmentId)).filter(Boolean);
        outcome = {
          answered: result.status === 'answered',
          source: sourceOf(result, doc?.runtime?.retrievalMethod),
          answer: result.answer,
          cited,
          citedVideos: [...new Set((result.citations || []).map((c) => videoRef.get(String(c.videoId))).filter(Boolean))],
          top: (doc?.matches || []).map((m) => segmentRef.get(m.segmentId)).filter(Boolean),
          method: doc?.runtime?.retrievalMethod || null,
        };
      } catch (error) {
        outcome = { answered: false, source: 'error', answer: `${error.code || 'ERROR'}: ${error.message}`, cited: [], citedVideos: [], top: [], method: null };
      }
      const verdict = judge(item, outcome, modelAvailable);
      if (outcome.source === 'error') verdict.reason = outcome.answer;
      const result = { item, outcome, verdict, ms: Date.now() - started };
      results.push(result);
      if (onResult) onResult(result);
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    }
  } finally {
    env.qa.faqCacheEnabled = savedCache;
  }
  const { provider, model } = llm.activeModel();
  return {
    mode: { answer: `${provider}/${model}`, embedding: `${env.embedding.provider}/${env.embedding.model}`, modelAvailable },
    metrics: summarize(results),
    results,
  };
}

const pct = (value) => (value === null ? '—' : `${Math.round(value * 100)}%`);

/** Plain-text report (Traditional Chinese) for the terminal. */
function formatReport({ mode, metrics, results }) {
  const lines = [];
  lines.push(`標準問答題庫：${metrics.total} 題　回答：${mode.answer}　嵌入：${mode.embedding}`);
  if (!mode.modelAvailable) lines.push('（沒有設定 AI 模型：「課程相關但影片沒講」的題目以拒答為正確）');
  lines.push('');
  lines.push(`整體通過率　　　　${metrics.passed}/${metrics.total}　${pct(metrics.passRate)}`);
  lines.push(`回答判斷正確率　　${pct(metrics.decisionAccuracy)}　（該答的有答、該拒答的有拒答）`);
  lines.push(`出處命中率　　　　${pct(metrics.citationHitRate)}　（應引用的片段有被引用）`);
  lines.push(`出處精確率　　　　${pct(metrics.citationPrecision)}　（引用的片段中，與問題相關的比例）`);
  lines.push(`檢索召回率 @5　　 ${pct(metrics.recallAt5)}　（應引用的片段排在檢索前 5 名）`);
  lines.push('');
  lines.push('各類型通過數：');
  for (const [kind, { pass, total }] of Object.entries(metrics.byKind)) {
    lines.push(`  ${(KIND_LABELS[kind] || kind).padEnd(10, '　')} ${pass}/${total}`);
  }
  const failed = results.filter((r) => !r.verdict.pass);
  if (failed.length) {
    lines.push('');
    lines.push('未通過：');
    for (const r of failed) lines.push(`  ✗ [${KIND_LABELS[r.item.kind] || r.item.kind}] ${r.item.q} — ${r.verdict.reason}`);
  }
  return lines.join('\n');
}

module.exports = { runEval, formatReport, summarize, GOLDEN, KIND_LABELS };
