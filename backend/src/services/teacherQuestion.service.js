'use strict';

/**
 * "問老師": a student asks the course teacher, either by forwarding one AI answer's question
 * (usually one the AI could not answer) or directly on the course page. Direct questions do
 * not use the daily AI questions, so a student who has used them up can still ask. The reply
 * notifies the student, shows under the AI answer (forwarded) and on the course page's 問老師
 * tab (all), and can be saved as a teacher-certified answer that the AI then gives to the same
 * or a similar question (faqCache.certifyAnswer).
 */
const TeacherQuestion = require('../models/teacherQuestion.model');
const Video = require('../models/video.model');
const Message = require('../models/message.model');
const Conversation = require('../models/conversation.model');
const Question = require('../models/question.model');
const Notification = require('../models/notification.model');
const User = require('../models/user.model');
const { ROLES, TEACHER_QUESTION_STATUSES, NOTIFICATION_SOURCES, QUESTION_STATUSES } = require('../constants/enums');
const { badRequest, conflict, forbidden, notFound, tooMany } = require('../utils/appError');
const { assertObjectId, sameId } = require('../utils/objectId');
const { truncate } = require('../utils/textEncoding');
const { startOfTaipeiDay } = require('../utils/time');
const logger = require('../utils/logger');
const { loadCourse, assertCanAccessCourse, assertCanManageCourse, isAdmin } = require('./courseAccess.service');
const faqCache = require('./faqCache.service');

const MAX_NOTE = 500;
const MAX_ANSWER = 4000;
/** A question asked directly (forwarded ones keep the AI question, at most 2000). */
const MAX_DIRECT_QUESTION = 1000;
/** Questions to the teacher (forwarded + direct) per student per Taipei day: real use, not spam. */
const DAILY_LIMIT = 10;

function present(tq, { student = null, viewer = null } = {}) {
  const hideName = tq.anonymous && !(viewer && (isAdmin(viewer) || sameId(viewer._id, tq.studentId)));
  return {
    id: String(tq._id),
    courseId: String(tq.courseId),
    question: tq.question,
    aiAnswer: tq.aiAnswer,
    aiAnswerSource: tq.aiAnswerSource || null,
    aiAnswered: Boolean(tq.aiAnswered),
    note: tq.note || '',
    anonymous: Boolean(tq.anonymous),
    student: hideName || !student ? null : { id: String(student._id), name: student.name, email: student.email },
    status: tq.status,
    answer: tq.answer || '',
    answeredAt: tq.answeredAt || null,
    certified: Boolean(tq.faqId),
    // 'assistant': forwarded from an AI answer; 'direct': asked on the course page.
    origin: tq.messageId || tq.questionId ? 'assistant' : 'direct',
    video: tq.videoId ? { id: String(tq.videoId), title: tq.videoTitle || '', atSec: tq.atSec ?? null } : null,
    messageId: tq.messageId ? String(tq.messageId) : null,
    conversationId: tq.conversationId ? String(tq.conversationId) : null,
    createdAt: tq.createdAt,
  };
}

/** The student's question and the AI answer behind a conversation message or a question id. */
async function resolveSource(user, { messageId, questionId }) {
  if (messageId) {
    const message = await Message.findById(assertObjectId(messageId, 'messageId')).lean();
    const conversation = message && (await Conversation.findById(message.conversationId).lean());
    if (!message || !conversation || !sameId(conversation.userId, user._id) || message.role !== 'assistant') {
      throw notFound('MESSAGE_NOT_FOUND', '找不到這則回答');
    }
    if (message.status !== 'completed') throw badRequest('MESSAGE_NOT_ANSWERED', '這則回答還沒完成，無法轉給老師');
    const asked = message.replyToMessageId ? await Message.findById(message.replyToMessageId).lean() : null;
    if (!asked) throw notFound('MESSAGE_NOT_FOUND', '找不到這則回答對應的問題');
    return {
      courseId: conversation.courseId,
      question: asked.content,
      aiAnswer: message.content,
      aiAnswerSource: message.answerSource || null,
      aiAnswered: message.answerStatus === QUESTION_STATUSES.ANSWERED,
      questionId: message.runtime?.questionId || null,
      conversationId: conversation._id,
      messageId: message._id,
    };
  }
  if (questionId) {
    const q = await Question.findById(assertObjectId(questionId, 'questionId')).lean();
    if (!q || !sameId(q.userId, user._id) || q.status === QUESTION_STATUSES.FAILED) throw notFound('QUESTION_NOT_FOUND', '找不到這個提問');
    return {
      courseId: q.courseId,
      question: q.question,
      aiAnswer: q.answer,
      aiAnswerSource: q.answerSource || null,
      aiAnswered: q.status === QUESTION_STATUSES.ANSWERED,
      questionId: q._id,
      conversationId: null,
      messageId: null,
    };
  }
  throw badRequest('VALIDATION_ERROR', '請指定要轉給老師的回答（messageId 或 questionId）');
}

