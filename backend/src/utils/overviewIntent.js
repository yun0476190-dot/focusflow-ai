'use strict';

/**
 * "What is this course / lecture about?" questions. Similarity search cannot answer them: no
 * single transcript segment is "about the course", so they get an outline built from every
 * video (or every part of one video) instead.
 *
 * A question counts only when nothing is left after removing the overview wording, the scope
 * words ("這門課", "這支影片") and a lecture reference ("第 3 講", a video title), so
 * "外來鍵的重點是什麼？" stays an ordinary question.
 */

const { contentFeatures } = require('./mockEmbedding');

const INTENT = /(重點|重要|摘要|總結|大綱|概要|概述|整理|主題|主旨|內容|介紹|在(?:講|說|教|談)|講(?:了|些)|教(?:了|些)|學(?:到|了|些))/;
const INTENT_ALL = new RegExp(INTENT.source, 'g');

const SCOPE_WORDS = [
  '這門課程', '這個課程', '這堂課', '這門課', '本課程', '整門課', '整個課程', '整堂課', '這學期', '這系列',
  '這些影片', '所有影片', '全部影片', '每一講', '每講', '各講', '這支影片', '這部影片', '這段影片', '這個影片',
  '這部片', '這一講', '這講', '本講', '這一堂', '這單元', '本單元', '課程', '影片', '課', '講', '堂',
];

const FILLER_WORDS = [
  '請問', '請你', '幫我', '幫忙', '可以', '能不能', '能否', '告訴我', '跟我說', '簡單', '簡要', '大概', '一下',
  '主要', '有哪些', '有什麼', '有甚麼', '是什麼', '是甚麼', '是啥', '什麼', '甚麼', '哪些', '知道', '老師', '裡面',
  '當中', '部分', '地方', '東西', '我們', '到底', '究竟', '總共', '一共', '分別', '依序', '多少',
  '幫', '請', '想', '要', '的', '了', '嗎', '呢', '吧', '啊', '呀', '喔', '哦', '是', '在', '這', '那', '個',
  '些', '有', '我', '你', '們', '中', '裡', '上', '和', '與', '跟', '及', '啥', '都', '會', '能', '可', '幾',
];

const byLengthDesc = (a, b) => b.length - a.length;
const STRIP_WORDS = [...SCOPE_WORDS, ...FILLER_WORDS].sort(byLengthDesc);

// Lecture references: "第3講", "第三堂", "第 12 週". Matched on compacted text (no spaces).
const LECTURE_REF = /第([0-9]+|[零〇一二兩三四五六七八九十]+)(講|堂|課|集|章|單元|週|周)/g;
const LEADING_LECTURE_REF = /^第(?:[0-9]+|[零〇一二兩三四五六七八九十]+)(?:講|堂|課|集|章|單元|週|周)/;
const DIGITS = { 零: 0, 〇: 0, 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

// Sentences that tend to state what a lecture is about.
const SUMMARY_CUE = /(今天|這一講|這講|這堂課|本講|我們要|我們來|主題|重點|總結|最後|提醒|記得|要注意)/;

function compact(text) {
  return String(text || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, '');
}

function parseNumber(token) {
  if (/^[0-9]+$/.test(token)) return Number(token);
  let total = 0;
  let current = 0;
  for (const ch of token) {
    if (ch === '十') {
      total += (current || 1) * 10;
      current = 0;
    } else if (ch in DIGITS) current = DIGITS[ch];
    else return null;
  }
  return total + current;
}

function lectureNumber(title) {
  const match = compact(title).match(LEADING_LECTURE_REF);
  if (!match) return null;
  const [, number] = match[0].match(/^第(.+?)(?:講|堂|課|集|章|單元|週|周)$/) || [];
  return number ? parseNumber(number) : null;
}

/** Course order: week, lesson, the "第 N 講" in the title, then upload time. */
function orderVideos(videos) {
  const key = (v) => [v.week ?? Infinity, v.lesson ?? Infinity, lectureNumber(v.title) ?? Infinity];
  return [...videos].sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    for (let i = 0; i < ka.length; i += 1) if (ka[i] !== kb[i]) return ka[i] < kb[i] ? -1 : 1;
    return new Date(a.createdAt || 0) - new Date(b.createdAt || 0) || String(a._id).localeCompare(String(b._id));
  });
}

