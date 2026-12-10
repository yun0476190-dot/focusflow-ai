'use strict';

const Announcement = require('../models/announcement.model');
const Notification = require('../models/notification.model');
const Enrollment = require('../models/enrollment.model');
const User = require('../models/user.model');
const { COURSE_STATUSES, ENROLLMENT_STATUSES, NOTIFICATION_SOURCES } = require('../constants/enums');
const { badRequest, conflict, notFound } = require('../utils/appError');
const { assertObjectId } = require('../utils/objectId');
const { loadCourse, assertCanAccessCourse, assertCanManageCourse } = require('./courseAccess.service');

const MAX_TITLE = 120;
const MAX_CONTENT = 2000;

function presentAnnouncement(a, author) {
  return {
    id: String(a._id),
    courseId: String(a.courseId),
    title: a.title,
    content: a.content,
    urgent: Boolean(a.urgent),
    recipientCount: a.recipientCount || 0,
    author: author ? { id: String(author._id), name: author.name } : null,
    createdAt: a.createdAt,
  };
}

async function listAnnouncements(user, courseId) {
  const course = await loadCourse(courseId);
  if (course.deletedAt) throw notFound('COURSE_NOT_FOUND', '找不到課程');
  await assertCanAccessCourse(user, course);
  const items = await Announcement.find({ courseId: course._id }).sort({ createdAt: -1, _id: -1 }).limit(50).lean();
  const authors = await User.find({ _id: { $in: items.map((a) => a.authorId) } }).select('name').lean();
  const authorBy = new Map(authors.map((a) => [String(a._id), a]));
  return items.map((a) => presentAnnouncement(a, authorBy.get(String(a.authorId))));
}

/**
 * Posts an announcement to one course and notifies its active students (the bell). Only a
 * published course: students cannot open a draft, so the notification would lead nowhere.
 */
async function createAnnouncement(user, courseId, body = {}) {
  const course = await loadCourse(courseId);
  assertCanManageCourse(user, course);
  if (course.status !== COURSE_STATUSES.PUBLISHED) {
    throw conflict('COURSE_NOT_PUBLISHED', '課程尚未發布，學生看不到公告。請先在「設定」中發布課程');
  }
  const title = String(body.title ?? '').trim();
  const content = String(body.content ?? '').trim();
  if (!title || !content) throw badRequest('VALIDATION_ERROR', '公告標題與內容皆為必填');
  if (title.length > MAX_TITLE) throw badRequest('VALIDATION_ERROR', `公告標題不可超過 ${MAX_TITLE} 字`);
  if (content.length > MAX_CONTENT) throw badRequest('VALIDATION_ERROR', `公告內容不可超過 ${MAX_CONTENT} 字`);

  const announcement = await Announcement.create({ courseId: course._id, authorId: user._id, title, content, urgent: Boolean(body.urgent) });
  const enrollments = await Enrollment.find({ courseId: course._id, status: ENROLLMENT_STATUSES.ACTIVE }).select('studentId').lean();
  const students = await User.find({ _id: { $in: enrollments.map((e) => e.studentId) }, isActive: true }).select('_id').lean();
  if (students.length) {
    await Notification.insertMany(
      students.map((s) => ({
        recipientId: s._id,
        source: NOTIFICATION_SOURCES.COURSE_ANNOUNCEMENT,
        title: `【${course.title}】${title}`.slice(0, MAX_TITLE),
        content,
        urgent: Boolean(body.urgent),
        createdBy: user._id,
        courseIds: [course._id],
        dedupeKey: `announcement:${announcement._id}`,
      })),
      { ordered: false },
    );
  }
  announcement.recipientCount = students.length;
  await announcement.save();
  return presentAnnouncement(announcement, user);
}

/** Withdraws an announcement together with the notifications it sent. */
async function deleteAnnouncement(user, courseId, announcementId) {
  const course = await loadCourse(courseId);
  assertCanManageCourse(user, course);
  const id = assertObjectId(announcementId, 'announcementId');
  const announcement = await Announcement.findOneAndDelete({ _id: id, courseId: course._id });
  if (!announcement) throw notFound('ANNOUNCEMENT_NOT_FOUND', '找不到公告');
  const { deletedCount } = await Notification.deleteMany({ dedupeKey: `announcement:${announcement._id}` });
  return { id: String(announcement._id), deleted: true, notificationsDeleted: deletedCount };
}

/** Course deletion: announcements and their notifications go with the course. */
async function purgeCourseAnnouncements(courseId) {
  const items = await Announcement.find({ courseId }).select('_id').lean();
  if (!items.length) return 0;
  await Notification.deleteMany({ dedupeKey: { $in: items.map((a) => `announcement:${a._id}`) } });
  const { deletedCount } = await Announcement.deleteMany({ courseId });
  return deletedCount;
}

module.exports = { listAnnouncements, createAnnouncement, deleteAnnouncement, purgeCourseAnnouncements };
