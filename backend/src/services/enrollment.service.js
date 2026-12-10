'use strict';

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const Course = require('../models/course.model');
const Enrollment = require('../models/enrollment.model');
const User = require('../models/user.model');
const { ROLES, COURSE_STATUSES, ENROLLMENT_STATUSES, LINE_CONVERSATION_STATES } = require('../constants/enums');
const { AppError, badRequest, conflict, forbidden, notFound } = require('../utils/appError');
const { assertObjectId } = require('../utils/objectId');
const { loadCourse, assertCanManageCourse } = require('./courseAccess.service');
const { EMAIL_PATTERN, normalizeEmail } = require('./auth.service');

const MAX_IMPORT_ROWS = 200;
const MIN_STUDENT_ID_LENGTH = 4;

function presentEnrollment(enrollment, student) {
  return {
    id: String(enrollment._id),
    studentId: String(enrollment.studentId),
    courseId: String(enrollment.courseId),
    status: enrollment.status,
    progress: enrollment.progress,
    enrolledAt: enrollment.enrolledAt,
    revokedAt: enrollment.revokedAt,
    student: student ? { id: String(student._id), name: student.name, email: student.email, isActive: student.isActive } : null,
  };
}

async function listEnrollments(user, courseId) {
  const course = await loadCourse(courseId);
  assertCanManageCourse(user, course);
  const enrollments = await Enrollment.find({ courseId: course._id }).sort({ status: 1, enrolledAt: -1 }).lean();
  const students = await User.find({ _id: { $in: enrollments.map((e) => e.studentId) } })
    .select('name email isActive')
    .lean();
  const byId = new Map(students.map((s) => [String(s._id), s]));
  return enrollments.map((e) => presentEnrollment(e, byId.get(String(e.studentId))));
}

/** Idempotent: re-assigning a revoked student re-activates the same record and keeps progress. */
async function upsertActiveEnrollment(studentId, courseId, assignedBy) {
  return Enrollment.findOneAndUpdate(
    { studentId, courseId },
    {
      $set: { status: ENROLLMENT_STATUSES.ACTIVE, assignedBy, revokedAt: null, revokedBy: null },
      $setOnInsert: { enrolledAt: new Date(), progress: 0, watchedVideoIds: [] },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
}

async function assignStudent(user, courseId, email) {
  const course = await loadCourse(courseId);
  assertCanManageCourse(user, course);
  const normalized = normalizeEmail(email);
  if (!EMAIL_PATTERN.test(normalized)) throw badRequest('VALIDATION_ERROR', '請輸入完整的學生 Email');
  const student = await User.findOne({ email: normalized, role: ROLES.STUDENT, isActive: true });
  if (!student) throw notFound('STUDENT_NOT_FOUND', '找不到此 Email 的學生帳號');
  const enrollment = await upsertActiveEnrollment(student._id, course._id, user._id);
  return presentEnrollment(enrollment.toObject(), student);
}

/* ------------------------------------------------------------ invite code (self-enrollment) */

// No 0/O, 1/I/L: the code is read aloud in class and typed on phones.
const JOIN_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const JOIN_CODE_LENGTH = 6;
const JOIN_CODE_PATTERN = new RegExp(`^[${JOIN_CODE_ALPHABET}]{${JOIN_CODE_LENGTH}}$`);

// Guessing limit: 10 wrong codes per student per 15 minutes (process memory, like login locks).
const JOIN_MAX_FAILURES = 10;
const JOIN_WINDOW_MS = 15 * 60_000;
const joinFailures = new Map();

function assertJoinAllowed(userId, now = Date.now()) {
  const recent = (joinFailures.get(String(userId)) || []).filter((ts) => now - ts < JOIN_WINDOW_MS);
  joinFailures.set(String(userId), recent);
  if (recent.length >= JOIN_MAX_FAILURES) {
    const retryAfterSeconds = Math.ceil((recent[0] + JOIN_WINDOW_MS - now) / 1000);
    throw new AppError(429, 'TOO_MANY_JOIN_ATTEMPTS', '邀請碼輸入錯誤太多次，請稍後再試', { retryAfterSeconds });
  }
}

function recordJoinFailure(userId, now = Date.now()) {
  joinFailures.set(String(userId), [...(joinFailures.get(String(userId)) || []), now]);
}

function resetJoinThrottle() {
  joinFailures.clear();
}

function randomJoinCode() {
  return Array.from({ length: JOIN_CODE_LENGTH }, () => JOIN_CODE_ALPHABET[crypto.randomInt(JOIN_CODE_ALPHABET.length)]).join('');
}

/** Issues a new invite code (the old one stops working). Retries the rare collision. */
async function regenerateJoinCode(user, courseId) {
  const course = await loadCourse(courseId);
  assertCanManageCourse(user, course);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      course.joinCode = randomJoinCode();
      await course.save();
      return { courseId: String(course._id), joinCode: course.joinCode };
    } catch (error) {
      if (error.code !== 11000) throw error;
    }
  }
  throw conflict('JOIN_CODE_UNAVAILABLE', '暫時無法產生邀請碼，請再試一次');
}