/** A question typed on the course page (no AI answer behind it). */
function directSource(body) {
  if (!body.courseId) throw badRequest('VALIDATION_ERROR', '請指定課程（courseId）');
  const question = String(body.question ?? '').replace(/\r\n?/g, '\n').trim();
  if (!question) throw badRequest('VALIDATION_ERROR', '請輸入想問老師的問題');
  if ([...question].length > MAX_DIRECT_QUESTION) throw badRequest('VALIDATION_ERROR', `問題不可超過 ${MAX_DIRECT_QUESTION} 字`);
  return { courseId: String(body.courseId), question, aiAnswer: '', aiAnswerSource: null, aiAnswered: false, questionId: null, conversationId: null, messageId: null };
}

/** The lecture (and second) a direct question points at; it must be one of the course's videos. */
async function videoContext(course, body) {
  if (!body.videoId) return {};
  const video = await Video.findOne({ _id: assertObjectId(body.videoId, 'videoId'), deletedAt: null }).select('courseId title').lean();
  const inCourse = video && (sameId(video.courseId, course._id) || (course.videoIds || []).some((id) => sameId(id, video._id)));
  if (!inCourse) throw badRequest('VIDEO_NOT_IN_COURSE', '這支影片不屬於這門課');
  const at = Number(body.atSec);
  return { videoId: video._id, videoTitle: truncate(video.title, 200), atSec: body.atSec !== undefined && body.atSec !== null && Number.isFinite(at) && at >= 0 ? Math.floor(at) : null };
}

async function notify(doc) {
  try {
    await Notification.create(doc);
  } catch (error) {
    if (error.code !== 11000) logger.warn('teacher_question_notify_failed', { error: error.message });
  }
}

/**
 * body: { messageId | questionId, note?, anonymous? } forwards an AI answer;
 *       { courseId, question, videoId?, atSec?, anonymous? } asks directly.
 */
async function askTeacher(user, body = {}) {
  if (user.role !== ROLES.STUDENT) throw forbidden('STUDENT_ONLY', '只有學生可以把問題轉給老師');
  const direct = !body.messageId && !body.questionId;
  const source = direct ? directSource(body) : await resolveSource(user, body);
  const course = await loadCourse(String(source.courseId));
  await assertCanAccessCourse(user, course);
  const note = String(body.note ?? '').trim();
  if ([...note].length > MAX_NOTE) throw badRequest('VALIDATION_ERROR', `補充說明不可超過 ${MAX_NOTE} 字`);
  const video = direct ? await videoContext(course, body) : {};
  // Forwarded: one per answer. Direct: not the same question again while it is waiting.
  const duplicate = await TeacherQuestion.exists(
    direct
      ? { studentId: user._id, courseId: course._id, question: source.question, status: TEACHER_QUESTION_STATUSES.OPEN, messageId: null, questionId: null }
      : source.messageId
        ? { messageId: source.messageId }
        : { questionId: source.questionId },
  );
  if (duplicate) throw conflict('ALREADY_ASKED_TEACHER', direct ? '這個問題已經問過老師，還在等待回覆' : '這個問題已經轉給老師了');
  const today = await TeacherQuestion.countDocuments({ studentId: user._id, createdAt: { $gte: startOfTaipeiDay() } });
  if (today >= DAILY_LIMIT) throw tooMany('TEACHER_QUESTION_LIMIT', `每天最多問老師 ${DAILY_LIMIT} 個問題`);

  const tq = await TeacherQuestion.create({
    ...source,
    ...video,
    question: truncate(source.question, 2000),
    aiAnswer: truncate(source.aiAnswer, 4000),
    studentId: user._id,
    note,
    anonymous: body.anonymous === true,
  });
  await notify({
    recipientId: course.teacherId,
    source: NOTIFICATION_SOURCES.STUDENT_QUESTION,
    title: `學生提問：${truncate(course.title, 80)}`,
    content: truncate(`${tq.anonymous ? '匿名同學' : user.name || '學生'}：${tq.question}`, 400),
    courseIds: [course._id],
    dedupeKey: `teacher_question:${tq._id}`,
  });
  return present(tq.toObject(), { student: user, viewer: user });
}

