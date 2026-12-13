'use strict';

/**
 * "章節與重點": chapters (start time + title) and a few key points per lecture, shown next to
 * the player. Built once the transcript exists: by the language model when one is configured,
 * otherwise extracted from the transcript itself (chapters every few minutes titled by their
 * first sentence, key points from the sentences that state what the lecture is about). Videos
 * processed before this feature get theirs the first time someone opens them. The teacher can
 * edit both lists or rebuild them.
 */
const Video = require('../models/video.model');
const VideoSegment = require('../models/videoSegment.model');
const { OUTLINE_SOURCES, VIDEO_PROCESSING_STATUSES } = require('../constants/enums');
const { badRequest, conflict } = require('../utils/appError');
const { representativeSegments } = require('../utils/overviewIntent');
const { transcriptForPrompt, parseClock } = require('../utils/transcriptPrompt');
const { truncate } = require('../utils/textEncoding');
const { formatTimestamp } = require('../utils/time');
const logger = require('../utils/logger');
const llm = require('./llmClient.service');
const { loadVideo, assertCanViewVideo, assertCanManageVideo } = require('./video.service');

const MAX_SUMMARY = 6;
const MAX_CHAPTERS = 12;
const MAX_EDITED_SUMMARY = 8;
const MAX_EDITED_CHAPTERS = 20;
const SECONDS_PER_CHAPTER = 240;
const MIN_CHAPTER_GAP = 20;

// One build per video at a time: two students opening the same lecture share it.
const building = new Map();

function present(outline) {
  if (!outline) return null;
  return {
    summary: outline.summary || [],
    chapters: (outline.chapters || []).map((c) => ({ startSec: c.startSec, title: c.title })),
    source: outline.source,
    generatedAt: outline.generatedAt || null,
  };
}

function loadSegments(videoId) {
  return VideoSegment.find({ videoId: String(videoId) }).sort({ startSec: 1 }).select('startSec endSec text').limit(5000).lean();
}

/** The first clause of a sentence, as a short chapter title. */
function chapterTitle(text) {
  const clause = String(text || '')
    .replace(/\s+/g, ' ')
    .split(/[。！？!?；;，,]/)
    .map((part) => part.trim())
    .find((part) => part.length >= 4);
  return truncate(clause || String(text || '').trim() || '段落', 24);
}

function extractiveOutline(segments, title, durationSec) {
  const end = durationSec || segments[segments.length - 1]?.endSec || 0;
  const count = Math.min(8, Math.round(end / SECONDS_PER_CHAPTER));
  const chapters = [];
  if (count >= 2) {
    for (let i = 0; i < count; i += 1) {
      const boundary = (i * end) / count;
      const first = segments.find((s) => (s.startSec || 0) >= boundary - 1);
      if (!first) continue;
      const startSec = i === 0 ? 0 : Math.floor(first.startSec);
      if (chapters.length && startSec - chapters[chapters.length - 1].startSec < MIN_CHAPTER_GAP) continue;
      chapters.push({ startSec, title: chapterTitle(first.text) });
    }
  }
  const summary = representativeSegments(segments, title, 4).map((s) => truncate(String(s.text).replace(/\s+/g, ' ').trim(), 90));
  return { summary, chapters };
}

const SYSTEM_PROMPT = '你是大學課程的助教，負責依照課堂逐字稿整理影片的章節與重點。只能使用逐字稿裡的內容，不要加入逐字稿沒有講的東西。';

function buildPrompt(video, segments) {
  const duration = video.durationSec || segments[segments.length - 1]?.endSec || 0;
  return [
    `影片：《${video.title}》，長度 ${formatTimestamp(duration)}`,
    '逐字稿（[分:秒] 內容）：',
    transcriptForPrompt(segments),
    '',
    '請整理這支影片，只輸出 JSON：{"summary": ["重點", ...], "chapters": [{"start": "MM:SS", "title": "章節名稱"}, ...]}',
    '規則：',
    '1. summary 是 3 到 6 個重點，每點一句完整的話、50 字以內，依影片順序，寫學生看完應該記住的觀念。',
    '2. chapters 是 3 到 8 個章節，依時間順序；第一章從 00:00 開始；start 是逐字稿中講者開始講這個主題的時間；title 15 字以內，寫主題名稱，不要寫「第一章」這類編號。',
    '3. 用繁體中文，專有名詞可保留英文。',
  ].join('\n');
}

function normalizeModelOutline(parsed, durationSec) {
  const summary = (Array.isArray(parsed?.summary) ? parsed.summary : [])
    .map((item) => truncate(String(item ?? '').replace(/\s+/g, ' ').trim(), 120))
    .filter(Boolean)
    .slice(0, MAX_SUMMARY);
  const limit = durationSec ? durationSec + 5 : Infinity;
  const chapters = [];
  const candidates = (Array.isArray(parsed?.chapters) ? parsed.chapters : [])
    .map((c) => ({ startSec: parseClock(c?.start ?? c?.startSec), title: truncate(String(c?.title ?? '').trim(), 40) }))
    .filter((c) => c.startSec !== null && c.title && c.startSec <= limit)
    .sort((a, b) => a.startSec - b.startSec);
  for (const chapter of candidates) {
    if (chapters.length && chapter.startSec - chapters[chapters.length - 1].startSec < MIN_CHAPTER_GAP) continue;
    chapters.push({ startSec: Math.floor(chapter.startSec), title: chapter.title });
    if (chapters.length >= MAX_CHAPTERS) break;
  }
  if (chapters.length) chapters[0].startSec = 0; // the opening belongs to the first chapter
  return summary.length || chapters.length ? { summary, chapters } : null;
}

