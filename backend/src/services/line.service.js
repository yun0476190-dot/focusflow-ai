'use strict';

const crypto = require('crypto');
const User = require('../models/user.model');
const Course = require('../models/course.model');
const LineBindToken = require('../models/lineBindToken.model');
const { env } = require('../config/env');
const { ROLES, LINE_CONVERSATION_STATES, QUESTION_SOURCES } = require('../constants/enums');
const { AppError, badRequest, forbidden, notFound } = require('../utils/appError');
const { isObjectId } = require('../utils/objectId');
const { truncate } = require('../utils/textEncoding');
const { markdownToPlainText } = require('../utils/markdownText');
const logger = require('../utils/logger');
const { loadCourse, canAccessCourse, listAccessibleCourseIdsForStudent } = require('./courseAccess.service');
const { getAskQuota } = require('./askLimits.service');
const qa = require('./qa.service');
const line = require('./lineClient.service');

const BIND_TOKEN_TTL_MINUTES = 10;
const MAX_HISTORY_MESSAGES = 8;
const PLAIN_TOKEN = /^[a-f0-9]{64}$/i;
const COURSE_TOKEN = /^BIND:([a-f0-9]{64}):COURSE:([a-f0-9]{24})$/i;
const SWITCH_COMMANDS = new Set(['切換課程', '選擇課程', '課程', '換課程', 'switch']);
const HELP_COMMANDS = new Set(['說明', '幫助', 'help', '?', '？', '使用說明']);
const QUOTA_COMMANDS = new Set(['額度', '剩餘次數', '次數', 'quota']);
/** Simulated LINE user ids; real ones are "U" + 32 hex, so the two never collide. */
const SIMULATOR_USER_PREFIX = 'sim-';
const SIMULATOR_MAX_TEXT = 500;

/* ------------------------------------------------------------------ web side */

function lineMessageUrl(text) {
  if (!env.line.basicId) return null;
  return `https://line.me/R/oaMessage/${encodeURIComponent(env.line.basicId)}/?${encodeURIComponent(text)}`;
}

/** Issues a one-time bind code (10 min). With courseId the bind also selects that course. */
async function createBindToken(user, { courseId } = {}) {
  if (user.role !== ROLES.STUDENT) throw forbidden('FORBIDDEN', '只有學生帳號可以綁定 LINE 助教');
  let course = null;
  if (courseId) {
    course = await loadCourse(courseId);
    if (!(await canAccessCourse(user, course))) throw forbidden('COURSE_ACCESS_DENIED', '沒有此課程的存取權限');
  }
  await LineBindToken.deleteMany({ userId: user._id });
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + BIND_TOKEN_TTL_MINUTES * 60_000);
  await LineBindToken.create({ token, userId: user._id, courseId: course ? course._id : null, expiresAt });
  const bindMessage = course ? `BIND:${token}:COURSE:${course._id}` : token;
  return {
    token,
    bindMessage,
    expiresAt: expiresAt.toISOString(),
    course: course ? { id: String(course._id), title: course.title } : null,
    botBasicId: env.line.basicId || null,
    addFriendUrl: env.line.addFriendUrl || null,
    lineMessageUrl: lineMessageUrl(bindMessage),
  };
}

async function getLineStatus(user) {
  const doc = await User.findById(user._id).select('lineUserId lineBindAt activeCourseId').lean();
  let activeCourse = null;
  if (doc?.activeCourseId) {
    const course = await Course.findById(doc.activeCourseId).select('title').lean();
    if (course) activeCourse = { id: String(course._id), title: course.title };
  }
  return {
    bound: Boolean(doc?.lineUserId),
    /** Bound through the web simulator rather than a real LINE account. */
    simulated: Boolean(doc?.lineUserId?.startsWith(SIMULATOR_USER_PREFIX)),
    lineBindAt: doc?.lineBindAt || null,
    activeCourse,
    configured: line.isConfigured() && Boolean(env.line.channelSecret),
    simulator: line.isSimulatorEnabled(),
    botBasicId: env.line.basicId || null,
    addFriendUrl: env.line.addFriendUrl || null,
  };
}

