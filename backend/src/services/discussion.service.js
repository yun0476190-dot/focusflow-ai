'use strict';

/**
 * Course discussion board ("討論區"): students and the teacher post threads and replies that
 * everyone in the course reads, unlike 問老師 (student -> teacher only). A thread can point
 * at the lecture moment it is about. The teacher is notified of new threads, a thread's author
 * of replies; the teacher (or an admin) pins and removes posts, authors remove their own.
 */
const { DiscussionThread, DiscussionReply } = require('../models/discussion.models');
const Notification = require('../models/notification.model');
const User = require('../models/user.model');
const { NOTIFICATION_SOURCES, ROLES } = require('../constants/enums');
const { badRequest, forbidden, notFound, tooMany } = require('../utils/appError');
const { assertObjectId, sameId } = require('../utils/objectId');
const { truncate } = require('../utils/textEncoding');
const { startOfTaipeiDay } = require('../utils/time');
const { loadCourse, loadAccessibleCourse, loadCourseVideo, assertCanAccessCourse, canManageCourse } = require('./courseAccess.service');

const MAX_TITLE = 120;
const MAX_BODY = 4000;
const DAILY_THREADS = 20;
const DAILY_REPLIES = 100;
const PAGE_SIZE = 30;

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function authorsOf(ids) {
  const users = await User.find({ _id: { $in: [...new Set(ids.map(String))] } }).select('name role').lean();
  return new Map(users.map((u) => [String(u._id), u]));
}

function presentAuthor(author, course) {
  if (!author) return { id: null, name: '（已刪除的帳號）', role: null, isTeacher: false };
  const isTeacher = author.role === ROLES.ADMIN || sameId(author._id, course.teacherId);
  return { id: String(author._id), name: author.name, role: author.role, isTeacher };
}

function presentThread(thread, { author, course, viewer, full = false }) {
  const mine = sameId(thread.authorId, viewer._id);
  return {
    id: String(thread._id),
    courseId: String(thread.courseId),
    title: thread.title,
    ...(full ? { body: thread.body } : { preview: truncate(thread.body.replace(/\s+/g, ' '), 140) }),
    author: presentAuthor(author, course),
    mine,
    canDelete: mine || canManageCourse(viewer, course),
    video: thread.videoId ? { id: String(thread.videoId), title: thread.videoTitle || '', atSec: thread.atSec ?? null } : null,
    pinned: Boolean(thread.pinned),
    replyCount: thread.replyCount || 0,
    teacherReplied: Boolean(thread.teacherReplied),
    lastActivityAt: thread.lastActivityAt,
    createdAt: thread.createdAt,
  };
}

function readTitle(value) {
  const title = String(value ?? '').trim();
  if (!title) throw badRequest('VALIDATION_ERROR', '請輸入標題');
  if (title.length > MAX_TITLE) throw badRequest('VALIDATION_ERROR', `標題不可超過 ${MAX_TITLE} 字`);
  return title;
}

function readBody(value) {
  const body = String(value ?? '').trim();
  if (!body) throw badRequest('VALIDATION_ERROR', '請輸入內容');
  if (body.length > MAX_BODY) throw badRequest('VALIDATION_ERROR', `內容不可超過 ${MAX_BODY} 字`);
  return body;
}

/** Where a notification about a thread opens: teachers read the board on the study page. */
function threadLink(course, threadId, recipient) {
  const staff = recipient.role !== ROLES.STUDENT;
  return `/courses/${course._id}?${staff ? 'view=study&' : ''}tab=discuss&thread=${threadId}`;
}

async function loadThreadFor(user, threadId) {
  const thread = await DiscussionThread.findById(assertObjectId(String(threadId), 'threadId'));
  if (!thread) throw notFound('THREAD_NOT_FOUND', '找不到這則討論');
  const course = await loadCourse(thread.courseId);
  await assertCanAccessCourse(user, course);
  return { thread, course };
}

/* ------------------------------------------------------------------ read */

