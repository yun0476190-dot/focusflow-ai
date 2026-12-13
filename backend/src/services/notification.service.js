'use strict';

const Notification = require('../models/notification.model');
const Enrollment = require('../models/enrollment.model');
const Course = require('../models/course.model');
const User = require('../models/user.model');
const { ROLES, NOTIFICATION_SOURCES, ENROLLMENT_STATUSES, COURSE_STATUSES } = require('../constants/enums');
const { badRequest, notFound } = require('../utils/appError');
const { assertObjectId } = require('../utils/objectId');
const { encodeCursor, decodeCursor, beforeCursorFilter, clampLimit } = require('../utils/cursor');

function presentNotification(n) {
  return {
    id: String(n._id),
    source: n.source,
    title: n.title,
    content: n.content,
    urgent: n.urgent,
    readAt: n.readAt,
    createdAt: n.createdAt,
    courseIds: (n.courseIds || []).map(String),
    videoId: n.videoId ? String(n.videoId) : null,
    scriptId: n.scriptId ? String(n.scriptId) : null,
    link: n.link || null,
  };
}

async function listNotifications(user, { cursor, limit, unreadOnly } = {}) {
  const pageSize = clampLimit(limit, 20, 50);
  const decoded = decodeCursor(cursor, 'VALIDATION_ERROR');
  const filter = { recipientId: user._id, ...beforeCursorFilter(decoded, 'createdAt') };
  if (unreadOnly === true || unreadOnly === 'true') filter.readAt = null;
  const items = await Notification.find(filter).sort({ createdAt: -1, _id: -1 }).limit(pageSize + 1).lean();
  const hasMore = items.length > pageSize;
  const page = hasMore ? items.slice(0, pageSize) : items;
  const last = page[page.length - 1];
  const unreadCount = await Notification.countDocuments({ recipientId: user._id, readAt: null });
  return {
    items: page.map(presentNotification),
    nextCursor: hasMore && last ? encodeCursor(last.createdAt, last._id) : null,
    unreadCount,
  };
}

async function markNotificationRead(user, notificationId) {
  const id = assertObjectId(notificationId, 'notificationId');
  const notification = await Notification.findOne({ _id: id, recipientId: user._id });
  if (!notification) throw notFound('NOTIFICATION_NOT_FOUND', '找不到通知');
  if (!notification.readAt) {
    notification.readAt = new Date();
    await notification.save();
  }
  return presentNotification(notification);
}

async function markAllNotificationsRead(user) {
  const { modifiedCount } = await Notification.updateMany(
    { recipientId: user._id, readAt: null },
    { $set: { readAt: new Date() } },
  );
  return { updated: modifiedCount };
}

async function insertIgnoringDuplicates(docs) {
  if (!docs.length) return 0;
  try {
    const inserted = await Notification.insertMany(docs, { ordered: false });
    return inserted.length;
  } catch (error) {
    // Duplicate dedupeKeys (webhook re-sends) are expected; anything else is real.
    if (error && (error.code === 11000 || (error.writeErrors || []).every((e) => (e.code || e.err?.code) === 11000))) {
      return error.insertedDocs ? error.insertedDocs.length : (error.result?.insertedCount ?? 0);
    }
    throw error;
  }
}

/** System announcement to every active student (FR-18). */
async function broadcastSystemNotification(admin, { title, content, urgent = false }) {
  const trimmedTitle = String(title || '').trim();
  const trimmedContent = String(content || '').trim();
  if (!trimmedTitle || !trimmedContent) throw badRequest('VALIDATION_ERROR', '公告標題與內容皆為必填');
  if (trimmedTitle.length > 120 || trimmedContent.length > 2000) throw badRequest('VALIDATION_ERROR', '公告標題或內容過長');
  const students = await User.find({ role: ROLES.STUDENT, isActive: true }).select('_id').lean();
  const docs = students.map((s) => ({
    recipientId: s._id,
    source: NOTIFICATION_SOURCES.SYSTEM_MAINTENANCE,
    title: trimmedTitle,
    content: trimmedContent,
    urgent: Boolean(urgent),
    createdBy: admin._id,
  }));
  const sent = await insertIgnoringDuplicates(docs);
  return { recipients: sent };
}

/** Notifies students of published courses containing the video; deduped per video. */
async function fanoutVideoCompletedNotifications(video) {
  const courses = await Course.find({
    status: COURSE_STATUSES.PUBLISHED,
    $or: [{ _id: video.courseId }, { videoIds: video._id }],
  })
    .select('_id title')
    .lean();
  if (!courses.length) return 0;
  const enrollments = await Enrollment.find({
    courseId: { $in: courses.map((c) => c._id) },
    status: ENROLLMENT_STATUSES.ACTIVE,
  })
    .select('studentId courseId')
    .lean();
  const activeStudents = new Set(
    (await User.find({ _id: { $in: enrollments.map((e) => e.studentId) }, isActive: true }).select('_id').lean()).map((u) =>
      String(u._id),
    ),
  );
  const byStudent = new Map();
  for (const e of enrollments) {
    const key = String(e.studentId);
    if (!activeStudents.has(key)) continue;
    if (!byStudent.has(key)) byStudent.set(key, []);
    byStudent.get(key).push(e.courseId);
  }
  const titleOf = new Map(courses.map((c) => [String(c._id), c.title]));
  const docs = [...byStudent.entries()].map(([studentId, courseIds]) => ({
    recipientId: studentId,
    source: NOTIFICATION_SOURCES.VIDEO_COMPLETED,
    title: '新影片可以觀看與提問了',
    content: `「${video.title}」已完成處理（${courseIds.map((id) => titleOf.get(String(id))).join('、')}），現在可以觀看並向 AI 提問。`,
    urgent: false,
    courseIds,
    videoId: video._id,
    dedupeKey: `video_completed:${video._id}`,
  }));
  return insertIgnoringDuplicates(docs);
}

async function notifyShortAssetRejected({ script, asset, reasons, reviewer }) {
  const course = await Course.findById(asset.courseId).select('teacherId title').lean();
  const recipientId = script?.createdBy || course?.teacherId;
  if (!recipientId) return 0;
  const reasonText = (reasons || []).map((r) => r.note ? `${r.code}（${r.note}）` : r.code).join('、');
  return insertIgnoringDuplicates([
    {
      recipientId,
      source: NOTIFICATION_SOURCES.SHORT_ASSET_REJECTED,
      title: '短影片審核未通過',
      content: `「${asset.title}」第 ${asset.generationVersion} 版未通過審核：${reasonText || '未提供理由'}`,
      urgent: false,
      createdBy: reviewer ? reviewer._id : null,
      courseIds: [asset.courseId],
      scriptId: script ? script._id : null,
      dedupeKey: `short_asset_rejected:${asset._id}:${asset.generationVersion}`,
    },
  ]);
}

module.exports = {
  listNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  broadcastSystemNotification,
  fanoutVideoCompletedNotifications,
  notifyShortAssetRejected,
  presentNotification,
};
