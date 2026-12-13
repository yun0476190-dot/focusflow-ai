'use strict';

const mongoose = require('mongoose');
const User = require('../models/user.model');
const Course = require('../models/course.model');
const Video = require('../models/video.model');
const Enrollment = require('../models/enrollment.model');
const Question = require('../models/question.model');
const UsageLog = require('../models/usageLog.model');
const Feedback = require('../models/feedback.model');
const ShortAsset = require('../models/shortAsset.model');
const { ROLES, ANSWER_RATINGS, ENROLLMENT_STATUSES, QUESTION_STATUSES, USAGE_EVENTS, COURSE_STATUSES, VIDEO_PROCESSING_STATUSES, FEEDBACK_STATUSES, SHORT_ASSET_STATUSES } = require('../constants/enums');
const { startOfTaipeiDay } = require('../utils/time');
const { normalizeQuestion } = require('../utils/textEncoding');
const { loadCourse, assertCanManageCourse, isAdmin, listAccessibleCourseIdsForStudent } = require('./courseAccess.service');
const { getAskQuota, monthlyTokenSummary } = require('./askLimits.service');

const DAY = 24 * 3600 * 1000;

function taipeiDateKey(date) {
  return new Date(new Date(date).getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

/** Fills a [days] long daily series (Taipei dates) from {_id: 'YYYY-MM-DD', count} rows. */
function dailySeries(rows, days, now = new Date()) {
  const byKey = new Map(rows.map((r) => [r._id, r]));
  const out = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const key = taipeiDateKey(new Date(now.getTime() - i * DAY));
    const row = byKey.get(key) || {};
    out.push({ date: key, count: row.count || 0, answered: row.answered || 0 });
  }
  return out;
}

const taipeiDay = (field) => ({ $dateToString: { format: '%Y-%m-%d', date: field, timezone: '+08:00' } });

async function questionSummary(match, days = 14) {
  const since = new Date(startOfTaipeiDay().getTime() - (days - 1) * DAY);
  const [totals] = await Question.aggregate([
    { $match: match },
    {
      $group: {
        _id: null,
        total: { $sum: 1 },
        answered: { $sum: { $cond: [{ $eq: ['$status', QUESTION_STATUSES.ANSWERED] }, 1, 0] } },
        noMatch: { $sum: { $cond: [{ $eq: ['$status', QUESTION_STATUSES.NO_MATCH] }, 1, 0] } },
        failed: { $sum: { $cond: [{ $eq: ['$status', QUESTION_STATUSES.FAILED] }, 1, 0] } },
        fromLine: { $sum: { $cond: [{ $eq: ['$source', 'line'] }, 1, 0] } },
        cacheHits: { $sum: { $cond: [{ $in: ['$runtime.cache', ['exact', 'semantic']] }, 1, 0] } },
        ratedUp: { $sum: { $cond: [{ $eq: ['$rating.value', ANSWER_RATINGS.UP] }, 1, 0] } },
        ratedDown: { $sum: { $cond: [{ $eq: ['$rating.value', ANSWER_RATINGS.DOWN] }, 1, 0] } },
        avgLatencyMs: { $avg: '$runtime.latencyMs' },
      },
    },
  ]);
  const series = await Question.aggregate([
    { $match: { ...match, askedAt: { $gte: since } } },
    {
      $group: {
        _id: taipeiDay('$askedAt'),
        count: { $sum: 1 },
        answered: { $sum: { $cond: [{ $eq: ['$status', QUESTION_STATUSES.ANSWERED] }, 1, 0] } },
      },
    },
  ]);
  const t = totals || { total: 0, answered: 0, noMatch: 0, failed: 0, fromLine: 0, cacheHits: 0, ratedUp: 0, ratedDown: 0, avgLatencyMs: null };
  const decided = t.answered + t.noMatch;
  return {
    total: t.total,
    answered: t.answered,
    noMatch: t.noMatch,
    failed: t.failed,
    fromLine: t.fromLine,
    fromWeb: t.total - t.fromLine,
    cacheHits: t.cacheHits,
    ratings: { up: t.ratedUp, down: t.ratedDown },
    answerRate: decided ? Number((t.answered / decided).toFixed(3)) : null,
    avgLatencyMs: t.avgLatencyMs ? Math.round(t.avgLatencyMs) : null,
    daily: dailySeries(series, days),
  };
}

/** Most asked questions, grouped by normalized text (punctuation/spacing insensitive). */
async function hotQuestions(match, limit = 10) {
  const docs = await Question.find({ ...match, status: { $ne: QUESTION_STATUSES.FAILED } })
    .sort({ askedAt: -1 })
    .limit(3000)
    .select('question status userId')
    .lean();
  const groups = new Map();
  for (const doc of docs) {
    const key = normalizeQuestion(doc.question);
    const group = groups.get(key) || { question: doc.question, count: 0, noMatch: 0, askers: new Set() };
    group.count += 1;
    if (doc.status === QUESTION_STATUSES.NO_MATCH) group.noMatch += 1;
    group.askers.add(String(doc.userId));
    groups.set(key, group);
  }
  return [...groups.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, limit)
    .map((g) => ({ question: g.question, count: g.count, noMatchCount: g.noMatch, uniqueAskers: g.askers.size }));
}

async function citedVideos(courseId, limit = 10) {
  const rows = await Question.aggregate([
    { $match: { courseId, status: QUESTION_STATUSES.ANSWERED } },
    { $project: { videoId: { $arrayElemAt: ['$matches.videoId', 0] }, title: { $arrayElemAt: ['$matches.videoTitle', 0] } } },
    { $match: { videoId: { $ne: null } } },
    { $group: { _id: '$videoId', title: { $last: '$title' }, count: { $sum: 1 } } },
    { $sort: { count: -1 } },
    { $limit: limit },
  ]);
  return rows.map((r) => ({ videoId: r._id, title: r.title, questionCount: r.count }));
}

async function watchSummary(match, days = 30) {
  const since = new Date(Date.now() - days * DAY);
  const rows = await UsageLog.aggregate([
    { $match: { ...match, timestamp: { $gte: since }, event: { $in: [USAGE_EVENTS.WATCH, USAGE_EVENTS.VIDEO_OPEN] } } },
    { $group: { _id: '$event', count: { $sum: 1 }, seconds: { $sum: { $ifNull: ['$durationSec', 0] } } } },
  ]);
  const watch = rows.find((r) => r._id === USAGE_EVENTS.WATCH);
  const open = rows.find((r) => r._id === USAGE_EVENTS.VIDEO_OPEN);
  return { days, watchSeconds: watch?.seconds || 0, videoOpens: open?.count || 0 };
}

async function courseStudentTable(courseId) {
  const enrollments = await Enrollment.find({ courseId, status: ENROLLMENT_STATUSES.ACTIVE }).select('studentId progress').lean();
  const ids = enrollments.map((e) => e.studentId);
  const [students, questionCounts, lastActive] = await Promise.all([
    User.find({ _id: { $in: ids } }).select('name email lineUserId').lean(),
    Question.aggregate([{ $match: { courseId, userId: { $in: ids }, status: { $ne: QUESTION_STATUSES.FAILED } } }, { $group: { _id: '$userId', count: { $sum: 1 } } }]),
    UsageLog.aggregate([{ $match: { courseId, userId: { $in: ids } } }, { $group: { _id: '$userId', last: { $max: '$timestamp' } } }]),
  ]);
  const byStudent = new Map(students.map((s) => [String(s._id), s]));
  const qBy = new Map(questionCounts.map((r) => [String(r._id), r.count]));
  const lastBy = new Map(lastActive.map((r) => [String(r._id), r.last]));
  return enrollments
    .map((e) => {
      const s = byStudent.get(String(e.studentId));
      return {
        studentId: String(e.studentId),
        name: s?.name || '(已刪除)',
        email: s?.email || null,
        lineBound: Boolean(s?.lineUserId),
        progress: e.progress || 0,
        questionCount: qBy.get(String(e.studentId)) || 0,
        lastActiveAt: lastBy.get(String(e.studentId)) || null,
      };
    })
    .sort((a, b) => b.questionCount - a.questionCount || b.progress - a.progress);
}

/** Teacher dashboard: overview of all own courses, or one course in depth. */
async function getTeacherStats(user, { courseId } = {}) {
  if (courseId) {
    const course = await loadCourse(courseId);
    assertCanManageCourse(user, course);
    const match = { courseId: course._id };
    const [questions, hot, cited, watch, students, videos, quizzes] = await Promise.all([
      questionSummary(match),
      hotQuestions(match),
      citedVideos(course._id),
      watchSummary(match),
      courseStudentTable(course._id),
      Video.aggregate([{ $match: { courseId: course._id, deletedAt: null } }, { $group: { _id: '$processing.status', count: { $sum: 1 } } }]),
      require('./quiz.service').courseQuizSummary(course._id),
    ]);
    return {
      course: { id: String(course._id), title: course.title, status: course.status },
      studentCount: students.length,
      averageProgress: students.length ? Math.round(students.reduce((s, r) => s + r.progress, 0) / students.length) : 0,
      videos: Object.fromEntries(Object.values(VIDEO_PROCESSING_STATUSES).map((s) => [s, videos.find((v) => v._id === s)?.count || 0])),
      questions,
      hotQuestions: hot,
      citedVideos: cited,
      watch,
      students,
      quizzes,
    };
  }
  const courses = await Course.find(isAdmin(user) ? {} : { teacherId: user._id }).select('title status').lean();
  const ids = courses.map((c) => c._id);
  const match = { courseId: { $in: ids } };
  const [questions, hot, enrollmentRows, videoCount] = await Promise.all([
    questionSummary(match),
    hotQuestions(match, 5),
    Enrollment.aggregate([
      { $match: { courseId: { $in: ids }, status: ENROLLMENT_STATUSES.ACTIVE } },
      { $group: { _id: '$courseId', students: { $sum: 1 }, avgProgress: { $avg: '$progress' } } },
    ]),
    Video.countDocuments({ courseId: { $in: ids }, deletedAt: null }),
  ]);
  const qByCourse = await Question.aggregate([{ $match: { ...match, status: { $ne: QUESTION_STATUSES.FAILED } } }, { $group: { _id: '$courseId', count: { $sum: 1 } } }]);
  const eBy = new Map(enrollmentRows.map((r) => [String(r._id), r]));
  const qBy = new Map(qByCourse.map((r) => [String(r._id), r.count]));
  return {
    courseCount: courses.length,
    publishedCount: courses.filter((c) => c.status === COURSE_STATUSES.PUBLISHED).length,
    videoCount,
    studentCount: enrollmentRows.reduce((s, r) => s + r.students, 0),
    questions,
    hotQuestions: hot,
    courses: courses.map((c) => ({
      id: String(c._id),
      title: c.title,
      status: c.status,
      studentCount: eBy.get(String(c._id))?.students || 0,
      averageProgress: Math.round(eBy.get(String(c._id))?.avgProgress || 0),
      questionCount: qBy.get(String(c._id)) || 0,
    })),
  };
}

async function getStudentStats(user) {
  const courseIds = await listAccessibleCourseIdsForStudent(user._id);
  const [quota, enrollments, questions, watch, recent] = await Promise.all([
    getAskQuota(user),
    Enrollment.find({ studentId: user._id, courseId: { $in: courseIds }, status: ENROLLMENT_STATUSES.ACTIVE }).select('courseId progress watchedVideoIds').lean(),
    questionSummary({ userId: user._id }, 7),
    watchSummary({ userId: user._id }, 7),
    Question.find({ userId: user._id, status: { $ne: QUESTION_STATUSES.FAILED } }).sort({ askedAt: -1 }).limit(5).select('courseId question status askedAt').lean(),
  ]);
  const titles = new Map((await Course.find({ _id: { $in: courseIds } }).select('title').lean()).map((c) => [String(c._id), c.title]));
  return {
    courseCount: courseIds.length,
    averageProgress: enrollments.length ? Math.round(enrollments.reduce((s, e) => s + (e.progress || 0), 0) / enrollments.length) : 0,
    watchedVideos: enrollments.reduce((s, e) => s + (e.watchedVideoIds?.length || 0), 0),
    quota,
    questions,
    watch,
    courses: enrollments.map((e) => ({ id: String(e.courseId), title: titles.get(String(e.courseId)) || '', progress: e.progress || 0 })),
    recentQuestions: recent.map((q) => ({ id: String(q._id), courseId: String(q.courseId), courseTitle: titles.get(String(q.courseId)) || '', question: q.question, status: q.status, askedAt: q.askedAt })),
  };
}

async function getAdminOverview() {
  const today = startOfTaipeiDay();
  const [users, courses, videos, questionsToday, questions, lineBound, feedbackOpen, shortsPublished, tokens, activeToday] = await Promise.all([
    User.aggregate([{ $group: { _id: { role: '$role', active: '$isActive' }, count: { $sum: 1 } } }]),
    Course.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    Video.aggregate([{ $match: { deletedAt: null } }, { $group: { _id: '$processing.status', count: { $sum: 1 } } }]),
    Question.countDocuments({ askedAt: { $gte: today }, status: { $ne: QUESTION_STATUSES.FAILED } }),
    questionSummary({}),
    User.countDocuments({ lineUserId: { $exists: true } }),
    Feedback.countDocuments({ status: { $in: [FEEDBACK_STATUSES.OPEN, FEEDBACK_STATUSES.IN_PROGRESS] } }),
    ShortAsset.countDocuments({ status: SHORT_ASSET_STATUSES.PUBLISHED }),
    monthlyTokenSummary(),
    UsageLog.distinct('userId', { timestamp: { $gte: today } }),
  ]);
  const roleCount = (role) => users.filter((u) => u._id.role === role).reduce((s, u) => s + u.count, 0);
  return {
    users: {
      total: users.reduce((s, u) => s + u.count, 0),
      inactive: users.filter((u) => u._id.active === false).reduce((s, u) => s + u.count, 0),
      students: roleCount(ROLES.STUDENT),
      teachers: roleCount(ROLES.TEACHER),
      admins: roleCount(ROLES.ADMIN),
      lineBound,
      activeToday: activeToday.length,
    },
    courses: Object.fromEntries(Object.values(COURSE_STATUSES).map((s) => [s, courses.find((c) => c._id === s)?.count || 0])),
    videos: Object.fromEntries(Object.values(VIDEO_PROCESSING_STATUSES).map((s) => [s, videos.find((v) => v._id === s)?.count || 0])),
    questionsToday,
    questions,
    feedbackOpen,
    shortsPublished,
    tokens,
  };
}

module.exports = { getTeacherStats, getStudentStats, getAdminOverview, questionSummary, hotQuestions, courseStudentTable, dailySeries, taipeiDateKey, mongoose };