async function modelOutline(video, segments) {
  const result = await llm.generate({
    system: SYSTEM_PROMPT,
    messages: [{ role: 'user', content: buildPrompt(video, segments) }],
    json: true,
    temperature: 0.3,
    timeoutMs: 90_000,
    attemptTimeoutMs: 45_000,
  });
  return normalizeModelOutline(llm.parseModelJson(result.text), video.durationSec);
}

/** Builds and stores a video's outline; null when the video has no transcript yet. */
async function buildOutline(video, { useModel = true } = {}) {
  const segments = await loadSegments(video._id);
  if (!segments.length) return null;
  let outline = null;
  if (useModel && llm.isModelProvider()) {
    try {
      const built = await modelOutline(video, segments);
      if (built) outline = { ...built, source: OUTLINE_SOURCES.AI };
    } catch (error) {
      logger.warn('outline_model_failed', { videoId: String(video._id), error: error.message });
    }
  }
  if (!outline) outline = { ...extractiveOutline(segments, video.title, video.durationSec), source: OUTLINE_SOURCES.EXTRACTIVE };
  outline.generatedAt = new Date();
  await Video.updateOne({ _id: video._id }, { $set: { outline } });
  return outline;
}

function buildOnce(video, options) {
  const key = String(video._id);
  if (!building.has(key)) {
    building.set(
      key,
      buildOutline(video, options).finally(() => building.delete(key)),
    );
  }
  return building.get(key);
}

/** After processing completes (fire and forget: an AI outline can take a while). */
function scheduleOutline(video) {
  if (video.outline) return;
  setImmediate(() => {
    buildOnce(video).catch((error) => logger.warn('outline_build_failed', { videoId: String(video._id), error: error.message }));
  });
}

async function getOutline(user, videoId) {
  const video = await loadVideo(videoId);
  await assertCanViewVideo(user, video);
  if (video.outline) return present(video.outline);
  if (video.processing?.status !== VIDEO_PROCESSING_STATUSES.COMPLETED) return null;
  return present(await buildOnce(video));
}

async function regenerateOutline(user, videoId) {
  const video = await loadVideo(videoId);
  await assertCanManageVideo(user, video);
  if (video.processing?.status !== VIDEO_PROCESSING_STATUSES.COMPLETED) {
    throw conflict('VIDEO_NOT_READY', '影片處理完成後才能整理章節與重點');
  }
  const outline = await buildOutline(video);
  if (!outline) throw conflict('TRANSCRIPT_EMPTY', '這支影片沒有逐字稿，無法整理章節與重點');
  return present(outline);
}

/** The teacher's own version: replaces both lists. */
async function updateOutline(user, videoId, body = {}) {
  const video = await loadVideo(videoId);
  await assertCanManageVideo(user, video);
  if (!Array.isArray(body.summary) || !Array.isArray(body.chapters)) {
    throw badRequest('VALIDATION_ERROR', 'summary 與 chapters 都必須是陣列');
  }
  const summary = body.summary.map((s) => String(s ?? '').trim()).filter(Boolean);
  if (summary.length > MAX_EDITED_SUMMARY) throw badRequest('VALIDATION_ERROR', `重點最多 ${MAX_EDITED_SUMMARY} 點`);
  if (summary.some((s) => s.length > 300)) throw badRequest('VALIDATION_ERROR', '每個重點不可超過 300 字');
  if (body.chapters.length > MAX_EDITED_CHAPTERS) throw badRequest('VALIDATION_ERROR', `章節最多 ${MAX_EDITED_CHAPTERS} 個`);
  const chapters = body.chapters.map((c, index) => {
    const startSec = parseClock(c?.startSec ?? c?.start);
    const title = String(c?.title ?? '').trim();
    if (startSec === null) throw badRequest('VALIDATION_ERROR', `第 ${index + 1} 個章節的時間格式不正確（例如 05:30）`);
    if (!title) throw badRequest('VALIDATION_ERROR', `第 ${index + 1} 個章節需要標題`);
    if (title.length > 80) throw badRequest('VALIDATION_ERROR', '章節標題不可超過 80 字');
    if (video.durationSec && startSec > video.durationSec + 1) throw badRequest('VALIDATION_ERROR', `第 ${index + 1} 個章節的時間超過影片長度`);
    return { startSec: Math.floor(startSec), title };
  });
  chapters.sort((a, b) => a.startSec - b.startSec);
  const outline = { summary, chapters, source: OUTLINE_SOURCES.TEACHER, generatedAt: new Date() };
  await Video.updateOne({ _id: video._id }, { $set: { outline } });
  return present(outline);
}

module.exports = {
  getOutline,
  regenerateOutline,
  updateOutline,
  scheduleOutline,
  buildOutline,
  extractiveOutline,
  normalizeModelOutline,
  chapterTitle,
};
