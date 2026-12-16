'use strict';
const { FocusSession, CheckIn, FocusSetting } = require('../models/focus.models');
const Notification = require('../models/notification.model');
const User = require('../models/user.model');
const { ROLES, NOTIFICATION_SOURCES, CHECK_IN_REASONS } = require('../constants/enums');
const { startOfTaipeiDay } = require('../utils/time');
const { badRequest } = require('../utils/appError');
const { dayKey, computeStreak, nagLevel, nagMessage } = require('../utils/streak');
const logger = require('../utils/logger');

/**
 * 打卡＝當天有學習：完成一次專注、看完一部影片（80%）、問 AI 一題，第一次發生時自動建立。
 * 不會丟錯：打卡失敗不能讓看影片或問問題跟著失敗。
 */
async function recordLearning(userId, reason, now = new Date()) {
  try {
    await CheckIn.updateOne({ userId, day: dayKey(now) }, { $setOnInsert: { reason } }, { upsert: true });
  } catch (error) {
    if (error.code !== 11000) logger.warn('check_in_failed', { error: error.message });
  }
}

/** 連續打卡天數。學習好友也用這個，兩個頁面的數字才會一致。 */
async function streakOf(userId) {
  const checks = await CheckIn.find({ userId }).sort({ day: -1 }).limit(400).select('day').lean();
  return computeStreak(checks.map((c) => c.day));
}

async function overview(user) {
  const userId = user._id;
  const today = dayKey();
  const [active, done, checks, setting] = await Promise.all([
    FocusSession.findOne({ userId, status: 'active' }).lean(),
    FocusSession.find({ userId, status: 'completed', endedAt: { $gte: startOfTaipeiDay() } }).lean(),
    CheckIn.find({ userId }).sort({ day: -1 }).limit(400).lean(),
    FocusSetting.findOne({ userId }).lean(),
  ]);
  const days = checks.map((c) => c.day);
  const todayCheck = checks.find((c) => c.day === today);
  return {
    active: active && {
      label: active.label,
      minutes: active.minutes,
      // 給剩餘秒數，避免使用者裝置時間不準
      remainingSec: Math.max(0, Math.ceil((active.startedAt.getTime() + active.minutes * 60000 - Date.now()) / 1000)),
    },
    todayMinutes: done.reduce((sum, s) => sum + s.minutes, 0),
    today,
    checkedIn: Boolean(todayCheck),
    checkInReason: todayCheck?.reason || null,
    streak: computeStreak(days, today),
    days: days.slice(0, 31),
    nagEnabled: setting?.nagEnabled ?? false,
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
    if (!abandon) await recordLearning(user._id, CHECK_IN_REASONS.FOCUS);
  }
  return overview(user);
}

async function setNag(user, { enabled } = {}) {
  if (typeof enabled !== 'boolean') throw badRequest('VALIDATION_ERROR', 'enabled 必須是布林值');
  await FocusSetting.updateOne({ userId: user._id }, { nagEnabled: enabled }, { upsert: true });
  return overview(user);
}

/**
 * 對「自己打開提醒」且今天還沒學習的學生發網站通知（不推 LINE）。
 * dedupeKey 保證每天每一級只發一次；已發過的人直接跳過。
 */
async function sendNags(now = new Date()) {
  const level = nagLevel(now);
  if (!level) return 0;
  const day = dayKey(now);
  const dedupeKey = `nag:${day}:${level}`;
  const optedIn = await FocusSetting.distinct('userId', { nagEnabled: true });
  if (!optedIn.length) return 0;
  const [done, notified] = await Promise.all([
    CheckIn.distinct('userId', { day, userId: { $in: optedIn } }),
    Notification.distinct('recipientId', { dedupeKey, recipientId: { $in: optedIn } }),
  ]);
  const skip = new Set([...done, ...notified].map(String));
  const students = await User.find({
    _id: { $in: optedIn.filter((id) => !skip.has(String(id))) },
    role: ROLES.STUDENT,
    isActive: true,
  }).select('_id').lean();
  let sent = 0;
  for (const s of students) {
    const days = await CheckIn.distinct('day', { userId: s._id });
    try {
      await Notification.create({
        recipientId: s._id,
        source: NOTIFICATION_SOURCES.STUDY_REMINDER,
        urgent: level === 3,
        dedupeKey,
        ...nagMessage(level, computeStreak(days, day)),
      });
      sent += 1;
    } catch (error) {
      if (error.code !== 11000) throw error;
    }
  }
  return sent;
}

function startNagScheduler() {
  const run = () => sendNags().catch((error) => logger.warn('nag_failed', { error: error.message }));
  setInterval(run, 10 * 60000).unref();
  run();
}

/** The video page's focus mode: off unless the student turned it on last time. */
async function getFocusMode(user) {
  const setting = await FocusSetting.findOne({ userId: user._id }).lean();
  return { enabled: Boolean(setting?.focusModeEnabled) };
}

async function setFocusMode(user, { enabled } = {}) {
  if (typeof enabled !== 'boolean') throw badRequest('VALIDATION_ERROR', 'enabled 必須是布林值');
  await FocusSetting.updateOne({ userId: user._id }, { focusModeEnabled: enabled }, { upsert: true });
  return { enabled };
}

module.exports = { getFocusMode, setFocusMode, recordLearning, streakOf, overview, start, finish, setNag, sendNags, startNagScheduler };
