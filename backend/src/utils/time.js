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

const DAY_MS = 24 * 60 * 60 * 1000;

/** 'YYYY-MM-DD' of the Taipei calendar day that contains `now`. */
function taipeiDateKey(now = new Date()) {
  return new Date(new Date(now).getTime() + TAIPEI_OFFSET_MS).toISOString().slice(0, 10);
}

/** True for a real calendar date written as 'YYYY-MM-DD'. */
function isDateKey(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Adds whole days to a 'YYYY-MM-DD' key. */
function addDaysToKey(key, days) {
  return new Date(new Date(`${key}T00:00:00Z`).getTime() + days * DAY_MS).toISOString().slice(0, 10);
}

/** Monday ('YYYY-MM-DD', Taipei) of the week that contains `now`; weeks run Monday to Sunday. */
function taipeiWeekStartKey(now = new Date()) {
  const key = taipeiDateKey(now);
  const weekday = new Date(`${key}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return addDaysToKey(key, -((weekday + 6) % 7));
}

/** UTC instant at which the Taipei day `key` begins. */
function startOfTaipeiDateKey(key) {
  return new Date(new Date(`${key}T00:00:00Z`).getTime() - TAIPEI_OFFSET_MS);
}

module.exports = { taipeiDateKey, isDateKey, addDaysToKey, taipeiWeekStartKey, startOfTaipeiDateKey, startOfTaipeiDay, startOfTaipeiMonth, formatTimestamp };
