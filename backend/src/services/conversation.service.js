'use strict';

const Conversation = require('../models/conversation.model');
const Message = require('../models/message.model');
const Question = require('../models/question.model');
const { MAX_RATING_COMMENT } = require('../models/answerRating.schema');
const { env } = require('../config/env');
const { QUESTION_SOURCES, ANSWER_RATINGS } = require('../constants/enums');
const { AppError, badRequest, conflict, notFound } = require('../utils/appError');
const { assertObjectId, sameId } = require('../utils/objectId');
const { truncate } = require('../utils/textEncoding');
const { loadCourse, assertCanAccessCourse } = require('./courseAccess.service');
const qa = require('./qa.service');
const teacherQuestions = require('./teacherQuestion.service');

const MAX_TITLE = 60;

function presentConversation(c) {
  return { id: String(c._id), courseId: String(c.courseId), title: c.title, createdAt: c.createdAt, updatedAt: c.updatedAt };
}

function presentMessage(m, teacherQuestion = null) {
  return {
    id: String(m._id),
    conversationId: String(m.conversationId),
    role: m.role,
    content: m.content,
    status: m.status,
    errorCode: m.errorCode || null,
    answerStatus: m.answerStatus || null,
    answerSource: m.answerSource || null,
    teacherQuestion,
    replyToMessageId: m.replyToMessageId ? String(m.replyToMessageId) : null,
    sources: (m.sources || []).map((s) => ({
      videoId: s.videoId,
      videoTitle: s.videoTitle,
      segmentId: s.segmentId,
      chunkId: s.chunkId,
      startSec: s.startSec,
      endSec: s.endSec,
      transcript: s.transcript,
      score: s.score,
      youtubeVideoId: s.youtubeVideoId,
      jumpUrl: s.jumpUrl,
    })),
    standaloneQuestion: m.standaloneQuestion || null,
    searchCorrections: m.runtime?.searchCorrections || [],
    codeRuns: m.runtime?.codeRuns || [],
    fromCache: m.runtime?.fromCache || null,
    relatedFaqs: m.runtime?.relatedFaqs || [],
    rating: m.rating?.value ? { value: m.rating.value, comment: m.rating.comment || '', ratedAt: m.rating.ratedAt } : null,
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
  };
}

async function loadOwnConversation(user, conversationId) {
  const id = assertObjectId(conversationId, 'conversationId');
  const conversation = await Conversation.findById(id);
  if (!conversation || !sameId(conversation.userId, user._id)) throw notFound('CONVERSATION_NOT_FOUND', '找不到對話');
  return conversation;
}

async function listConversations(user, courseId) {
  const course = await loadCourse(courseId);
  await assertCanAccessCourse(user, course);
  const items = await Conversation.find({ userId: user._id, courseId: course._id }).sort({ updatedAt: -1 }).limit(100).lean();
  return items.map(presentConversation);
}

function normalizeTitle(title) {
  const value = String(title ?? '').trim();
  if (!value) return null;
  if (value.length > MAX_TITLE) throw badRequest('VALIDATION_ERROR', `對話名稱不可超過 ${MAX_TITLE} 字`);
  return value;
}

async function createConversation(user, courseId, body = {}) {
  const course = await loadCourse(courseId);
  await assertCanAccessCourse(user, course);
  const conversation = await Conversation.create({
    userId: user._id,
    courseId: course._id,
    title: normalizeTitle(body.title) || Conversation.DEFAULT_TITLE,
  });
  return presentConversation(conversation);
}

async function renameConversation(user, conversationId, body = {}) {
  const conversation = await loadOwnConversation(user, conversationId);
  const title = normalizeTitle(body.title);
  if (!title) throw badRequest('VALIDATION_ERROR', '請輸入對話名稱');
  conversation.title = title;
  await conversation.save();
  return presentConversation(conversation);
}

async function deleteConversation(user, conversationId) {
  const conversation = await loadOwnConversation(user, conversationId);
  const { deletedCount } = await Message.deleteMany({ conversationId: conversation._id });
  await Conversation.deleteOne({ _id: conversation._id });
  return { id: String(conversation._id), deleted: true, messagesDeleted: deletedCount };
}

