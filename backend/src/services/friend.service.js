'use strict';

const crypto = require('crypto');
const User = require('../models/user.model');
const Friendship = require('../models/friendship.model');
const Notification = require('../models/notification.model');
const UsageLog = require('../models/usageLog.model');
const StudyGoal = require('../models/studyGoal.model');
const { ROLES, FRIENDSHIP_STATUSES, NOTIFICATION_SOURCES, USAGE_EVENTS } = require('../constants/enums');
const { badRequest, notFound, conflict, tooMany, unprocessable } = require('../utils/appError');
const { assertObjectId, sameId } = require('../utils/objectId');
const { taipeiDateKey, taipeiWeekStartKey, addDaysToKey, startOfTaipeiDateKey } = require('../utils/time');
const { dayProgress } = require('./studyGoal.service');
const { latestScore } = require('./quiz.service');

// No 0/O, 1/I/L, 2/Z, 5/S ... : codes are read aloud and typed by hand.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRTUVWXY346789';
const CODE_LENGTH = 6;
const CODE_PREFIX = 'FF-';
const MAX_FRIENDS = 50;
const STREAK_LOOKBACK_DAYS = 60;
const LOOKUP_LIMIT = 10;
const LOOKUP_WINDOW_MS = 10 * 60 * 1000;

const lookups = new Map();

function resetFriendThrottle() {
  lookups.clear();
}

/** Guessing codes is the only way to find strangers, so lookups are rate limited per user. */
function assertLookupAllowed(userId, now = Date.now()) {
  const key = String(userId);
  const recent = (lookups.get(key) || []).filter((t) => now - t < LOOKUP_WINDOW_MS);
  if (recent.length >= LOOKUP_LIMIT) {
    throw tooMany('FRIEND_LOOKUP_THROTTLED', '輸入太多次了，請 10 分鐘後再試');
  }
  recent.push(now);
  lookups.set(key, recent);
}

function randomCode() {
  let body = '';
  for (let i = 0; i < CODE_LENGTH; i += 1) body += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return `${CODE_PREFIX}${body}`;
}

/** Accepts "ff-7k3m9q", "7K3M9Q" or with spaces; returns the canonical "FF-XXXXXX" or null. */
function normalizeCode(input) {
  const raw = String(input || '').toUpperCase().replace(/[\s-]/g, '');
  const body = raw.startsWith('FF') ? raw.slice(2) : raw;
  if (body.length !== CODE_LENGTH || [...body].some((c) => !CODE_ALPHABET.includes(c))) return null;
  return `${CODE_PREFIX}${body}`;
}

/** Existing accounts get their code the first time they open the friends page. */
async function ensureFriendCode(userId) {
  const user = await User.findById(userId).select('friendCode role');
  if (!user) throw notFound('NOT_FOUND', '找不到使用者');
  if (user.friendCode) return user.friendCode;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const code = randomCode();
    try {
      const result = await User.updateOne({ _id: userId, friendCode: { $exists: false } }, { $set: { friendCode: code } });
      if (result.modifiedCount) return code;
      return (await User.findById(userId).select('friendCode').lean()).friendCode;
    } catch (error) {
      if (error?.code !== 11000) throw error; // code taken by someone else: draw again
    }
  }
  throw new Error('could not allocate a friend code');
}

async function activeDayKeys(userId, sinceKey) {
  const since = startOfTaipeiDateKey(sinceKey);
  const [logs, goals] = await Promise.all([
    UsageLog.aggregate([
      { $match: { userId, event: { $in: [USAGE_EVENTS.WATCH, USAGE_EVENTS.ASK] }, timestamp: { $gte: since } } },
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$timestamp', timezone: '+08:00' } } } },
    ]),
    StudyGoal.aggregate([
      { $match: { userId, isDone: true, doneAt: { $gte: since } } },
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$doneAt', timezone: '+08:00' } } } },
    ]),
  ]);
  return new Set([...logs, ...goals].map((row) => row._id));
}

/** Consecutive active days up to today; a day without activity yet does not break today's streak. */
function countStreak(days, today) {
  let cursor = days.has(today) ? today : addDaysToKey(today, -1);
  let streak = 0;
  while (days.has(cursor)) {
    streak += 1;
    cursor = addDaysToKey(cursor, -1);
  }
  return streak;
}

/** Numbers only: no goal titles, notes, questions or video names ever leave the owner's account. */
async function progressOf(userId, now = new Date()) {
  const today = taipeiDateKey(now);
  const weekStart = taipeiWeekStartKey(now);
  const [watch, todayGoals, days, quiz] = await Promise.all([
    UsageLog.aggregate([
      { $match: { userId, event: USAGE_EVENTS.WATCH, timestamp: { $gte: startOfTaipeiDateKey(weekStart) } } },
      { $group: { _id: null, sec: { $sum: '$durationSec' } } },
    ]),
    dayProgress(userId, today),
    activeDayKeys(userId, addDaysToKey(today, -STREAK_LOOKBACK_DAYS)),
    latestScore(userId),
  ]);
  return {
    weekWatchMinutes: Math.round((watch[0]?.sec || 0) / 60),
    todayGoals,
    streakDays: countStreak(days, today),
    latestQuiz: quiz,
  };
}

function pairOf(friendship, meId) {
  return sameId(friendship.requesterId, meId) ? friendship.receiverId : friendship.requesterId;
}

async function getMyCode(user) {
  return { friendCode: await ensureFriendCode(user._id) };
}

