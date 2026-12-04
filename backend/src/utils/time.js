'use strict';

const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;

/** Start of the current day in Asia/Taipei (UTC+8, no DST) as a UTC Date. */
function startOfTaipeiDay(now = new Date()) {
  const shifted = new Date(now.getTime() + TAIPEI_OFFSET_MS);
  const dayStartShifted = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate());
  return new Date(dayStartShifted - TAIPEI_OFFSET_MS);
}

function startOfTaipeiMonth(now = new Date()) {
  const shifted = new Date(now.getTime() + TAIPEI_OFFSET_MS);
  return new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), 1) - TAIPEI_OFFSET_MS);
}

function formatTimestamp(totalSeconds) {
  const seconds = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

module.exports = { startOfTaipeiDay, startOfTaipeiMonth, formatTimestamp };