async function listMessages(user, conversationId) {
  const conversation = await loadOwnConversation(user, conversationId);
  const messages = await Message.find({ conversationId: conversation._id }).sort({ createdAt: 1, _id: 1 }).limit(500).lean();
  const forwarded = await teacherQuestions.forMessages(messages.filter((m) => m.role === 'assistant').map((m) => m._id));
  return { conversation: presentConversation(conversation), messages: messages.map((m) => presentMessage(m, forwarded.get(String(m._id)) || null)) };
}

/** Completed turns before `beforeDate`, oldest first, capped to MAX_CONVERSATION_TURNS. */
async function loadHistory(conversationId, beforeMessage = null) {
  const filter = { conversationId, status: 'completed' };
  if (beforeMessage) filter.createdAt = { $lt: beforeMessage.createdAt };
  const recent = await Message.find(filter)
    .sort({ createdAt: -1, _id: -1 })
    .limit(env.qa.maxConversationTurns * 2)
    .lean();
  return recent.reverse().map((m) => ({ role: m.role, content: m.content }));
}

function sourcesFromCitations(citations) {
  return (citations || []).map((c) => ({
    videoId: c.videoId,
    chunkId: c.chunkId,
    segmentId: c.segmentId,
    startSec: c.startSec,
    endSec: c.endSec,
    videoTitle: c.videoTitle,
    transcript: c.transcript,
    score: c.score,
    youtubeVideoId: c.youtubeVideoId,
    jumpUrl: c.jumpUrl,
  }));
}

/** Runs the QA flow for a pending assistant message and settles it (completed or failed). */
async function settleAssistantMessage({ user, conversation, assistant, question, history }) {
  try {
    const result = await qa.askQuestion({ user, courseId: conversation.courseId, question, source: QUESTION_SOURCES.API, history });
    assistant.content = result.answer;
    assistant.status = 'completed';
    assistant.errorCode = null;
    assistant.answerStatus = result.status;
    assistant.answerSource = result.answerSource || null;
    assistant.sources = sourcesFromCitations(result.citations);
    assistant.standaloneQuestion = result.standaloneQuestion;
    assistant.runtime = {
      questionId: result.questionId,
      fromCache: result.fromCache,
      searchCorrections: result.searchCorrections || [],
      codeRuns: result.codeRuns || [],
      relatedFaqs: result.relatedFaqs || [],
    };
    await assistant.save();
    return { assistant, quota: result.quota };
  } catch (error) {
    const known = error instanceof AppError;
    assistant.content = known ? error.message : 'AI 助教暫時無法回答，請稍後重試';
    assistant.status = 'failed';
    assistant.errorCode = known ? error.code : 'INTERNAL_ERROR';
    assistant.answerStatus = 'failed';
    assistant.sources = [];
    await assistant.save();
    return { assistant, quota: null };
  }
}

async function sendMessage(user, conversationId, body = {}) {
  const conversation = await loadOwnConversation(user, conversationId);
  // Cheap checks first, so a rejected question leaves no half-written turn behind.
  const question = qa.validateQuestion(body.content ?? body.question);
  const course = await loadCourse(String(conversation.courseId));
  await assertCanAccessCourse(user, course);
  // Out of AI questions, a question a teacher-certified answer covers still goes through.
  await qa.assertCanAsk(user, course, question);
  const pending = await Message.exists({ conversationId: conversation._id, status: 'pending' });
  if (pending) throw conflict('CONVERSATION_BUSY', '上一個問題還在回答中，請稍候');

  const history = await loadHistory(conversation._id);
  const userMessage = await Message.create({ conversationId: conversation._id, role: 'user', content: question, status: 'completed' });
  const assistant = await Message.create({
    conversationId: conversation._id,
    role: 'assistant',
    content: '思考中…',
    status: 'pending',
    replyToMessageId: userMessage._id,
  });
  if (Conversation.UNNAMED_TITLES.has(conversation.title)) conversation.title = truncate(question.replace(/\s+/g, ' '), 30);
  conversation.updatedAt = new Date();
  await conversation.save();

  const { assistant: settled, quota } = await settleAssistantMessage({ user, conversation, assistant, question, history });
  return {
    conversation: presentConversation(conversation),
    userMessage: presentMessage(userMessage),
    assistantMessage: presentMessage(settled),
    quota,
  };
}