async function listThreads(user, courseId, { q, videoId, page } = {}) {
  const course = await loadAccessibleCourse(user, courseId);
  const filter = { courseId: course._id };
  if (videoId) filter.videoId = assertObjectId(String(videoId), 'videoId');
  const text = String(q ?? '').trim().slice(0, 50);
  if (text) {
    const pattern = new RegExp(escapeRegex(text), 'i');
    filter.$or = [{ title: pattern }, { body: pattern }];
  }
  const pageNo = Math.max(1, Number.parseInt(page, 10) || 1);
  const [threads, total] = await Promise.all([
    DiscussionThread.find(filter)
      .sort({ pinned: -1, lastActivityAt: -1, _id: -1 })
      .skip((pageNo - 1) * PAGE_SIZE)
      .limit(PAGE_SIZE)
      .lean(),
    DiscussionThread.countDocuments(filter),
  ]);
  const authors = await authorsOf(threads.map((t) => t.authorId));
  return {
    items: threads.map((t) => presentThread(t, { author: authors.get(String(t.authorId)), course, viewer: user })),
    page: pageNo,
    pageSize: PAGE_SIZE,
    total,
    canModerate: canManageCourse(user, course),
  };
}

async function getThread(user, threadId) {
  const { thread, course } = await loadThreadFor(user, threadId);
  const replies = await DiscussionReply.find({ threadId: thread._id }).sort({ createdAt: 1, _id: 1 }).limit(1000).lean();
  const authors = await authorsOf([thread.authorId, ...replies.map((r) => r.authorId)]);
  const moderator = canManageCourse(user, course);
  return {
    ...presentThread(thread, { author: authors.get(String(thread.authorId)), course, viewer: user, full: true }),
    canModerate: moderator,
    replies: replies.map((r) => ({
      id: String(r._id),
      body: r.body,
      author: presentAuthor(authors.get(String(r.authorId)), course),
      mine: sameId(r.authorId, user._id),
      canDelete: moderator || sameId(r.authorId, user._id),
      createdAt: r.createdAt,
    })),
  };
}

/* ------------------------------------------------------------------ write */

async function createThread(user, courseId, body = {}) {
  const course = await loadAccessibleCourse(user, courseId);
  const title = readTitle(body.title);
  const text = readBody(body.body);
  const today = await DiscussionThread.countDocuments({ authorId: user._id, createdAt: { $gte: startOfTaipeiDay() } });
  if (today >= DAILY_THREADS) throw tooMany('DISCUSSION_DAILY_LIMIT', `每天最多發起 ${DAILY_THREADS} 則討論`);
  let video = null;
  let atSec = null;
  if (body.videoId) {
    video = await loadCourseVideo(course, body.videoId);
    const time = Number(body.atSec);
    atSec = Number.isFinite(time) && time >= 0 ? Math.floor(time) : null;
  }
  const now = new Date();
  const thread = await DiscussionThread.create({
    courseId: course._id,
    authorId: user._id,
    title,
    body: text,
    videoId: video ? video._id : null,
    videoTitle: video ? video.title : '',
    atSec,
    lastActivityAt: now,
  });
  if (!sameId(course.teacherId, user._id)) {
    const teacher = await User.findOne({ _id: course.teacherId, isActive: true }).select('role').lean();
    if (teacher) {
      await Notification.create({
        recipientId: teacher._id,
        source: NOTIFICATION_SOURCES.DISCUSSION_THREAD,
        title: truncate(`【${course.title}】新討論：${title}`, 120),
        content: truncate(`${user.name}：${text}`, 300),
        createdBy: user._id,
        courseIds: [course._id],
        link: threadLink(course, thread._id, teacher),
        dedupeKey: `discussion-thread:${thread._id}`,
      });
    }
  }
  return getThread(user, thread._id);
}

