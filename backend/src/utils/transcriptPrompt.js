'use strict';

const { formatTimestamp } = require('./time');

/**
 * One lecture's transcript as "[mm:ss] text" lines for a model prompt. Longer than `budget`
 * characters, it keeps evenly spaced segments so the whole lecture stays covered.
 */
function transcriptForPrompt(segments, budget = 14000) {
  const lines = segments.map((s) => `[${formatTimestamp(s.startSec || 0)}] ${String(s.text || '').replace(/\s+/g, ' ').trim()}`);
  const total = lines.reduce((sum, line) => sum + line.length + 1, 0);
  if (total <= budget) return lines.join('\n');
  const keep = Math.max(1, Math.floor((lines.length * budget) / total));
  const picked = [];
  for (let i = 0; i < keep; i += 1) picked.push(lines[Math.floor((i * lines.length) / keep)]);
  return picked.join('\n');
}

/** "mm:ss", "h:mm:ss" or a number of seconds -> seconds (null when unreadable). */
function parseClock(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null;
  const text = String(value ?? '').trim();
  if (!text) return null;
  if (/^\d+(\.\d+)?$/.test(text)) return Number(text);
  const parts = text.split(':');
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => !/^\d+(\.\d+)?$/.test(p))) return null;
  return parts.map(Number).reduce((sum, part) => sum * 60 + part, 0);
}

module.exports = { transcriptForPrompt, parseClock };