async function retryMessage(user, conversationId, messageId) {
  const conversation = await loadOwnConversation(user, conversationId);
  const id = assertObjectId(messageId, 'messageId');
  const assistant = await Message.findOne({ _id: id, conversationId: conversation._id, role: 'assistant' });
  if (!assistant) throw notFound('MESSAGE_NOT_FOUND', '找不到訊息');
  if (assistant.status !== 'failed') throw conflict('MESSAGE_RETRY_NOT_ALLOWED', '只有失敗的回答可以重試');
  const userMessage = await Message.findOne({ _id: assistant.replyToMessageId, conversationId: conversation._id });
  if (!userMessage) throw conflict('MESSAGE_RETRY_NOT_ALLOWED', '找不到原始問題，無法重試');
  await qa.assertCanAsk(user, conversation.courseId, userMessage.content);
  // Claim the retry so two clicks cannot run it twice.
  const claimed = await Message.findOneAndUpdate(
    { _id: assistant._id, status: 'failed' },
    { $set: { status: 'pending', content: '思考中…', errorCode: null } },
    { new: true },
  );
  if (!claimed) throw conflict('MESSAGE_RETRY_NOT_ALLOWED', '此回答已在重試中');
  const history = await loadHistory(conversation._id, userMessage);
  const { assistant: settled, quota } = await settleAssistantMessage({ user, conversation, assistant: claimed, question: userMessage.content, history });
  conversation.updatedAt = new Date();
  await conversation.save();
  return { assistantMessage: presentMessage(settled), quota };
}

/**
 * 👍 / 👎 on a completed answer (value null takes the rating back). The rating is mirrored
 * onto the question record, which is what the teacher's "回答評價" list and statistics read.
 */
async function rateMessage(user, conversationId, messageId, body = {}) {
  const conversation = await loadOwnConversation(user, conversationId);
  const id = assertObjectId(messageId, 'messageId');
  const message = await Message.findOne({ _id: id, conversationId: conversation._id, role: 'assistant' });
  if (!message) throw notFound('MESSAGE_NOT_FOUND', '找不到訊息');
  if (message.status !== 'completed') throw conflict('MESSAGE_NOT_RATABLE', '只能評價已完成的回答');
  const value = body.value ?? null;
  if (value !== null && !Object.values(ANSWER_RATINGS).includes(value)) {
    throw badRequest('VALIDATION_ERROR', '評價只能是 up、down 或 null');
  }
  const comment = String(body.comment ?? '').trim();
  if (comment.length > MAX_RATING_COMMENT) throw badRequest('VALIDATION_ERROR', `評價說明不可超過 ${MAX_RATING_COMMENT} 字`);
  const rating = value ? { value, comment: value === ANSWER_RATINGS.DOWN ? comment : '', ratedAt: new Date() } : null;
  message.rating = rating;
  await message.save();
  const questionId = message.runtime?.questionId;
  if (questionId) {
    await Question.updateOne({ _id: questionId, userId: user._id }, rating ? { $set: { rating } } : { $unset: { rating: 1 } });
  }
  return presentMessage(message);
}

/** A pending message older than this is considered abandoned (e.g. server restart). */
async function failStalePendingMessages(olderThanMs = 10 * 60 * 1000) {
  const { modifiedCount } = await Message.updateMany(
    { status: 'pending', createdAt: { $lt: new Date(Date.now() - olderThanMs) } },
    { $set: { status: 'failed', errorCode: 'ANSWER_INTERRUPTED', content: '回答中斷，請重試' } },
  );
  return modifiedCount;
}

module.exports = {
  listConversations,
  createConversation,
  renameConversation,
  deleteConversation,
  listMessages,
  sendMessage,
  retryMessage,
  rateMessage,
  failStalePendingMessages,
  presentMessage,
};