async function unbindLine(user) {
  await User.updateOne(
    { _id: user._id },
    {
      $unset: { lineUserId: 1 },
      $set: { lineBindAt: null, activeCourseId: null, lineConversationState: LINE_CONVERSATION_STATES.IDLE, lineConversationHistory: [] },
    },
  );
  await LineBindToken.deleteMany({ userId: user._id });
  return { bound: false };
}

/** Lets the web UI pick the LINE course too (e.g. after binding without a course). */
async function setActiveCourse(user, courseId) {
  const course = await loadCourse(courseId);
  if (!(await canAccessCourse(user, course))) throw forbidden('COURSE_ACCESS_DENIED', '沒有此課程的存取權限');
  const doc = await User.findById(user._id).select('lineUserId').lean();
  if (!doc?.lineUserId) throw badRequest('LINE_NOT_BOUND', '尚未綁定 LINE');
  await User.updateOne(
    { _id: user._id },
    { $set: { activeCourseId: course._id, lineConversationState: LINE_CONVERSATION_STATES.IDLE, lineConversationHistory: [] } },
  );
  return getLineStatus(user);
}

/* ------------------------------------------------------------------ webhook side */

const HELP_TEXT = [
  'FocusFlow AI 助教使用說明：',
  '• 直接輸入問題（50 字內），我會根據課程影片內容回答並附上影片時間點。',
  '• 輸入「切換課程」選擇要提問的課程。',
  '• 輸入「額度」查看今天剩餘的提問次數。',
].join('\n');

function toAppUser(doc) {
  return {
    id: String(doc._id),
    _id: doc._id,
    name: doc.name,
    email: doc.email,
    role: doc.role,
    isActive: doc.isActive,
    dailyAskLimitOverride: doc.dailyAskLimitOverride ?? null,
  };
}

async function accessibleCourses(userDoc) {
  const ids = await listAccessibleCourseIdsForStudent(userDoc._id);
  if (!ids.length) return [];
  return Course.find({ _id: { $in: ids } }).select('title').sort({ updatedAt: -1 }).lean();
}

function courseSelectionMessage(courses, intro = '請選擇要提問的課程：') {
  const postback = (course) => ({
    type: 'postback',
    label: truncate(course.title, 20),
    data: `action=select_course&courseId=${course._id}`,
    displayText: `切換到 ${truncate(course.title, 30)}`,
  });
  if (courses.length <= 4) {
    return {
      type: 'template',
      altText: intro,
      template: { type: 'buttons', text: truncate(intro, 60), actions: courses.map(postback) },
    };
  }
  return line.textMessage(
    `${intro}\n${courses.map((c, i) => `${i + 1}. ${c.title}`).join('\n')}`,
    courses.slice(0, 13).map((course) => ({ type: 'action', action: postback(course) })),
  );
}

async function promptCourseSelection(replyToken, userDoc, intro) {
  const courses = await accessibleCourses(userDoc);
  if (!courses.length) {
    await line.reply(replyToken, line.textMessage('你目前沒有可提問的課程，請等老師把你加入課程。'));
    return;
  }
  await User.updateOne({ _id: userDoc._id }, { $set: { lineConversationState: LINE_CONVERSATION_STATES.AWAITING_COURSE_SELECTION } });
  await line.reply(replyToken, courseSelectionMessage(courses, intro));
}