function titleCore(title) {
  return compact(title).replace(LEADING_LECTURE_REF, '');
}

/** Videos the text names, with the matched pieces (to strip before the leftover check). */
function findReferencedVideos(text, ordered) {
  const found = new Map();
  const matched = [];
  for (const match of text.matchAll(LECTURE_REF)) {
    const n = parseNumber(match[1]);
    if (!n) continue;
    const byWeek = /週|周/.test(match[2]);
    let hits = byWeek ? ordered.filter((v) => v.week === n) : [];
    if (!hits.length) hits = ordered.filter((v) => lectureNumber(v.title) === n);
    if (!hits.length && !byWeek) hits = ordered.filter((v) => v.week === n);
    if (!hits.length && n <= ordered.length) hits = [ordered[n - 1]];
    if (!hits.length) continue;
    matched.push(match[0]);
    for (const v of hits) found.set(String(v._id), v);
  }
  for (const v of ordered) {
    const full = compact(v.title);
    const core = titleCore(v.title);
    if (full && text.includes(full)) matched.push(full);
    else if ([...core].length >= 2 && text.includes(core)) matched.push(core);
    else continue;
    found.set(String(v._id), v);
  }
  return { videos: ordered.filter((v) => found.has(String(v._id))), matched };
}

function stripAll(text, pieces) {
  let rest = text;
  for (const piece of pieces) if (piece) rest = rest.split(piece).join('');
  return rest;
}

/**
 * Returns { scope: 'course' | 'video', videos } (videos in course order) when the question asks
 * for an overview, otherwise null. `focus` (the student's latest message) wins over references
 * that only appear in a rewritten follow-up ("第 3 講的重點？" then "那第 2 講呢？").
 */
function detectOverview(question, videos, { focus = null, courseTitle = '' } = {}) {
  const text = compact(question);
  if (!text || !INTENT.test(text) || !videos.length) return null;
  const ordered = orderVideos(videos);
  const refs = findReferencedVideos(text, ordered);
  let rest = stripAll(text, [...refs.matched, compact(courseTitle)].sort(byLengthDesc));
  rest = rest.replace(INTENT_ALL, '');
  rest = stripAll(rest, STRIP_WORDS);
  if (rest.length) return null;
  if (!refs.videos.length) return { scope: 'course', videos: ordered };
  const focused = focus ? findReferencedVideos(compact(focus), ordered).videos : [];
  return { scope: 'video', videos: focused.length ? focused : refs.videos };
}

/**
 * Picks the segments that best say what a video is about: overlap with the title plus a
 * bonus for summary wording, earliest first on ties. Returned in playback order.
 */
function representativeSegments(segments, title, count) {
  const titleFeatures = contentFeatures(titleCore(title));
  const scored = segments.map((segment, index) => {
    const features = contentFeatures(segment.text);
    let overlap = 0;
    for (const feature of titleFeatures) if (features.has(feature)) overlap += 1;
    return { segment, index, score: overlap + (SUMMARY_CUE.test(segment.text || '') ? 0.5 : 0) };
  });
  return scored
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, count)
    .sort((a, b) => a.index - b.index)
    .map((entry) => entry.segment);
}

/** Up to `count` segments spread evenly over the video, first and last included. */
function spreadSegments(segments, count) {
  if (segments.length <= count) return segments;
  if (count <= 1) return segments.slice(0, 1);
  const picked = new Set();
  for (let i = 0; i < count; i += 1) picked.add(Math.round((i * (segments.length - 1)) / (count - 1)));
  return [...picked].sort((a, b) => a - b).map((i) => segments[i]);
}

/**
 * Lectures a (non-overview) question points at, e.g. 「第 2 講提到的主鍵」: { videos, matched }
 * where matched are the referring pieces (compact form) to leave out of the search terms.
 */
function referencedVideos(question, videos) {
  if (!videos?.length) return { videos: [], matched: [] };
  return findReferencedVideos(compact(question), orderVideos(videos));
}

module.exports = { detectOverview, referencedVideos, orderVideos, representativeSegments, spreadSegments, lectureNumber, compact };
