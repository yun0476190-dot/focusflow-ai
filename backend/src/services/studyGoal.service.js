'use strict';

const StudyGoal = require('../models/studyGoal.model');
const Course = require('../models/course.model');
const Video = require('../models/video.model');
const { badRequest, notFound, unprocessable } = require('../utils/appError');
const { assertObjectId } = require('../utils/objectId');
const { isDateKey, addDaysToKey, taipeiDateKey } = require('../utils/time');
const { listAccessibleCourseIdsForStudent } = require('./courseAccess.service');

const MAX_GOALS_PER_DAY = 30;
const MAX_RANGE_DAYS = 62;

function presentGoal(goal) {
  return {
    id: String(goal._id),
    date: goal.date,
    title: goal.title,
    content: goal.content || '',
    note: goal.note || '',
    courseId: goal.courseId ? String(goal.courseId) : null,
    videoId: goal.videoId ? String(goal.videoId) : null,
    startTime: goal.startTime || null,
    isDone: Boolean(goal.isDone),
    doneAt: goal.doneAt || null,
  };
}

function requireDate(value, field = 'date') {
  if (!isDateKey(value)) throw badRequest('VALIDATION_ERROR', '日期格式需為 YYYY-MM-DD', { field });
  return value;
}

function cleanText(value, field, { max, required = false }) {
  const text = typeof value === 'string' ? value.trim() : value == null ? '' : null;
  if (text === null) throw badRequest('VALIDATION_ERROR', `${field} 格式不正確`, { field });
  if (required && !text) throw badRequest('VALIDATION_ERROR', '請填寫目標標題', { field });
  if (text.length > max) throw badRequest('VALIDATION_ERROR', `字數不可超過 ${max} 字`, { field });
  return text;
}

/** Validates the optional course/video link: the student must be enrolled and the video must belong to that course. */
async function resolveLinks(user, { courseId, videoId }) {
  if (!courseId && !videoId) return { courseId: null, videoId: null };
  let course = null;
  if (courseId) {
    const id = assertObjectId(String(courseId), 'courseId');
    const accessible = (await listAccessibleCourseIdsForStudent(user._id)).map(String);
    if (!accessible.includes(String(id))) throw unprocessable('COURSE_ACCESS_DENIED', '只能連結自己已加入的課程');
    course = await Course.findById(id).select('_id').lean();
  }
  let video = null;
  if (videoId) {
    if (!course) throw badRequest('VALIDATION_ERROR', '連結影片時需要同時指定課程', { field: 'courseId' });
    const id = assertObjectId(String(videoId), 'videoId');
    video = await Video.findOne({ _id: id, deletedAt: null }).select('_id').lean();
    if (!video) throw notFound('NOT_FOUND', '找不到這支影片');
  }
  return { courseId: course?._id || null, videoId: video?._id || null };
}

/** Goals between two dates inclusive (default: today's month window), plus per-day done/total for the calendar. */
async function listGoals(user, { from, to } = {}) {
  const today = taipeiDateKey();
  const start = requireDate(from || `${today.slice(0, 7)}-01`, 'from');
  const end = requireDate(to || addDaysToKey(start, 41), 'to');
  if (end < start) throw badRequest('VALIDATION_ERROR', '結束日期不可早於開始日期', { field: 'to' });
  if ((new Date(end) - new Date(start)) / 86400000 > MAX_RANGE_DAYS) throw badRequest('VALIDATION_ERROR', `一次最多查詢 ${MAX_RANGE_DAYS} 天`, { field: 'to' });
  const goals = await StudyGoal.find({ userId: user._id, date: { $gte: start, $lte: end } })
    .sort({ date: 1, startTime: 1, createdAt: 1 })
    .lean();
  const days = {};
  for (const goal of goals) {
    const day = (days[goal.date] ||= { total: 0, done: 0 });
    day.total += 1;
    if (goal.isDone) day.done += 1;
  }
  return { today, from: start, to: end, days, items: goals.map(presentGoal) };
}

