'use strict';

const User = require('../models/user.model');
const Course = require('../models/course.model');
const Video = require('../models/video.model');
const Question = require('../models/question.model');
const UsageLog = require('../models/usageLog.model');
const { ROLES, VIDEO_PROCESSING_STATUSES, USAGE_EVENTS, QUESTION_STATUSES, LINE_CONVERSATION_STATES } = require('../constants/enums');
const { badRequest, conflict, notFound } = require('../utils/appError');
const { assertObjectId, sameId } = require('../utils/objectId');
const { toPublicUser } = require('../utils/publicUser');
const { encodeCursor, decodeCursor, beforeCursorFilter, clampLimit } = require('../utils/cursor');
const { createUserByAdmin, hashPassword, assertValidPassword, revokeTokens } = require('./auth.service');
const { presentVideo } = require('./video.service');

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function listUsers({ role, q, status, page = 1, pageSize = 20 } = {}) {
  const filter = {};
  if (role) {
    if (!Object.values(ROLES).includes(role)) throw badRequest('VALIDATION_ERROR', '角色參數不正確');
    filter.role = role;
  }
  if (status === 'active') filter.isActive = true;
  if (status === 'inactive') filter.isActive = false;
  if (q) {
    const pattern = new RegExp(escapeRegex(String(q).slice(0, 60)), 'i');
    filter.$or = [{ name: pattern }, { email: pattern }];
  }
  const size = clampLimit(pageSize, 20, 100);
  const pageNo = Math.max(1, Number.parseInt(page, 10) || 1);
  const [items, total] = await Promise.all([
    User.find(filter).sort({ createdAt: -1 }).skip((pageNo - 1) * size).limit(size).lean(),
    User.countDocuments(filter),
  ]);
  return { items: items.map(toPublicUser), total, page: pageNo, pageSize: size };
}

async function createUser(body) {
  return createUserByAdmin(body);
}

/**
 * Admin edits: name, role, active flag, per-student daily limit, password reset.
 * An admin cannot deactivate or demote themselves (would lock the console).
 */
async function updateUser(admin, userId, body = {}) {
  const id = assertObjectId(userId, 'userId');
  const user = await User.findById(id);
  if (!user) throw notFound('USER_NOT_FOUND', '找不到使用者');
  const self = sameId(user._id, admin._id);
  if (body.name !== undefined) {
    const name = String(body.name || '').trim();
    if (!name || name.length > 50) throw badRequest('VALIDATION_ERROR', '姓名需為 1–50 字');
    user.name = name;
  }
  if (body.role !== undefined && body.role !== user.role) {
    if (!Object.values(ROLES).includes(body.role)) throw badRequest('VALIDATION_ERROR', '角色參數不正確');
    if (self) throw conflict('CANNOT_MODIFY_SELF', '不能變更自己的角色');
    if (user.role === ROLES.TEACHER && (await Course.exists({ teacherId: user._id }))) {
      throw conflict('TEACHER_HAS_COURSES', '此教師仍有授課課程，請先轉移課程');
    }
    user.role = body.role;
    if (body.role !== ROLES.STUDENT) user.dailyAskLimitOverride = null;
  }
  if (body.isActive !== undefined) {
    const active = body.isActive === true || body.isActive === 'true';
    if (self && !active) throw conflict('CANNOT_MODIFY_SELF', '不能停用自己的帳號');
    // Reactivating an account must not bring back the sessions it had before.
    if (user.isActive !== false && !active) revokeTokens(user);
    user.isActive = active;
  }
  if (body.dailyAskLimitOverride !== undefined) {
    if (user.role !== ROLES.STUDENT) throw badRequest('VALIDATION_ERROR', '只有學生帳號可以設定每日提問上限');
    const value = body.dailyAskLimitOverride;
    if (value === null || value === '') user.dailyAskLimitOverride = null;
    else {
      const n = Number(value);
      if (!Number.isInteger(n) || n < -1 || n > 1000) throw badRequest('VALIDATION_ERROR', '每日上限需為 -1（不限）或 0–1000 的整數');
      user.dailyAskLimitOverride = n;
    }
  }
  if (body.password !== undefined) {
    assertValidPassword(body.password);
    user.passwordHash = await hashPassword(body.password);
    user.passwordReset = null;
    revokeTokens(user);
  }
  await user.save();
  if (!user.isActive && user.lineUserId) {
    await User.updateOne({ _id: user._id }, { $set: { lineConversationState: LINE_CONVERSATION_STATES.IDLE, lineConversationHistory: [] } });
  }
  return toPublicUser(user);
}