async function disableJoinCode(user, courseId) {
  const course = await loadCourse(courseId);
  assertCanManageCourse(user, course);
  await Course.updateOne({ _id: course._id }, { $unset: { joinCode: 1 } });
  return { courseId: String(course._id), joinCode: null };
}

/**
 * A student enrolls with the code the teacher shared. A student the teacher removed cannot
 * use the code to come back: re-adding them stays the teacher's decision.
 */
async function joinByCode(user, rawCode) {
  const code = String(rawCode ?? '').replace(/[\s-]/g, '').toUpperCase();
  if (!JOIN_CODE_PATTERN.test(code)) throw badRequest('VALIDATION_ERROR', `邀請碼是 ${JOIN_CODE_LENGTH} 個英數字`);
  assertJoinAllowed(user._id);
  const course = await Course.findOne({ joinCode: code, deletedAt: null });
  if (!course) {
    recordJoinFailure(user._id);
    throw notFound('JOIN_CODE_INVALID', '邀請碼不正確或已停用，請向授課教師確認');
  }
  if (course.status !== COURSE_STATUSES.PUBLISHED) throw conflict('COURSE_NOT_PUBLISHED', '這門課尚未開放，請稍後再試');
  const existing = await Enrollment.findOne({ studentId: user._id, courseId: course._id }).lean();
  if (existing?.status === ENROLLMENT_STATUSES.ACTIVE) {
    return { courseId: String(course._id), title: course.title, alreadyEnrolled: true };
  }
  if (existing?.status === ENROLLMENT_STATUSES.REVOKED) {
    throw forbidden('ENROLLMENT_REVOKED', '你已被教師移出這門課，如需重新加入請聯絡授課教師');
  }
  await upsertActiveEnrollment(user._id, course._id, user._id);
  return { courseId: String(course._id), title: course.title, alreadyEnrolled: false };
}

/** Clears the LINE course scope of students whose access to these courses was removed. */
async function clearLineScopeForCourse(courseId, studentIds = null) {
  const filter = { activeCourseId: courseId };
  if (studentIds) filter._id = { $in: studentIds };
  await User.updateMany(filter, {
    $set: { activeCourseId: null, lineConversationState: LINE_CONVERSATION_STATES.IDLE, lineConversationHistory: [] },
  });
}

async function revokeStudent(user, courseId, studentId) {
  const course = await loadCourse(courseId);
  assertCanManageCourse(user, course);
  const studentObjectId = assertObjectId(studentId, 'studentId');
  const enrollment = await Enrollment.findOneAndUpdate(
    { courseId: course._id, studentId: studentObjectId, status: ENROLLMENT_STATUSES.ACTIVE },
    { $set: { status: ENROLLMENT_STATUSES.REVOKED, revokedAt: new Date(), revokedBy: user._id } },
    { new: true },
  );
  if (!enrollment) throw notFound('ENROLLMENT_NOT_FOUND', '找不到可撤銷的修課資格');
  await clearLineScopeForCourse(course._id, [studentObjectId]);
  return presentEnrollment(enrollment.toObject());
}