async function handleBind(event, lineUserId, token, messageCourseId) {
  const filter = { token: token.toLowerCase(), expiresAt: { $gt: new Date() } };
  // In the simulator a student can only bind their own account.
  if (event.simulatedFor) filter.userId = event.simulatedFor;
  const record = await LineBindToken.findOne(filter);
  if (!record) {
    await line.reply(event.replyToken, line.textMessage('綁定碼無效或已過期，請回 FocusFlow 網站重新產生。'));
    return;
  }
  const userDoc = await User.findById(record.userId);
  if (!userDoc || !userDoc.isActive || userDoc.role !== ROLES.STUDENT) {
    await LineBindToken.deleteOne({ _id: record._id });
    await line.reply(event.replyToken, line.textMessage('此帳號無法綁定 LINE 助教。'));
    return;
  }
  const other = await User.findOne({ lineUserId, _id: { $ne: userDoc._id } }).select('_id').lean();
  if (other) {
    await line.reply(event.replyToken, line.textMessage('這個 LINE 帳號已綁定其他 FocusFlow 帳號，請先在網站解除綁定。'));
    return;
  }
  let activeCourse = null;
  const candidateId = record.courseId ? String(record.courseId) : messageCourseId;
  if (candidateId && isObjectId(candidateId)) {
    const course = await Course.findById(candidateId);
    if (course && (await canAccessCourse(toAppUser(userDoc), course))) activeCourse = course;
  }
  userDoc.lineUserId = lineUserId;
  userDoc.lineBindAt = new Date();
  userDoc.lineConversationHistory = [];
  userDoc.lineConversationState = LINE_CONVERSATION_STATES.IDLE;
  if (activeCourse) userDoc.activeCourseId = activeCourse._id;
  await userDoc.save();
  await LineBindToken.deleteOne({ _id: record._id });
  if (activeCourse) {
    await line.reply(
      event.replyToken,
      line.textMessage(`綁定成功！${userDoc.name} 你好 👋\n目前課程：${activeCourse.title}\n直接輸入問題就可以提問，輸入「說明」查看用法。`),
    );
    return;
  }
  await promptCourseSelection(event.replyToken, userDoc, `綁定成功！${userDoc.name} 你好 👋\n請選擇要提問的課程：`);
}

/** 老師回答過相似的問題: sending one gets the teacher's answer, which is free. */
function relatedLines(faqs = []) {
  if (!faqs.length) return [];
  return ['', '💡 老師回答過相似的問題（點下方按鈕或傳送題目，看老師的回答不扣次數）：', ...faqs.map((faq) => `• ${faq.question}`)];
}
const relatedQuickReplies = (faqs = []) =>
  faqs.slice(0, 3).map((faq) => ({ type: 'action', action: { type: 'message', label: truncate(faq.question, 20), text: faq.question.slice(0, 300) } }));

function formatAnswer(result) {
  const lines = [];
  if (result.answerSource === 'teacher') lines.push('👩‍🏫 老師認證的回答：');
  lines.push(markdownToPlainText(result.answer));
  if (result.noAnswer) lines.push('', `想問老師的話，可到網站的 AI 助教按「問老師」：${env.publicAppUrl}`);
  if (result.citations?.length) {
    lines.push('', '📺 參考影片片段：');
    result.citations.forEach((c, i) => {
      lines.push(`${i + 1}. 《${c.videoTitle}》${c.timestamp}`);
      if (c.youtubeVideoId) lines.push(`https://youtu.be/${c.youtubeVideoId}?t=${Math.floor(c.startSec || 0)}`);
    });
    if (result.citations.some((c) => !c.youtubeVideoId)) lines.push(`（其他片段請到網站觀看：${env.publicAppUrl}）`);
  }
  lines.push(...relatedLines(result.relatedFaqs));
  if (result.quota && !result.quota.unlimited) {
    lines.push('', `今日剩餘提問：${result.quota.remaining} 次${result.answerSource === 'teacher' ? '（老師認證的回答不扣次數）' : ''}`);
  }
  return lines.join('\n');
}

