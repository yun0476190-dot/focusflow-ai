'use strict';
const DAY = 86400000;
/** 台北日期字串 YYYY-MM-DD */
const dayKey = (d = new Date()) => new Date(d.getTime() + 8 * 3600000).toISOString().slice(0, 10);
const prevDay = (key) => new Date(Date.parse(key) - DAY).toISOString().slice(0, 10);
/** 連續天數：今天還沒打卡時，算到昨天為止（尚未斷簽） */
function computeStreak(days, today = dayKey()) {
  const set = new Set(days);
  let cursor = set.has(today) ? today : prevDay(today);
  let n = 0;
  for (; set.has(cursor); cursor = prevDay(cursor)) n += 1;
  return n;
}
/** 依台北時間決定提醒等級：18 點=1、21 點=2、23 點=3 */
function nagLevel(now = new Date()) {
  const h = new Date(now.getTime() + 8 * 3600000).getUTCHours();
  return h >= 23 ? 3 : h >= 21 ? 2 : h >= 18 ? 1 : 0;
}
function nagMessage(level, streak) {
  const keep = streak ? `連續 ${streak} 天的紀錄` : '今天的第一步';
  return [
    { title: '今天還沒看到你耶', content: '我先幫你留了位子，打個卡再走嘛。' },
    { title: '你是不是忘了我？', content: `${keep}，今晚 12 點就要跟你說再見了。` },
    { title: '沒關係，我不難過…', content: `只是${keep}快撐不住了。最後一小時，來打卡吧。` },
  ][level - 1];
}
module.exports = { dayKey, computeStreak, nagLevel, nagMessage };
