'use strict';

/**
 * How much of a video a student actually played, kept as merged [start, end] stretches of
 * media time. Dragging the progress bar to the end plays nothing, so it adds nothing.
 *
 * The player reports the stretches it played since its last report. The server credits at
 * most MAX_CREDIT_RATE seconds of new coverage per second of wall-clock time since the
 * previous report, so a forged request cannot mark a video watched faster than playing it
 * at about 3x speed (players offer up to 2x).
 */
const MAX_CREDIT_RATE = 3;
/** A gap this long between reports still only earns this much wall-clock time. */
const MAX_REPORT_WINDOW_SEC = 120;
/** Wall-clock time assumed before the first report of a video (the player reports every 15 s). */
const FIRST_REPORT_WINDOW_SEC = 20;
/** Stretches closer than this are joined (timeupdate fires every 0.25 s or so). */
const MERGE_GAP_SEC = 1;
const MAX_STORED_RANGES = 200;
const MAX_REPORTED_RANGES = 100;

const round1 = (value) => Math.round(value * 10) / 10;

/** Valid [start, end] pairs from a report, clipped to the video, sorted by start. */
function normalizeRanges(input, durationSec = 0) {
  if (!Array.isArray(input)) return [];
  const limit = durationSec > 0 ? durationSec : Number.POSITIVE_INFINITY;
  const out = [];
  for (const item of input.slice(0, MAX_REPORTED_RANGES)) {
    const pair = Array.isArray(item) ? item : [item?.start, item?.end];
    const start = Math.max(0, Number(pair[0]));
    const end = Math.min(limit, Number(pair[1]));
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) out.push({ start: round1(start), end: round1(end) });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Sorted, non-overlapping ranges; neighbours closer than MERGE_GAP_SEC become one. */
function mergeRanges(ranges) {
  const sorted = ranges
    .map((r) => ({ start: Number(r.start), end: Number(r.end) }))
    .filter((r) => Number.isFinite(r.start) && Number.isFinite(r.end) && r.end > r.start)
    .sort((a, b) => a.start - b.start);
  const out = [];
  for (const range of sorted) {
    const last = out[out.length - 1];
    if (last && range.start <= last.end + MERGE_GAP_SEC) last.end = Math.max(last.end, range.end);
    else out.push({ ...range });
  }
  return out.map((r) => ({ start: round1(r.start), end: round1(r.end) }));
}

function coveredSeconds(ranges) {
  return round1(ranges.reduce((sum, r) => sum + (r.end - r.start), 0));
}

/** The parts of `range` not already inside the merged list `merged`. */
function uncoveredParts(range, merged) {
  const parts = [];
  let cursor = range.start;
  for (const r of merged) {
    if (r.end <= cursor) continue;
    if (r.start >= range.end) break;
    if (r.start > cursor) parts.push({ start: cursor, end: Math.min(r.start, range.end) });
    cursor = Math.max(cursor, r.end);
    if (cursor >= range.end) break;
  }
  if (cursor < range.end) parts.push({ start: cursor, end: range.end });
  return parts;
}

/**
 * Adds reported ranges to the stored ones, crediting at most `budgetSec` seconds that were
 * not covered before (earliest first). Returns { ranges, addedSec }.
 */
function addRanges(existing, incoming, budgetSec) {
  let merged = mergeRanges(existing);
  let budget = Math.max(0, budgetSec);
  let addedSec = 0;
  for (const range of incoming) {
    if (budget <= 0) break;
    for (const part of uncoveredParts(range, merged)) {
      if (budget <= 0) break;
      const length = Math.min(part.end - part.start, budget);
      merged = mergeRanges([...merged, { start: part.start, end: part.start + length }]);
      budget -= length;
      addedSec += length;
    }
  }
  // Pathologically fragmented history: keep what we have rather than grow without bound.
  if (merged.length > MAX_STORED_RANGES) return { ranges: mergeRanges(existing), addedSec: 0 };
  return { ranges: merged, addedSec: round1(addedSec) };
}

/** New coverage a report may add, from the time of the previous report of this video. */
function creditBudget(lastReportAt, now = new Date()) {
  const elapsed = lastReportAt ? (now.getTime() - new Date(lastReportAt).getTime()) / 1000 : FIRST_REPORT_WINDOW_SEC;
  return Math.max(0, Math.min(elapsed, MAX_REPORT_WINDOW_SEC)) * MAX_CREDIT_RATE;
}

/** Where to resume: null near the start or the end (start over instead). */
function resumePoint(positionSec, durationSec) {
  const position = Number(positionSec) || 0;
  if (position < 10) return null;
  if (durationSec > 0 && (position >= durationSec - 15 || position >= durationSec * 0.95)) return null;
  return Math.floor(position);
}

function watchedPercent(coveredSec, durationSec) {
  if (!(durationSec > 0)) return null;
  return Math.min(100, Math.floor((coveredSec / durationSec) * 100));
}

module.exports = {
  MAX_CREDIT_RATE,
  MAX_REPORT_WINDOW_SEC,
  FIRST_REPORT_WINDOW_SEC,
  normalizeRanges,
  mergeRanges,
  coveredSeconds,
  uncoveredParts,
  addRanges,
  creditBudget,
  resumePoint,
  watchedPercent,
};