async function handleQuestion(event, userDoc, text) {
  const user = toAppUser(userDoc);
  if (!userDoc.activeCourseId) {
    await promptCourseSelection(event.replyToken, userDoc, '請先選擇要提問的課程：');
    return;
  }
  const course = await Course.findById(userDoc.activeCourseId);
  if (!course || !(await canAccessCourse(user, course))) {
    await User.updateOne({ _id: userDoc._id }, { $set: { activeCourseId: null, lineConversationHistory: [] } });
    await promptCourseSelection(event.replyToken, userDoc, '原本的課程已無法使用，請重新選擇課程：');
    return;
  }
  line.startLoading(event.source.userId).catch(() => {});
  const history = (userDoc.lineConversationHistory || []).map((m) => ({ role: m.role === 'model' ? 'assistant' : 'user', content: m.content }));
  try {
    const result = await qa.askQuestion({ user, courseId: course._id, question: text, source: QUESTION_SOURCES.LINE, history });
    const nextHistory = [
      ...(userDoc.lineConversationHistory || []).map((m) => ({ role: m.role, content: m.content })),
      { role: 'user', content: text },
      { role: 'model', content: truncate(result.answer, 800) },
    ].slice(-MAX_HISTORY_MESSAGES);
    await User.updateOne({ _id: userDoc._id }, { $set: { lineConversationHistory: nextHistory } });
    await line.reply(event.replyToken, line.textMessage(formatAnswer(result), relatedQuickReplies(result.relatedFaqs)));
  } catch (error) {
    const message = error instanceof AppError ? error.message : 'AI 助教暫時無法回答，請稍後再試。';
    if (!(error instanceof AppError)) logger.error('line_question_failed', { error: error.message });
    // Out of questions: teacher answers to similar questions are still free.
    const related = error.code === 'DAILY_ASK_LIMIT_REACHED' ? error.details?.relatedFaqs || [] : [];
    await line.reply(event.replyToken, line.textMessage([message, ...relatedLines(related)].join('\n'), relatedQuickReplies(related)));
  }
}

async function handleTextMessage(event) {
  const lineUserId = event.source?.userId;
  const text = String(event.message?.text || '').trim();
  if (!lineUserId || !text) return;

  const courseBind = COURSE_TOKEN.exec(text);
  if (courseBind) return handleBind(event, lineUserId, courseBind[1], courseBind[2]);
  if (PLAIN_TOKEN.test(text)) return handleBind(event, lineUserId, text, null);

  const userDoc = await User.findOne({ lineUserId });
  if (!userDoc || !userDoc.isActive) {
    await line.reply(event.replyToken, line.textMessage('請先到 FocusFlow 網站的「LINE 助教」頁面取得綁定碼並傳給我，完成綁定後就能提問。'));
    return;
  }
  const command = text.toLowerCase();
  if (SWITCH_COMMANDS.has(command)) return promptCourseSelection(event.replyToken, userDoc);
  if (HELP_COMMANDS.has(command)) {
    await line.reply(event.replyToken, line.textMessage(HELP_TEXT));
    return;
  }
  if (QUOTA_COMMANDS.has(command)) {
    const quota = await getAskQuota(toAppUser(userDoc));
    await line.reply(event.replyToken, line.textMessage(quota.unlimited ? '你的提問次數沒有限制。' : `今天已提問 ${quota.used} 次，剩餘 ${quota.remaining} 次。`));
    return;
  }
  return handleQuestion(event, userDoc, text);
}

async function handlePostback(event) {
  const lineUserId = event.source?.userId;
  const params = new URLSearchParams(String(event.postback?.data || ''));
  if (params.get('action') !== 'select_course') return;
  const userDoc = await User.findOne({ lineUserId });
  if (!userDoc || !userDoc.isActive) {
    await line.reply(event.replyToken, line.textMessage('請先完成 LINE 綁定。'));
    return;
  }
  const courseId = params.get('courseId');
  const course = isObjectId(courseId) ? await Course.findById(courseId) : null;
  if (!course || !(await canAccessCourse(toAppUser(userDoc), course))) {
    await line.reply(event.replyToken, line.textMessage('無法切換到這門課程，請重新選擇。'));
    return;
  }
  await User.updateOne(
    { _id: userDoc._id },
    { $set: { activeCourseId: course._id, lineConversationState: LINE_CONVERSATION_STATES.IDLE, lineConversationHistory: [] } },
  );
  await line.reply(event.replyToken, line.textMessage(`已切換到課程：${course.title}\n直接輸入問題就可以提問。`));
}

