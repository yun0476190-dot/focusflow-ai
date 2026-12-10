'use strict';

const Question = require('../models/question.model');
const User = require('../models/user.model');
const Course = require('../models/course.model');
const { QUESTION_STATUSES } = require('../constants/enums');
const { badRequest } = require('../utils/appError');
const { assertObjectId } = require('../utils/objectId');
const { toCsv } = require('../utils/csv');
const { loadCourse, assertCanManageCourse } = require('./courseAccess.service');
const { courseStudentTable } = require('./stats.service');

const MAX_EXPORT_ROWS = 5000;
const STATUS_LABELS = { answered: '已回答', no_match: '資料不足', failed: '失敗' };
const SOURCE_LABELS = { api: '網站', line: 'LINE', debug: '測試' };
const RATING_LABELS = { up: '👍 有幫助', down: '👎 沒幫助' };

/** "2026-12-10 14:03:22" in Taipei time (what a teacher expects to see in Excel). */
function taipeiDateTime(value) {
  if (!value) return '';
  return new Date(new Date(value).getTime() + 8 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ');
}

function dateStamp() {
  return taipeiDateTime(new Date()).slice(0, 10).replace(/-/g, '');
}

function safeFileName(text) {
  return String(text || '').replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 60) || 'course';
}

async function questionRows(filter) {
  const docs = await Question.find(filter)
    .sort({ askedAt: -1, _id: -1 })
    .limit(MAX_EXPORT_ROWS)
    .select('userId courseId question answer status source runtime rating matches askedAt')
    .lean();
  const [users, courses] = await Promise.all([
    User.find({ _id: { $in: docs.map((d) => d.userId) } }).select('name email').lean(),
    Course.find({ _id: { $in: docs.map((d) => d.courseId) } }).select('title').lean(),
  ]);
  const userBy = new Map(users.map((u) => [String(u._id), u]));
  const courseBy = new Map(courses.map((c) => [String(c._id), c.title]));
  return docs.map((d) => {
    const user = userBy.get(String(d.userId));
    const top = d.matches?.[0];
    return [
      taipeiDateTime(d.askedAt),
      courseBy.get(String(d.courseId)) || '(已刪除課程)',
      user?.name || '(已刪除)',
      user?.email || '',
      SOURCE_LABELS[d.source] || d.source,
      d.question,
      STATUS_LABELS[d.status] || d.status,
      d.runtime?.cache ? 'FAQ 快取' : '',
      d.answer || '',
      top?.videoTitle || '',
      RATING_LABELS[d.rating?.value] || '',
      d.rating?.comment || '',
    ];
  });
}

const QUESTION_HEADERS = ['提問時間', '課程', '學生', 'Email', '來源', '問題', '回答狀態', '快取', '回答', '最相關影片', '學生評價', '評價說明'];

/** All questions of one course (teacher). */
async function exportCourseQuestions(user, courseId) {
  const course = await loadCourse(courseId);
  assertCanManageCourse(user, course);
  const rows = await questionRows({ courseId: course._id });
  return { filename: `${safeFileName(course.title)}_提問紀錄_${dateStamp()}.csv`, csv: toCsv(QUESTION_HEADERS, rows) };
}

/** Student progress table of one course, as on the teacher dashboard. */
async function exportCourseStudents(user, courseId) {
  const course = await loadCourse(courseId);
  assertCanManageCourse(user, course);
  const students = await courseStudentTable(course._id);
  const rows = students.map((s) => [s.name, s.email || '', `${s.progress}%`, s.questionCount, s.lineBound ? '已綁定' : '未綁定', taipeiDateTime(s.lastActiveAt)]);
  return {
    filename: `${safeFileName(course.title)}_學習進度_${dateStamp()}.csv`,
    csv: toCsv(['學生', 'Email', '觀看進度', '提問數', 'LINE', '最後活動'], rows),
  };
}

/** Admin: question log with the same filters as the on-screen list. */
async function exportAllQuestions({ courseId, status, source, q } = {}) {
  const filter = {};
  if (q) filter.question = new RegExp(String(q).slice(0, 50).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  if (courseId) filter.courseId = assertObjectId(courseId, 'courseId');
  if (status) {
    if (!Object.values(QUESTION_STATUSES).includes(status)) throw badRequest('VALIDATION_ERROR', '狀態不正確');
    filter.status = status;
  }
  if (source) filter.source = source;
  const rows = await questionRows(filter);
  return { filename: `FocusFlow_提問紀錄_${dateStamp()}.csv`, csv: toCsv(QUESTION_HEADERS, rows) };
}

module.exports = { exportCourseQuestions, exportCourseStudents, exportAllQuestions, taipeiDateTime, MAX_EXPORT_ROWS };