async function createReply(user, threadId, body = {}) {
  const { thread, course } = await loadThreadFor(user, threadId);
  const text = readBody(body.body);
  const today = await DiscussionReply.countDocuments({ authorId: user._id, createdAt: { $gte: startOfTaipeiDay() } });
  if (today >= DAILY_REPLIES) throw tooMany('DISCUSSION_DAILY_LIMIT', `每天最多回覆 ${DAILY_REPLIES} 則`);
  const reply = await DiscussionReply.create({ threadId: thread._id, courseId: course._id, authorId: user._id, body: text });
  const fromTeacher = canManageCourse(user, course);
  await DiscussionThread.updateOne(
    { _id: thread._id },
    { $inc: { replyCount: 1 }, $set: { lastActivityAt: reply.createdAt, ...(fromTeacher ? { teacherReplied: true } : {}) } },
  );
  if (!sameId(thread.authorId, user._id)) {
    const author = await User.findOne({ _id: thread.authorId, isActive: true }).select('role').lean();
    if (author) {
      await Notification.create({
        recipientId: author._id,
        source: NOTIFICATION_SOURCES.DISCUSSION_REPLY,
        title: truncate(`${fromTeacher ? '老師' : user.name}回覆了你的討論「${thread.title}」`, 120),
        content: truncate(text, 300),
        createdBy: user._id,
        courseIds: [course._id],
        link: threadLink(course, thread._id, author),
        dedupeKey: `discussion-reply:${reply._id}`,
      });
    }
  }
  return getThread(user, thread._id);
}

async function deleteThread(user, threadId) {
  const { thread, course } = await loadThreadFor(user, threadId);
  if (!sameId(thread.authorId, user._id) && !canManageCourse(user, course)) throw forbidden('DISCUSSION_DELETE_DENIED', '只能刪除自己的討論');
  const replies = await DiscussionReply.find({ threadId: thread._id }).select('_id').lean();
  await Promise.all([
    DiscussionReply.deleteMany({ threadId: thread._id }),
    Notification.deleteMany({ dedupeKey: { $in: [`discussion-thread:${thread._id}`, ...replies.map((r) => `discussion-reply:${r._id}`)] } }),
  ]);
  await DiscussionThread.deleteOne({ _id: thread._id });
  return { id: String(thread._id), deleted: true };
}

async function deleteReply(user, threadId, replyId) {
  const { thread, course } = await loadThreadFor(user, threadId);
  const reply = await DiscussionReply.findOne({ _id: assertObjectId(String(replyId), 'replyId'), threadId: thread._id });
  if (!reply) throw notFound('REPLY_NOT_FOUND', '找不到這則回覆');
  if (!sameId(reply.authorId, user._id) && !canManageCourse(user, course)) throw forbidden('DISCUSSION_DELETE_DENIED', '只能刪除自己的回覆');
  await DiscussionReply.deleteOne({ _id: reply._id });
  await Notification.deleteMany({ dedupeKey: `discussion-reply:${reply._id}` });
  await DiscussionThread.updateOne({ _id: thread._id, replyCount: { $gt: 0 } }, { $inc: { replyCount: -1 } });
  return getThread(user, thread._id);
}

async function pinThread(user, threadId, body = {}) {
  const { thread, course } = await loadThreadFor(user, threadId);
  if (!canManageCourse(user, course)) throw forbidden('DISCUSSION_PIN_DENIED', '只有課程教師可以置頂');
  thread.pinned = Boolean(body.pinned);
  await thread.save();
  return getThread(user, thread._id);
}

/** Course deletion: the board and its notifications go with the course. */
async function purgeCourseDiscussions(courseId) {
  const [threads, replies] = await Promise.all([
    DiscussionThread.find({ courseId }).select('_id').lean(),
    DiscussionReply.find({ courseId }).select('_id').lean(),
  ]);
  const keys = [...threads.map((t) => `discussion-thread:${t._id}`), ...replies.map((r) => `discussion-reply:${r._id}`)];
  if (keys.length) await Notification.deleteMany({ dedupeKey: { $in: keys } });
  await DiscussionReply.deleteMany({ courseId });
  const { deletedCount } = await DiscussionThread.deleteMany({ courseId });
  return deletedCount;
}

module.exports = { listThreads, getThread, createThread, createReply, deleteThread, deleteReply, pinThread, purgeCourseDiscussions };