async function handleFollow(event) {
  await line.reply(
    event.replyToken,
    line.textMessage('歡迎使用 FocusFlow AI 助教！\n請到 FocusFlow 網站的「LINE 助教」頁面取得綁定碼並傳給我，完成綁定後就能直接用 LINE 問課程問題。'),
  );
}

async function handleEvent(event) {
  if (!event || event.mode === 'standby') return;
  if (event.type === 'follow') return handleFollow(event);
  if (event.type === 'postback') return handlePostback(event);
  if (event.type === 'message') {
    if (event.message?.type === 'text') return handleTextMessage(event);
    await line.reply(event.replyToken, line.textMessage('目前只支援文字提問喔！'));
  }
}

/** Events are handled one by one; one failing event never blocks the others. */
async function handleWebhookEvents(events) {
  for (const event of Array.isArray(events) ? events : []) {
    try {
      await handleEvent(event);
    } catch (error) {
      logger.error('line_event_failed', { type: event?.type, error: error.message });
    }
  }
}

const background = new Set();
/** The webhook answers 200 immediately; the work continues here. */
function processInBackground(events) {
  const work = handleWebhookEvents(events).finally(() => background.delete(work));
  background.add(work);
  return work;
}

async function drainBackground() {
  while (background.size) await Promise.all([...background]);
}

/* ------------------------------------------------------------------ web simulator */

/**
 * Runs one event through the real webhook handlers as if this student's own LINE account sent
 * it, and returns the bot's replies instead of sending them. Lets the LINE flow be used and
 * demonstrated before the Messaging API keys exist.
 * input: { type: 'message', text } | { type: 'postback', data } | { type: 'follow' }
 */
async function simulateEvent(user, input = {}) {
  if (!line.isSimulatorEnabled()) throw notFound('LINE_SIMULATOR_DISABLED', 'LINE 模擬器未啟用');
  if (user.role !== ROLES.STUDENT) throw forbidden('FORBIDDEN', '只有學生帳號可以使用 LINE 助教');
  const type = input.type || 'message';
  const replyToken = `sim-${crypto.randomUUID()}`;
  const base = {
    replyToken,
    mode: 'active',
    timestamp: Date.now(),
    source: { type: 'user', userId: `${SIMULATOR_USER_PREFIX}${user.id}` },
    simulatedFor: user._id,
  };
  let event;
  if (type === 'follow') event = { ...base, type: 'follow' };
  else if (type === 'postback') {
    const data = String(input.data || '');
    if (!data || data.length > 300) throw badRequest('VALIDATION_ERROR', 'postback 資料不正確');
    event = { ...base, type: 'postback', postback: { data } };
  } else if (type === 'message') {
    const text = String(input.text ?? '').trim();
    if (!text) throw badRequest('VALIDATION_ERROR', '請輸入訊息');
    if (text.length > SIMULATOR_MAX_TEXT) throw badRequest('VALIDATION_ERROR', `訊息不能超過 ${SIMULATOR_MAX_TEXT} 字`);
    event = { ...base, type: 'message', message: { type: 'text', id: replyToken, text } };
  } else throw badRequest('VALIDATION_ERROR', 'type 必須是 message、postback 或 follow');

  const calls = await line.captureCalls(() => handleEvent(event));
  const messages = calls
    .filter((call) => call.path === '/v2/bot/message/reply' && call.body.replyToken === replyToken)
    .flatMap((call) => call.body.messages);
  return { messages, status: await getLineStatus(user) };
}

module.exports = {
  createBindToken,
  getLineStatus,
  unbindLine,
  setActiveCourse,
  simulateEvent,
  handleWebhookEvents,
  processInBackground,
  drainBackground,
  formatAnswer,
  BIND_TOKEN_TTL_MINUTES,
};