async function createGoal(user, body = {}) {
  const date = requireDate(body.date);
  const title = cleanText(body.title, 'title', { max: 100, required: true });
  const content = cleanText(body.content, 'content', { max: 500 });
  const note = cleanText(body.note, 'note', { max: 500 });
  if (body.startTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(body.startTime)) throw badRequest('VALIDATION_ERROR', '時間格式需為 HH:mm', { field: 'startTime' });
  if ((await StudyGoal.countDocuments({ userId: user._id, date })) >= MAX_GOALS_PER_DAY) {
    throw unprocessable('GOAL_LIMIT_REACHED', `每天最多 ${MAX_GOALS_PER_DAY} 個目標`);
  }
  const links = await resolveLinks(user, body);
  const goal = await StudyGoal.create({ userId: user._id, date, title, content, note, startTime: body.startTime || null, ...links });
  return presentGoal(goal);
}

async function loadOwnGoal(user, goalId) {
  const goal = await StudyGoal.findOne({ _id: assertObjectId(goalId, 'goalId'), userId: user._id });
  if (!goal) throw notFound('NOT_FOUND', '找不到這個學習目標');
  return goal;
}

async function updateGoal(user, goalId, body = {}) {
  const goal = await loadOwnGoal(user, goalId);
  if (body.date !== undefined && body.date !== goal.date) {
    const date = requireDate(body.date);
    if ((await StudyGoal.countDocuments({ userId: user._id, date })) >= MAX_GOALS_PER_DAY) {
      throw unprocessable('GOAL_LIMIT_REACHED', `每天最多 ${MAX_GOALS_PER_DAY} 個目標`);
    }
    goal.date = date;
  }
  if (body.title !== undefined) goal.title = cleanText(body.title, 'title', { max: 100, required: true });
  if (body.content !== undefined) goal.content = cleanText(body.content, 'content', { max: 500 });
  if (body.note !== undefined) goal.note = cleanText(body.note, 'note', { max: 500 });
  if (body.startTime !== undefined) {
    if (body.startTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(body.startTime)) throw badRequest('VALIDATION_ERROR', '時間格式需為 HH:mm', { field: 'startTime' });
    goal.startTime = body.startTime || null;
  }
  if (body.courseId !== undefined || body.videoId !== undefined) {
    const links = await resolveLinks(user, { courseId: body.courseId, videoId: body.videoId });
    goal.courseId = links.courseId;
    goal.videoId = links.videoId;
  }
  if (body.isDone !== undefined) {
    if (typeof body.isDone !== 'boolean') throw badRequest('VALIDATION_ERROR', 'isDone 必須是布林值', { field: 'isDone' });
    if (body.isDone !== goal.isDone) {
      goal.isDone = body.isDone;
      goal.doneAt = body.isDone ? new Date() : null;
    }
  }
  await goal.save();
  return presentGoal(goal);
}

async function deleteGoal(user, goalId) {
  const goal = await loadOwnGoal(user, goalId);
  await goal.deleteOne();
  return { deleted: true };
}

/** Moves every unfinished goal of `from` to `to` (default: the next day). */
async function carryOver(user, { from, to } = {}) {
  const source = requireDate(from, 'from');
  const target = requireDate(to || addDaysToKey(source, 1), 'to');
  if (target === source) throw badRequest('VALIDATION_ERROR', '目標日期與原日期相同', { field: 'to' });
  const open = await StudyGoal.countDocuments({ userId: user._id, date: source, isDone: false });
  const existing = await StudyGoal.countDocuments({ userId: user._id, date: target });
  if (existing + open > MAX_GOALS_PER_DAY) throw unprocessable('GOAL_LIMIT_REACHED', `每天最多 ${MAX_GOALS_PER_DAY} 個目標`);
  const result = await StudyGoal.updateMany({ userId: user._id, date: source, isDone: false }, { $set: { date: target } });
  return { moved: result.modifiedCount, to: target };
}

/** { done, total } of one day — shared with friends (no titles, no notes). */
async function dayProgress(userId, date) {
  const [total, done] = await Promise.all([
    StudyGoal.countDocuments({ userId, date }),
    StudyGoal.countDocuments({ userId, date, isDone: true }),
  ]);
  return { total, done };
}

module.exports = { listGoals, createGoal, updateGoal, deleteGoal, carryOver, dayProgress, presentGoal, MAX_GOALS_PER_DAY };
