'use strict';

const Course = require('../models/course.model');
const Enrollment = require('../models/enrollment.model');
const { ROLES, COURSE_STATUSES, ENROLLMENT_STATUSES } = require('../constants/enums');
const { forbidden, notFound } = require('../utils/appError');
const { assertObjectId, sameId } = require('../utils/objectId');

const isAdmin = (user) => Boolean(user) && user.role === ROLES.ADMIN;
const isTeacher = (user) => Boolean(user) && user.role === ROLES.TEACHER;
const isStudent = (user) => Boolean(user) && user.role === ROLES.STUDENT;
const isCourseOwner = (user, course) => Boolean(user && course) && sameId(course.teacherId, user.id || user._id);

async function loadCourse(courseId) {
  const id = assertObjectId(courseId, 'courseId');
  const course = await Course.findById(id);
  if (!course) throw notFound('COURSE_NOT_FOUND', '找不到課程');
  return course;
}

function findActiveEnrollment(studentId, courseId) {
  return Enrollment.findOne({ studentId, courseId, status: ENROLLMENT_STATUSES.ACTIVE });
}

/** Student content access = active enrollment AND a published course (FR-07). */
async function canAccessCourse(user, course) {
  if (!user || !course) return false;
  if (isAdmin(user)) return true;
  if (isTeacher(user)) return isCourseOwner(user, course);
  if (!isStudent(user)) return false;
  if (course.status !== COURSE_STATUSES.PUBLISHED) return false;
  return Boolean(await findActiveEnrollment(user.id || user._id, course._id));
}

async function assertCanAccessCourse(user, course) {
  if (!(await canAccessCourse(user, course))) {
    throw forbidden('COURSE_ACCESS_DENIED', '沒有此課程的存取權限');
  }
}

function canManageCourse(user, course) {
  return isAdmin(user) || (isTeacher(user) && isCourseOwner(user, course));
}

function assertCanManageCourse(user, course) {
  if (!canManageCourse(user, course)) throw forbidden('COURSE_MANAGE_DENIED', '只有課程教師或管理員可以管理此課程');
}

/** A course plus the access check every course page feature starts with. */
async function loadAccessibleCourse(user, courseId) {
  const course = await loadCourse(courseId);
  if (course.deletedAt) throw notFound('COURSE_NOT_FOUND', '找不到課程');
  await assertCanAccessCourse(user, course);
  return course;
}

/** A live video of this course: its own or one mounted into it. */
async function loadCourseVideo(course, videoId) {
  const Video = require('../models/video.model');
  const id = assertObjectId(String(videoId), 'videoId');
  const video = await Video.findOne({ _id: id, deletedAt: null });
  const inCourse = video && (sameId(video.courseId, course._id) || (course.videoIds || []).some((v) => sameId(v, id)));
  if (!inCourse) throw notFound('VIDEO_NOT_IN_COURSE', '這支影片不在此課程中');
  return video;
}

/** Course ids a student may read: active enrollments of published courses. */
async function listAccessibleCourseIdsForStudent(studentId) {
  const enrollments = await Enrollment.find({ studentId, status: ENROLLMENT_STATUSES.ACTIVE }).select('courseId').lean();
  if (!enrollments.length) return [];
  const courses = await Course.find({
    _id: { $in: enrollments.map((e) => e.courseId) },
    status: COURSE_STATUSES.PUBLISHED,
  })
    .select('_id')
    .lean();
  return courses.map((c) => c._id);
}

module.exports = {
  isAdmin,
  isTeacher,
  isStudent,
  isCourseOwner,
  loadCourse,
  findActiveEnrollment,
  canAccessCourse,
  assertCanAccessCourse,
  canManageCourse,
  assertCanManageCourse,
  loadAccessibleCourse,
  loadCourseVideo,
  listAccessibleCourseIdsForStudent,
};