async function listMine(user, { courseId } = {}) {
  const filter = { studentId: user._id };
  if (courseId) filter.courseId = assertObjectId(courseId, 'courseId');
  const docs = await TeacherQuestion.find(filter).sort({ createdAt: -1 }).limit(100).lean();
  return docs.map((tq) => present(tq, { student: user, viewer: user }));
}

async function listCourse(user, courseId, { status } = {}) {
  const course = await loadCourse(courseId);
  assertCanManageCourse(user, course);
  const filter = { courseId: course._id };
  if (status) {
    if (!Object.values(TEACHER_QUESTION_STATUSES).includes(status)) throw badRequest('VALIDATION_ERROR', '狀態不正確');
    filter.status = status;
  }
  const [docs, open] = await Promise.all([
    TeacherQuestion.find(filter).sort({ status: -1, createdAt: -1 }).limit(200).lean(),
    TeacherQuestion.countDocuments({ courseId: course._id, status: TEACHER_QUESTION_STATUSES.OPEN }),
  ]);
  const students = await User.find({ _id: { $in: docs.map((d) => d.studentId) } }).select('name email').lean();
  const byId = new Map(students.map((s) => [String(s._id), s]));
  return { open, items: docs.map((tq) => present(tq, { student: byId.get(String(tq.studentId)), viewer: user })) };
}

async function loadManaged(user, id) {
  const tq = await TeacherQuestion.findById(assertObjectId(id, 'teacherQuestionId'));
  if (!tq) throw notFound('TEACHER_QUESTION_NOT_FOUND', '找不到這個學生提問');
  const course = await loadCourse(String(tq.courseId));
  assertCanManageCourse(user, course);
  return { tq, course };
}

/** Teacher reply. certify=true also stores it as a certified answer for this question. */
async function answer(user, id, body = {}) {
  const { tq, course } = await loadManaged(user, id);
  const text = String(body.answer ?? '').replace(/\r\n?/g, '\n').trim();
  if (!text) throw badRequest('VALIDATION_ERROR', '請輸入回覆內容');
  if ([...text].length > MAX_ANSWER) throw badRequest('VALIDATION_ERROR', `回覆不可超過 ${MAX_ANSWER} 字`);
  const firstReply = tq.status !== TEACHER_QUESTION_STATUSES.ANSWERED;
  tq.answer = text;
  tq.status = TEACHER_QUESTION_STATUSES.ANSWERED;
  tq.answeredBy = user._id;
  tq.answeredAt = new Date();
  tq.closedAt = null;
  if (body.certify === true) {
    const faq = await faqCache.certifyAnswer({ courseId: course._id, question: tq.question, answer: text, user, teacherQuestionId: tq._id });
    tq.faqId = faq._id;
  }
  await tq.save();
  if (firstReply) {
    await notify({
      recipientId: tq.studentId,
      source: NOTIFICATION_SOURCES.TEACHER_REPLY,
      title: `老師回覆了你的問題（${truncate(course.title, 60)}）`,
      content: truncate(`${tq.question}\n—\n${text}`, 600),
      createdBy: user._id,
      courseIds: [course._id],
      dedupeKey: `teacher_reply:${tq._id}`,
    });
  }
  const student = await User.findById(tq.studentId).select('name email').lean();
  return present(tq.toObject(), { student, viewer: user });
}

/** No reply needed (duplicate, already covered in class...). The student is not notified. */
async function close(user, id) {
  const { tq } = await loadManaged(user, id);
  if (tq.status === TEACHER_QUESTION_STATUSES.ANSWERED) throw conflict('TEACHER_QUESTION_ANSWERED', '這個問題已經回覆過了');
  tq.status = TEACHER_QUESTION_STATUSES.CLOSED;
  tq.closedAt = new Date();
  await tq.save();
  const student = await User.findById(tq.studentId).select('name email').lean();
  return present(tq.toObject(), { student, viewer: user });
}

/** messageId -> { id, status, answer, answeredAt } for the messages of one conversation. */
async function forMessages(messageIds) {
  if (!messageIds.length) return new Map();
  const docs = await TeacherQuestion.find({ messageId: { $in: messageIds } }).select('messageId status answer answeredAt').lean();
  return new Map(docs.map((d) => [String(d.messageId), { id: String(d._id), status: d.status, answer: d.answer || '', answeredAt: d.answeredAt || null }]));
}

async function purgeCourseTeacherQuestions(courseId) {
  const { deletedCount } = await TeacherQuestion.deleteMany({ courseId });
  return deletedCount;
}

module.exports = { askTeacher, listMine, listCourse, answer, close, forMessages, purgeCourseTeacherQuestions, DAILY_LIMIT };