async function listFriends(user) {
  const rows = await Friendship.find({ $or: [{ requesterId: user._id }, { receiverId: user._id }] }).sort({ updatedAt: -1 }).lean();
  const otherIds = rows.map((row) => pairOf(row, user._id));
  const others = await User.find({ _id: { $in: otherIds }, isActive: { $ne: false } }).select('name').lean();
  const nameOf = new Map(others.map((u) => [String(u._id), u.name]));
  const visible = rows.filter((row) => nameOf.has(String(pairOf(row, user._id))));

  const accepted = visible.filter((row) => row.status === FRIENDSHIP_STATUSES.ACCEPTED);
  const friends = await Promise.all(
    accepted.map(async (row) => {
      const friendId = pairOf(row, user._id);
      return {
        friendshipId: String(row._id),
        user: { id: String(friendId), name: nameOf.get(String(friendId)) },
        since: row.acceptedAt || row.updatedAt,
        progress: await progressOf(friendId),
      };
    }),
  );
  const pending = visible.filter((row) => row.status === FRIENDSHIP_STATUSES.PENDING);
  const present = (row) => ({ id: String(row._id), user: { id: String(pairOf(row, user._id)), name: nameOf.get(String(pairOf(row, user._id))) }, createdAt: row.createdAt });
  return {
    friends,
    incoming: pending.filter((row) => sameId(row.receiverId, user._id)).map(present),
    outgoing: pending.filter((row) => sameId(row.requesterId, user._id)).map(present),
    me: await progressOf(user._id),
  };
}

async function acceptRow(friendship, me) {
  friendship.status = FRIENDSHIP_STATUSES.ACCEPTED;
  friendship.acceptedAt = new Date();
  await friendship.save();
  await Notification.create({
    recipientId: friendship.requesterId,
    source: NOTIFICATION_SOURCES.FRIEND_ACCEPTED,
    title: '好友邀請已被接受',
    content: `${me.name} 接受了你的好友邀請，現在可以看到彼此的學習進度了`,
  });
}

async function assertRoomForFriend(userId) {
  const count = await Friendship.countDocuments({ status: FRIENDSHIP_STATUSES.ACCEPTED, $or: [{ requesterId: userId }, { receiverId: userId }] });
  if (count >= MAX_FRIENDS) throw unprocessable('FRIEND_LIMIT_REACHED', `好友最多 ${MAX_FRIENDS} 位`);
}

async function sendRequest(user, body = {}) {
  assertLookupAllowed(user._id);
  const code = normalizeCode(body.code);
  if (!code) throw badRequest('VALIDATION_ERROR', '好友代碼格式不正確，應為 FF- 加上 6 個字元', { field: 'code' });
  await ensureFriendCode(user._id);
  const target = await User.findOne({ friendCode: code, role: ROLES.STUDENT, isActive: { $ne: false } }).select('name').lean();
  if (!target) throw notFound('FRIEND_CODE_NOT_FOUND', '找不到這組好友代碼');
  if (sameId(target._id, user._id)) throw badRequest('FRIEND_SELF', '不能加自己為好友');

  const pairKey = Friendship.pairKeyFor(user._id, target._id);
  const existing = await Friendship.findOne({ pairKey });
  if (existing) {
    if (existing.status === FRIENDSHIP_STATUSES.ACCEPTED) throw conflict('ALREADY_FRIENDS', '你們已經是好友了');
    if (sameId(existing.requesterId, user._id)) throw conflict('REQUEST_ALREADY_SENT', '已經送出邀請，等對方確認就好');
    // They already asked us: adding them back means yes.
    await assertRoomForFriend(user._id);
    await acceptRow(existing, user);
    return { status: FRIENDSHIP_STATUSES.ACCEPTED, user: { id: String(target._id), name: target.name } };
  }
  await Promise.all([assertRoomForFriend(user._id), assertRoomForFriend(target._id)]);
  try {
    await Friendship.create({ requesterId: user._id, receiverId: target._id, pairKey });
  } catch (error) {
    if (error?.code === 11000) throw conflict('REQUEST_ALREADY_SENT', '已經送出邀請，等對方確認就好');
    throw error;
  }
  await Notification.create({
    recipientId: target._id,
    source: NOTIFICATION_SOURCES.FRIEND_REQUEST,
    title: '收到好友邀請',
    content: `${user.name} 想和你成為學習好友`,
  });
  return { status: FRIENDSHIP_STATUSES.PENDING, user: { id: String(target._id), name: target.name } };
}

async function acceptRequest(user, requestId) {
  const friendship = await Friendship.findOne({ _id: assertObjectId(requestId, 'requestId'), receiverId: user._id, status: FRIENDSHIP_STATUSES.PENDING });
  if (!friendship) throw notFound('NOT_FOUND', '找不到這個好友邀請');
  await Promise.all([assertRoomForFriend(user._id), assertRoomForFriend(friendship.requesterId)]);
  await acceptRow(friendship, user);
  return { accepted: true };
}

/** Declines an incoming request or cancels one you sent. */
async function dropRequest(user, requestId) {
  const result = await Friendship.deleteOne({
    _id: assertObjectId(requestId, 'requestId'),
    status: FRIENDSHIP_STATUSES.PENDING,
    $or: [{ requesterId: user._id }, { receiverId: user._id }],
  });
  if (!result.deletedCount) throw notFound('NOT_FOUND', '找不到這個好友邀請');
  return { removed: true };
}

async function removeFriend(user, friendshipId) {
  const result = await Friendship.deleteOne({
    _id: assertObjectId(friendshipId, 'friendshipId'),
    status: FRIENDSHIP_STATUSES.ACCEPTED,
    $or: [{ requesterId: user._id }, { receiverId: user._id }],
  });
  if (!result.deletedCount) throw notFound('NOT_FOUND', '找不到這位好友');
  return { removed: true };
}

module.exports = { getMyCode, listFriends, sendRequest, acceptRequest, dropRequest, removeFriend, ensureFriendCode, normalizeCode, countStreak, resetFriendThrottle, MAX_FRIENDS };
