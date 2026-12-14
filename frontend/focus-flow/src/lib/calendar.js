/**
 * Calendar helpers on 'YYYY-MM-DD' strings. Dates are plain calendar days (no time zone):
 * the server says which day "today" is (Taipei), so the browser's own zone never matters.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

const parse = (key) => new Date(`${key}T00:00:00Z`);

export function addDays(key, days) {
  return new Date(parse(key).getTime() + days * DAY_MS).toISOString().slice(0, 10);
}

/** '2026-12' → '2027-01' for +1, '2026-11' for -1. */
export function addMonths(monthKey, delta) {
  const [year, month] = monthKey.split('-').map(Number);
  const index = year * 12 + (month - 1) + delta;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
}

/** Monday-first grid of whole weeks that covers the month: [{ date, inMonth }] × 7 per row. */
export function monthGrid(monthKey) {
  const first = `${monthKey}-01`;
  const weekday = parse(first).getUTCDay(); // 0 = Sunday
  const start = addDays(first, -((weekday + 6) % 7));
  const nextMonth = `${addMonths(monthKey, 1)}-01`;
  const lastDay = addDays(nextMonth, -1);
  const lastWeekday = parse(lastDay).getUTCDay();
  const end = addDays(lastDay, (7 - ((lastWeekday + 6) % 7) - 1) % 7);
  const days = [];
  for (let key = start; key <= end; key = addDays(key, 1)) days.push({ date: key, inMonth: key.startsWith(monthKey) });
  const weeks = [];
  for (let i = 0; i < days.length; i += 7) weeks.push(days.slice(i, i + 7));
  return weeks;
}

export function monthLabel(monthKey) {
  const [year, month] = monthKey.split('-');
  return `${year} 年 ${Number(month)} 月`;
}

/** '2026-12-14' → '12 月 14 日（一）'. */
export function dayLabel(key) {
  const date = parse(key);
  return `${date.getUTCMonth() + 1} 月 ${date.getUTCDate()} 日（${WEEKDAYS[(date.getUTCDay() + 6) % 7]}）`;
}

/** '2026-12-14' → '2026-12-20', the Sunday that ends the Monday-start week. */
export function weekLabel(startKey) {
  const end = addDays(startKey, 6);
  const fmt = (k) => `${Number(k.slice(5, 7))}/${Number(k.slice(8, 10))}`;
  return `${fmt(startKey)} – ${fmt(end)}`;
}

/** Today's date in Taipei as 'YYYY-MM-DD' (the platform's day boundary, whatever the browser's zone). */
export function taipeiToday(now = new Date()) {
  return new Date(now.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}