/** Minimal RFC-4180 CSV parser (quotes, escaped quotes, CRLF, BOM). */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const source = String(text || '').replace(/^﻿/, '');
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (inQuotes) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i += 1;
        } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && source[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.map((r) => r.map((cell) => cell.trim())).filter((r) => r.some((cell) => cell !== ''));
}

function rowsFromCsv(text) {
  const rows = parseCsv(text);
  if (!rows.length) return [];
  const header = rows[0].map((cell) => cell.toLowerCase());
  const looksLikeHeader = header.some((cell) => ['email', 'e-mail', '姓名', 'name', '學號', 'studentid', 'student_id'].includes(cell));
  if (!looksLikeHeader) return rows.map(([name, email, studentNumber]) => ({ name, email, studentNumber }));
  const find = (...names) => header.findIndex((cell) => names.includes(cell));
  const nameIdx = find('姓名', 'name');
  const emailIdx = find('email', 'e-mail');
  const numberIdx = find('學號', 'studentid', 'student_id', 'studentnumber');
  return rows.slice(1).map((r) => ({
    name: nameIdx >= 0 ? r[nameIdx] : r[0],
    email: emailIdx >= 0 ? r[emailIdx] : r[1],
    studentNumber: numberIdx >= 0 ? r[numberIdx] : r[2],
  }));
}

/**
 * FR-06 import: up to 200 rows. Rows are processed independently - a bad row is reported in
 * `skipped` with its reason and never fails the whole file. Existing accounts are only
 * enrolled; their password/role is never changed by an import.
 */
async function importStudents(user, courseId, { csvText, rows: jsonRows }) {
  const course = await loadCourse(courseId);
  assertCanManageCourse(user, course);
  const rows = Array.isArray(jsonRows) ? jsonRows : rowsFromCsv(csvText);
  if (!rows.length) throw badRequest('VALIDATION_ERROR', '名單沒有任何資料列');
  if (rows.length > MAX_IMPORT_ROWS) throw badRequest('VALIDATION_ERROR', `一次最多匯入 ${MAX_IMPORT_ROWS} 筆`);

  const result = { created: [], enrolled: [], skipped: [] };
  const seen = new Set();
  for (let index = 0; index < rows.length; index += 1) {
    const rowNumber = index + 1;
    const name = String(rows[index].name || '').trim();
    const email = normalizeEmail(rows[index].email);
    const studentNumber = String(rows[index].studentNumber || '').trim();
    const skip = (reason) => result.skipped.push({ row: rowNumber, email: email || null, reason });

    if (!name) { skip('姓名空白'); continue; }
    if (!EMAIL_PATTERN.test(email)) { skip('Email 格式錯誤'); continue; }
    if (seen.has(email)) { skip('檔案內 Email 重複'); continue; }
    seen.add(email);

    let student = await User.findOne({ email });
    if (student) {
      if (student.role !== ROLES.STUDENT) { skip('此帳號不是學生'); continue; }
      if (student.isActive === false) { skip('此帳號已停用'); continue; }
    } else {
      if (studentNumber.length < MIN_STUDENT_ID_LENGTH) { skip('學號過短'); continue; }
      student = await User.create({
        name,
        email,
        passwordHash: await bcrypt.hash(studentNumber, 10),
        role: ROLES.STUDENT,
      });
      result.created.push({ row: rowNumber, email, name });
    }
    await upsertActiveEnrollment(student._id, course._id, user._id);
    result.enrolled.push({ row: rowNumber, email, name: student.name });
  }
  return { ...result, summary: { created: result.created.length, enrolled: result.enrolled.length, skipped: result.skipped.length } };
}

module.exports = {
  listEnrollments,
  assignStudent,
  revokeStudent,
  importStudents,
  parseCsv,
  rowsFromCsv,
  upsertActiveEnrollment,
  clearLineScopeForCourse,
  regenerateJoinCode,
  disableJoinCode,
  joinByCode,
  resetJoinThrottle,
  MAX_IMPORT_ROWS,
};