async function listVideos({ status, courseId, q, page = 1, pageSize = 20 } = {}) {
  const filter = { deletedAt: null };
  if (status) {
    if (!Object.values(VIDEO_PROCESSING_STATUSES).includes(status)) throw badRequest('VALIDATION_ERROR', '處理狀態不正確');
    filter['processing.status'] = status;
  }
  if (courseId) filter.courseId = assertObjectId(courseId, 'courseId');
  if (q) filter.title = new RegExp(escapeRegex(String(q).slice(0, 60)), 'i');
  const size = clampLimit(pageSize, 20, 100);
  const pageNo = Math.max(1, Number.parseInt(page, 10) || 1);
  const [videos, total, counts] = await Promise.all([
    Video.find(filter).sort({ createdAt: -1 }).skip((pageNo - 1) * size).limit(size).lean(),
    Video.countDocuments(filter),
    Video.aggregate([{ $match: { deletedAt: null } }, { $group: { _id: '$processing.status', count: { $sum: 1 } } }]),
  ]);
  const courses = new Map((await Course.find({ _id: { $in: videos.map((v) => v.courseId) } }).select('title teacherId').lean()).map((c) => [String(c._id), c]));
  return {
    items: videos.map((v) => ({ ...presentVideo(v), courseTitle: courses.get(String(v.courseId))?.title || '(已刪除課程)' })),
    total,
    page: pageNo,
    pageSize: size,
    counts: Object.fromEntries(Object.values(VIDEO_PROCESSING_STATUSES).map((s) => [s, counts.find((c) => c._id === s)?.count || 0])),
  };
}

async function listEvents({ event, userId, courseId, cursor, limit } = {}) {
  const filter = { ...beforeCursorFilter(decodeCursor(cursor, 'VALIDATION_ERROR'), 'timestamp') };
  if (event) {
    if (!Object.values(USAGE_EVENTS).includes(event)) throw badRequest('VALIDATION_ERROR', '事件類型不正確');
    filter.event = event;
  }
  if (userId) filter.userId = assertObjectId(userId, 'userId');
  if (courseId) filter.courseId = assertObjectId(courseId, 'courseId');
  const pageSize = clampLimit(limit, 50, 200);
  const logs = await UsageLog.find(filter).sort({ timestamp: -1, _id: -1 }).limit(pageSize + 1).lean();
  const hasMore = logs.length > pageSize;
  const page = hasMore ? logs.slice(0, pageSize) : logs;
  const [users, courses] = await Promise.all([
    User.find({ _id: { $in: page.map((l) => l.userId) } }).select('name email role').lean(),
    Course.find({ _id: { $in: page.map((l) => l.courseId).filter(Boolean) } }).select('title').lean(),
  ]);
  const userBy = new Map(users.map((u) => [String(u._id), u]));
  const courseBy = new Map(courses.map((c) => [String(c._id), c]));
  const last = page[page.length - 1];
  return {
    items: page.map((l) => ({
      id: String(l._id),
      event: l.event,
      timestamp: l.timestamp,
      durationSec: l.durationSec,
      metadata: l.metadata || {},
      user: userBy.has(String(l.userId)) ? { id: String(l.userId), name: userBy.get(String(l.userId)).name, role: userBy.get(String(l.userId)).role } : { id: String(l.userId), name: '(已刪除)' },
      course: l.courseId ? { id: String(l.courseId), title: courseBy.get(String(l.courseId))?.title || '(已刪除課程)' } : null,
    })),
    nextCursor: hasMore && last ? encodeCursor(last.timestamp, last._id) : null,
  };
}

async function listQuestions({ courseId, status, source, q, cursor, limit } = {}) {
  const filter = { ...beforeCursorFilter(decodeCursor(cursor, 'VALIDATION_ERROR'), 'askedAt') };
  if (courseId) filter.courseId = assertObjectId(courseId, 'courseId');
  if (status) {
    if (!Object.values(QUESTION_STATUSES).includes(status)) throw badRequest('VALIDATION_ERROR', '狀態不正確');
    filter.status = status;
  }
  if (source) filter.source = source;
  if (q) filter.question = new RegExp(escapeRegex(String(q).slice(0, 50)), 'i');
  const pageSize = clampLimit(limit, 30, 100);
  const docs = await Question.find(filter).sort({ askedAt: -1, _id: -1 }).limit(pageSize + 1).select('-questionEmbedding').lean();
  const hasMore = docs.length > pageSize;
  const page = hasMore ? docs.slice(0, pageSize) : docs;
  const [users, courses] = await Promise.all([
    User.find({ _id: { $in: page.map((d) => d.userId) } }).select('name').lean(),
    Course.find({ _id: { $in: page.map((d) => d.courseId) } }).select('title').lean(),
  ]);
  const userBy = new Map(users.map((u) => [String(u._id), u.name]));
  const courseBy = new Map(courses.map((c) => [String(c._id), c.title]));
  const last = page[page.length - 1];
  return {
    items: page.map((d) => ({
      id: String(d._id),
      question: d.question,
      answer: d.answer,
      status: d.status,
      source: d.source,
      askedAt: d.askedAt,
      matchCount: d.matchCount,
      rating: d.rating?.value ? { value: d.rating.value, comment: d.rating.comment || '' } : null,
      userName: userBy.get(String(d.userId)) || '(已刪除)',
      courseTitle: courseBy.get(String(d.courseId)) || '(已刪除課程)',
      runtime: { cache: d.runtime?.cache || null, provider: d.runtime?.provider || null, latencyMs: d.runtime?.latencyMs ?? null, errorCode: d.runtime?.errorCode || null },
    })),
    nextCursor: hasMore && last ? encodeCursor(last.askedAt, last._id) : null,
  };
}

module.exports = { listUsers, createUser, updateUser, listVideos, listEvents, listQuestions };
