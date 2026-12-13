'use strict';
const { FocusSession, CheckIn, FocusSetting } = require('../models/focus.models');
const Notification = require('../models/notification.model');
const User = require('../models/user.model');
const lineClient = require('./lineClient.service');
const { startOfTaipeiDay } = require('../utils/time');
const { badRequest } = require('../utils/appError');
const { dayKey, computeStreak, nagLevel, nagMessage } = require('../utils/streak');
const logger = require('../utils/logger');

async function overview(user) {
  const userId = user._id;
  const [active, today, checks, setting] = await Promise.all([
    FocusSession.findOne({ userId, status: 'active' }).lean(),
    FocusSession.find({ userId, status: 'completed', endedAt: { $gte: startOfTaipeiDay() } }).lean(),
    CheckIn.find({ userId }).sort({ day: -1 }).limit(400).lean(),
    FocusSetting.findOne({ userId }).lean(),
  ]);
  const days = checks.map((c) => c.day);
  return {
    active: active && {
      label: active.label,
      minutes: active.minutes,
      // 給剩餘秒數，避免使用者裝置時間不準
      remainingSec: Math.max(0, Math.ceil((active.startedAt.getTime() + active.minutes * 60000 - Date.now()) / 1000)),
    },
    todayMinutes: today.reduce((sum, s) => sum + s.minutes, 0),
    today: dayKey(),
    checkedIn: days.includes(dayKey()),
    streak: computeStreak(days),
    days: days.slice(0, 31),
    nagEnabled: setting?.nagEnabled ?? true,
  };
}

async function start(user, { minutes, label } = {}) {
  const n = Number(minutes);
  if (!Number.isInteger(n) || n < 1 || n > 120) throw badRequest('VALIDATION_ERROR', '專注時間需為 1–120 分鐘的整數');
  try {
    await FocusSession.create({ userId: user._id, minutes: n, label: String(label || '').trim().slice(0, 60), startedAt: new Date() });
  } catch (error) {
    if (error.code !== 11000) throw error; // 已有進行中的計時：沿用
  }
  return overview(user);
}

async function finish(user, { abandon } = {}) {
  const active = await FocusSession.findOne({ userId: user._id, status: 'active' });
  if (active) {
    if (!abandon && Date.now() < active.startedAt.getTime() + active.minutes * 60000 - 2000) {
      throw badRequest('VALIDATION_ERROR', '時間還沒到，不能算完成');
    }
    active.status = abandon ? 'abandoned' : 'completed';
    active.endedAt = new Date();
    await active.save();
  }
  return overview(user);
}

async function checkIn(user) {
  await CheckIn.updateOne({ userId: user._id, day: dayKey() }, {}, { upsert: true }).catch((error) => {
    if (error.code !== 11000) throw error;
  });
  return overview(user);
}

async function setNag(user, { enabled } = {}) {
  if (typeof enabled !== 'boolean') throw badRequest('VALIDATION_ERROR', 'enabled 必須是布林值');
  await FocusSetting.updateOne({ userId: user._id }, { nagEnabled: enabled }, { upsert: true });
  return overview(user);
}

/** 找出今天還沒打卡的學生發提醒；dedupeKey 保證每天每一級只發一次 */
async function sendNags(now = new Date()) {
  const level = nagLevel(now);
  if (!level) return 0;
  const day = dayKey(now);
  const done = await CheckIn.distinct('userId', { day });
  const muted = await FocusSetting.distinct('userId', { nagEnabled: false });
  const students = await User.find({ role: 'student', isActive: true, _id: { $nin: [...done, ...muted] } }).select('lineUserId').lean();
  let sent = 0;
  for (const s of students) {
    const days = await CheckIn.distinct('day', { userId: s._id });
    const message = nagMessage(level, computeStreak(days, day));
    try {
      await Notification.create({ recipientId: s._id, source: 'study_reminder', urgent: level === 3, dedupeKey: `nag:${day}:${level}`, ...message });
    } catch (error) {
      if (error.code === 11000) continue;
      throw error;
    }
    sent += 1;
    if (s.lineUserId) await lineClient.push(s.lineUserId, lineClient.textMessage(`${message.title}\n${message.content}`));
  }
  return sent;
}

function startNagScheduler() {
  const run = () => sendNags().catch((error) => logger.warn('nag_failed', { error: error.message }));
  setInterval(run, 10 * 60000).unref();
  run();
}

module.exports = { overview, start, finish, checkIn, setNag, sendNags, startNagScheduler };
