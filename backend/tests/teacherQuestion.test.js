'use strict';

/**
 * Graded answers (transcript / labelled general knowledge / decline) and "問老師": forwarding
 * a question to the teacher, the reply, and teacher-certified answers the AI then reuses.
 * Gemini is stubbed at fetch level where a model is needed.
 */
const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const { env } = require('../src/config/env');
const { GENERAL_NOTICE, NO_ANSWER_TEXT } = require('../src/services/answerGeneration.service');

const realFetch = globalThis.fetch;
const savedAnswer = { ...env.answer };
let geminiRequests = [];

function stubGemini(reply) {
  geminiRequests = [];
  globalThis.fetch = async (url, init) => {
    if (!/generativelanguage\.googleapis\.com/.test(String(url))) return realFetch(url, init);
    geminiRequests.push(JSON.parse(init.body));
    return new Response(
      JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(reply) }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
}
function useModel() {
  Object.assign(env.answer, { provider: 'gemini', model: 'model-a', fallbackModels: [], attemptTimeoutMs: 5000, timeoutMs: 15000 });
  env.geminiApiKey = 'test-key';
}

before(h.startServer);
after(h.stopServer);
beforeEach(h.resetDb);
afterEach(() => {
  globalThis.fetch = realFetch;
  Object.assign(env.answer, savedAnswer);
  env.geminiApiKey = '';
});

const TEXTS = ['外來鍵最重要的功能是維持參考完整性，資料庫會檢查參考的值真的存在。', '交易必須滿足 ACID：原子性、一致性、隔離性與持久性。'];

async function setup() {
  const teacher = await h.createUser('teacher');
  const student = await h.createUser('student');
  const course = await h.createCourse(teacher.user, { title: '資料庫' });
  await h.enroll(student.user, course);
  await h.createProcessedVideo(course, teacher.user, TEXTS, { title: '資料庫第一講' });
  return { teacher, student, course };
}
const ask = (token, courseId, question) => h.call('POST', '/api/qa/ask', { token, body: { courseId: String(courseId), question } });

// --- graded answers ---------------------------------------------------------------------------

test('a subject question the lectures do not cover gets a labelled general answer, never cached', async () => {
  const { student, course } = await setup();
  useModel();
  stubGemini({ mode: 'general', answer: 'NoSQL 泛指不使用關聯式表格的資料庫，例如文件型的 MongoDB。', used: [] });
  const res = await ask(student.token, course._id, '什麼是 NoSQL？');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const data = res.body.data;
  assert.equal(data.status, 'answered');
  assert.equal(data.answerSource, 'general');
  assert.ok(data.answer.startsWith(GENERAL_NOTICE), data.answer);
  assert.deepEqual(data.citations, []);
  assert.equal(await h.models.Faq.countDocuments(), 0, 'general answers are not course content: no FAQ entry');
  const system = geminiRequests[0].systemInstruction.parts[0].text;
  assert.match(system, /mode="general"/);
  assert.match(system, /課務問題/);
  const stored = await h.models.Question.findById(data.questionId).lean();
  assert.equal(stored.answerSource, 'general');
});

test('mode "none" and a course with general answers turned off both decline', async () => {
  const { teacher, student, course } = await setup();
  useModel();
  stubGemini({ mode: 'none', answer: NO_ANSWER_TEXT, used: [] });
  const none = await ask(student.token, course._id, '期中考考哪些範圍？');
  assert.equal(none.body.data.status, 'no_match');
  assert.equal(none.body.data.answerSource, null);

  const off = await h.call('PATCH', `/api/courses/${course._id}`, { token: teacher.token, body: { aiGeneralAnswers: false } });
  assert.equal(off.status, 200, JSON.stringify(off.body));
  assert.equal(off.body.data.aiGeneralAnswers, false);
  stubGemini({ mode: 'general', answer: 'NoSQL 是……', used: [] });
  const res = await ask(student.token, course._id, '什麼是 NoSQL？');
  assert.equal(res.body.data.status, 'no_match');
  assert.equal(res.body.data.answer, NO_ANSWER_TEXT);
  assert.doesNotMatch(geminiRequests[0].systemInstruction.parts[0].text, /mode="general"/);
  const bad = await h.call('PATCH', `/api/courses/${course._id}`, { token: teacher.token, body: { aiGeneralAnswers: 'yes' } });
  assert.equal(bad.status, 400);
});

test('transcript answers keep their citations; "transcript" without citations counts as general', async () => {
  const { student, course } = await setup();
  useModel();
  stubGemini({ mode: 'transcript', answer: '外來鍵用來維持參考完整性。', used: ['S1'] });
  const grounded = await ask(student.token, course._id, '外來鍵的功能是什麼？');
  assert.equal(grounded.body.data.answerSource, 'transcript');
  assert.equal(grounded.body.data.citations.length, 1);
  assert.ok(!grounded.body.data.answer.startsWith(GENERAL_NOTICE));

  stubGemini({ mode: 'transcript', answer: '交易可以想成一組要一起成功的操作。', used: [] });
  const unbacked = await ask(student.token, course._id, '交易要怎麼理解？');
  assert.equal(unbacked.body.data.answerSource, 'general', 'nothing cited: labelled instead of passed off as the lecture');
  assert.ok(unbacked.body.data.answer.startsWith(GENERAL_NOTICE));
});

// --- 問老師 -------------------------------------------------------------------------------------

async function askInConversation(token, courseId, content) {
  const conv = await h.call('POST', `/api/courses/${courseId}/conversations`, { token, body: {} });
  const sent = await h.call('POST', `/api/conversations/${conv.body.data.id}/messages`, { token, body: { content } });
  assert.equal(sent.status, 201, JSON.stringify(sent.body));
  return { conversationId: conv.body.data.id, message: sent.body.data.assistantMessage };
}

test('問老師: forward, reply, certify; the AI then gives the teacher answer', async () => {
  const { teacher, student, course } = await setup();
  const { conversationId, message } = await askInConversation(student.token, course._id, '期中考考哪些範圍？');
  assert.equal(message.answerStatus, 'no_match');

  const forwarded = await h.call('POST', '/api/teacher-questions', { token: student.token, body: { messageId: message.id, note: '想先準備', anonymous: true } });
  assert.equal(forwarded.status, 201, JSON.stringify(forwarded.body));
  assert.equal(forwarded.body.data.question, '期中考考哪些範圍？');
  assert.equal(forwarded.body.data.status, 'open');
  const again = await h.call('POST', '/api/teacher-questions', { token: student.token, body: { messageId: message.id } });
  assert.equal(again.status, 409);
  const stranger = await h.createUser('student');
  await h.enroll(stranger.user, course);
  assert.equal((await h.call('POST', '/api/teacher-questions', { token: stranger.token, body: { messageId: message.id } })).status, 404);
  assert.equal((await h.call('POST', '/api/teacher-questions', { token: teacher.token, body: { messageId: message.id } })).body.error.code, 'STUDENT_ONLY');

  const toTeacher = await h.models.Notification.findOne({ recipientId: teacher.user._id, source: 'student_question' }).lean();
  assert.ok(toTeacher, 'the teacher is notified');
  assert.match(toTeacher.content, /匿名同學/);

  const list = await h.call('GET', `/api/courses/${course._id}/teacher-questions`, { token: teacher.token });
  assert.equal(list.status, 200);
  assert.equal(list.body.data.open, 1);
  const item = list.body.data.items[0];
  assert.equal(item.student, null, 'anonymous: no name for the teacher');
  assert.equal(item.aiAnswered, false);
  assert.equal(item.note, '想先準備');
  const otherTeacher = await h.createUser('teacher');
  assert.equal((await h.call('GET', `/api/courses/${course._id}/teacher-questions`, { token: otherTeacher.token })).status, 403);

  const reply = await h.call('POST', `/api/teacher-questions/${item.id}/answer`, { token: teacher.token, body: { answer: '第 1–4 講，含 JOIN 與正規化。', certify: true } });
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  assert.equal(reply.body.data.status, 'answered');
  assert.equal(reply.body.data.certified, true);
  assert.ok(await h.models.Notification.exists({ recipientId: student.user._id, source: 'teacher_reply' }), 'the student is notified');

  const messages = await h.call('GET', `/api/conversations/${conversationId}/messages`, { token: student.token });
  const ai = messages.body.data.messages.find((m) => m.id === message.id);
  assert.equal(ai.teacherQuestion.status, 'answered');
  assert.equal(ai.teacherQuestion.answer, '第 1–4 講，含 JOIN 與正規化。');
  const mine = await h.call('GET', '/api/teacher-questions/mine', { token: student.token });
  assert.equal(mine.body.data[0].answer, '第 1–4 講，含 JOIN 與正規化。');

  // The certified answer now answers the same question, for everyone, and survives a cache clear.
  assert.equal((await h.call('DELETE', `/api/courses/${course._id}/faqs`, { token: teacher.token })).status, 200);
  const reused = await ask(stranger.token, course._id, '期中考考哪些範圍？');
  assert.equal(reused.body.data.status, 'answered');
  assert.equal(reused.body.data.answerSource, 'teacher');
  assert.equal(reused.body.data.fromCache, 'certified');
  assert.equal(reused.body.data.answer, '第 1–4 講，含 JOIN 與正規化。');
  const faqs = await h.call('GET', `/api/courses/${course._id}/faqs`, { token: teacher.token });
  assert.equal(faqs.body.data.length, 1);
  assert.equal(faqs.body.data[0].certified, true);
});

test('問老師: close without reply; questionId source; answered questions cannot be closed', async () => {
  const { teacher, student, course } = await setup();
  const asked = await ask(student.token, course._id, '作業什麼時候要交？');
  const forwarded = await h.call('POST', '/api/teacher-questions', { token: student.token, body: { questionId: asked.body.data.questionId } });
  assert.equal(forwarded.status, 201, JSON.stringify(forwarded.body));
  const closed = await h.call('POST', `/api/teacher-questions/${forwarded.body.data.id}/close`, { token: teacher.token });
  assert.equal(closed.body.data.status, 'closed');
  assert.equal(await h.models.Notification.countDocuments({ recipientId: student.user._id, source: 'teacher_reply' }), 0);
  const answered = await h.call('POST', `/api/teacher-questions/${forwarded.body.data.id}/answer`, { token: teacher.token, body: { answer: '下週一。' } });
  assert.equal(answered.body.data.status, 'answered', 'a closed question can still be answered later');
  assert.equal(answered.body.data.certified, false);
  assert.equal((await h.call('POST', `/api/teacher-questions/${forwarded.body.data.id}/close`, { token: teacher.token })).status, 409);
  assert.equal((await h.call('POST', `/api/teacher-questions/${forwarded.body.data.id}/answer`, { token: teacher.token, body: { answer: '  ' } })).status, 400);
});

test('問老師 directly on the course page: works with no AI questions left, checks course and video, shares the daily limit', async () => {
  const { teacher, student, course } = await setup();
  await h.models.User.updateOne({ _id: student.user._id }, { dailyAskLimitOverride: 0 });
  const blocked = await ask(student.token, course._id, '外來鍵是什麼？');
  assert.equal(blocked.status, 429);
  assert.match(blocked.body.error.message, /問老師/, 'the quota message points to 問老師');

  const video = await h.models.Video.findOne({ courseId: course._id }).lean();
  const direct = (body) => h.call('POST', '/api/teacher-questions', { token: student.token, body: { courseId: String(course._id), ...body } });
  const created = await direct({ question: '  第 1 講的外來鍵\r\n可以是空值嗎？ ', videoId: String(video._id), atSec: 12.7 });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const tq = created.body.data;
  assert.equal(tq.question, '第 1 講的外來鍵\n可以是空值嗎？');
  assert.equal(tq.origin, 'direct');
  assert.deepEqual(tq.video, { id: String(video._id), title: '資料庫第一講', atSec: 12 });
  assert.equal(tq.aiAnswer, '');
  assert.equal(await h.models.Question.countDocuments({ userId: student.user._id }), 0, 'no AI question used');
  assert.ok(await h.models.Notification.exists({ recipientId: teacher.user._id, source: 'student_question' }), 'the teacher is notified');

  assert.equal((await direct({ question: '第 1 講的外來鍵\n可以是空值嗎？' })).status, 409, 'the same open question twice');
  assert.equal((await direct({ question: '   ' })).status, 400);
  assert.equal((await direct({ question: '長'.repeat(1001) })).status, 400);
  const otherCourse = await h.createCourse(teacher.user, { title: '別的課' });
  const otherVideo = await h.createProcessedVideo(otherCourse, teacher.user, ['別的內容'], { title: '別的影片' });
  assert.equal((await direct({ question: '這支影片呢？', videoId: String(otherVideo._id) })).body.error.code, 'VIDEO_NOT_IN_COURSE');
  const outsider = await h.createUser('student');
  assert.equal((await h.call('POST', '/api/teacher-questions', { token: outsider.token, body: { courseId: String(course._id), question: '可以旁聽嗎？' } })).status, 403);

  const list = await h.call('GET', `/api/courses/${course._id}/teacher-questions`, { token: teacher.token });
  assert.equal(list.body.data.items[0].origin, 'direct');
  assert.equal(list.body.data.items[0].student.name, student.user.name);
  await h.call('POST', `/api/teacher-questions/${tq.id}/answer`, { token: teacher.token, body: { answer: '可以，代表還沒有對應的資料。' } });
  const mine = await h.call('GET', `/api/teacher-questions/mine?courseId=${course._id}`, { token: student.token });
  assert.equal(mine.body.data[0].status, 'answered');
  assert.equal(mine.body.data[0].answer, '可以，代表還沒有對應的資料。');
  assert.equal((await direct({ question: '第 1 講的外來鍵\n可以是空值嗎？' })).status, 201, 'answered: may ask again');

  // Forwarded and direct questions share the 10 a day.
  for (let i = 2; i < 10; i += 1) assert.equal((await direct({ question: `問題 ${i}` })).status, 201);
  const limited = await direct({ question: '第 11 題' });
  assert.equal(limited.status, 429);
  assert.equal(limited.body.error.code, 'TEACHER_QUESTION_LIMIT');
});

test('teachers add and rewrite certified answers in the FAQ list', async () => {
  const { teacher, student, course } = await setup();
  const created = await h.call('POST', `/api/courses/${course._id}/faqs`, { token: teacher.token, body: { question: '可以帶小抄嗎？', answer: '可以，一張 A4 手寫。' } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.data.certified, true);
  const res = await ask(student.token, course._id, '可以帶小抄嗎');
  assert.equal(res.body.data.answer, '可以，一張 A4 手寫。', 'same wording without the question mark');

  // A generated (cached) answer rewritten by the teacher becomes certified.
  const cached = await ask(student.token, course._id, '外來鍵的功能是什麼？');
  assert.equal(cached.body.data.answerSource, 'transcript');
  const faq = await h.models.Faq.findOne({ certified: { $ne: true } }).lean();
  const rewritten = await h.call('PATCH', `/api/courses/${course._id}/faqs/${faq._id}`, { token: teacher.token, body: { answer: '外來鍵確保參考的資料真的存在。' } });
  assert.equal(rewritten.status, 200, JSON.stringify(rewritten.body));
  assert.equal(rewritten.body.data.certified, true);
  const after = await ask(student.token, course._id, '外來鍵的功能是什麼？');
  assert.equal(after.body.data.answerSource, 'teacher');
  assert.equal(after.body.data.answer, '外來鍵確保參考的資料真的存在。');

  assert.equal((await h.call('POST', `/api/courses/${course._id}/faqs`, { token: teacher.token, body: { question: '', answer: 'x' } })).status, 400);
  assert.equal((await h.call('POST', `/api/courses/${course._id}/faqs`, { token: student.token, body: { question: 'q', answer: 'a' } })).status, 403);
});

// --- certified answers: other wordings, free, suggested, listed for students ------------------

test('certified answers match other wordings, cost no AI question, and are suggested when only similar', async () => {
  const { teacher, student, course } = await setup();
  const faqUrl = `/api/courses/${course._id}/faqs`;
  const created = await h.call('POST', faqUrl, {
    token: teacher.token,
    body: { question: '期中考考哪些範圍？', answer: '第 1–4 講，含 JOIN 與正規化。', aliases: '期中考會考到第幾講？\n\n期中考考哪些範圍' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.deepEqual(created.body.data.aliases, ['期中考會考到第幾講？'], 'blank lines and the question itself are dropped');

  const quota = async () => (await h.call('GET', '/api/qa/quota', { token: student.token })).body.data;
  const before = await quota();

  // Another wording of the same question: the teacher's answer, without asking the AI.
  const fuzzy = await ask(student.token, course._id, '請問期中考的範圍是什麼');
  assert.equal(fuzzy.status, 200, JSON.stringify(fuzzy.body));
  assert.equal(fuzzy.body.data.answerSource, 'teacher');
  assert.equal(fuzzy.body.data.fromCache, 'certified');
  assert.equal(fuzzy.body.data.answer, '第 1–4 講，含 JOIN 與正規化。');
  assert.equal((await ask(student.token, course._id, '期中考會考到第幾講')).body.data.answerSource, 'teacher', '其他問法');
  const asTeacher = await ask(teacher.token, course._id, 'midterm 考什麼');
  assert.equal(asTeacher.body.data.runtime.certifiedMatch, 'fuzzy');
  assert.equal((await quota()).used, before.used, 'teacher answers do not count');

  // Similar is not the same: the AI answers, and the teacher's question is suggested.
  const similar = await ask(student.token, course._id, '期末考考哪些範圍？');
  assert.notEqual(similar.body.data.answerSource, 'teacher');
  assert.deepEqual(similar.body.data.relatedFaqs, [{ id: created.body.data.id, question: '期中考考哪些範圍？' }]);
  assert.equal((await quota()).used, before.used + 1);
  assert.deepEqual((await ask(student.token, course._id, '外來鍵的功能是什麼？')).body.data.relatedFaqs, []);

  // Out of AI questions: teacher answers still come, other questions get a 429 with suggestions.
  await h.models.User.updateOne({ _id: student.user._id }, { dailyAskLimitOverride: 0 });
  assert.equal((await ask(student.token, course._id, '期中考要考什麼？')).body.data.answerSource, 'teacher');
  const blocked = await ask(student.token, course._id, '考試範圍是什麼');
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.error.code, 'DAILY_ASK_LIMIT_REACHED');
  assert.match(blocked.body.error.message, /常見問題/);
  assert.equal(blocked.body.error.details.relatedFaqs[0].question, '期中考考哪些範圍？');
  // The same in a conversation (the web assistant): sending the suggested question works.
  const conv = await h.call('POST', `/api/courses/${course._id}/conversations`, { token: student.token, body: {} });
  const send = (content) => h.call('POST', `/api/conversations/${conv.body.data.id}/messages`, { token: student.token, body: { content } });
  const refused = await send('考試範圍是什麼');
  assert.equal(refused.status, 429);
  assert.equal(refused.body.error.details.relatedFaqs.length, 1);
  assert.equal(await h.models.Message.countDocuments({ conversationId: conv.body.data.id }), 0, 'a refused question leaves no turn behind');
  const free = await send('期中考考哪些範圍？');
  assert.equal(free.status, 201, JSON.stringify(free.body));
  assert.equal(free.body.data.assistantMessage.answerSource, 'teacher');
  assert.equal(free.body.data.quota.remaining, 0);

  // One wording belongs to one answer.
  const clash = await h.call('POST', faqUrl, { token: teacher.token, body: { question: '期末考範圍？', answer: '第 5–8 講。', aliases: ['期中考會考到第幾講'] } });
  assert.equal(clash.status, 409);
  assert.equal(clash.body.error.code, 'FAQ_WORDING_TAKEN');
  const final = await h.call('POST', faqUrl, { token: teacher.token, body: { question: '期末考範圍？', answer: '第 5–8 講。' } });
  assert.equal(final.status, 201);
  const edited = await h.call('PATCH', `${faqUrl}/${final.body.data.id}`, { token: teacher.token, body: { aliases: ['期末考考什麼', '期中考考哪些範圍？'] } });
  assert.equal(edited.status, 409, 'an alias may not be another answer’s question');
  const tooMany = await h.call('PATCH', `${faqUrl}/${final.body.data.id}`, { token: teacher.token, body: { aliases: Array.from({ length: 11 }, (_, i) => `問法 ${i}`) } });
  assert.equal(tooMany.status, 400);
  await h.models.User.updateOne({ _id: student.user._id }, { dailyAskLimitOverride: null });
  assert.equal((await ask(student.token, course._id, '期末考會考什麼')).body.data.answer, '第 5–8 講。', '期末 gets the 期末 answer');
});

test('常見問題: students read and search the certified answers of their course', async () => {
  const { teacher, student, course } = await setup();
  const faqUrl = `/api/courses/${course._id}/faqs`;
  await h.call('POST', faqUrl, { token: teacher.token, body: { question: '期中考考哪些範圍？', answer: '第 1–4 講，含 JOIN 與正規化。' } });
  await h.call('POST', faqUrl, { token: teacher.token, body: { question: '作業怎麼交？', answer: '上傳到 e-learning。', aliases: ['作業要交到哪裡？'] } });
  await ask(student.token, course._id, '外來鍵的功能是什麼？'); // a generated (cached) answer: not listed
  assert.ok(await h.models.Faq.exists({ certified: { $ne: true } }));

  const list = (q, token = student.token) => h.call('GET', `/api/courses/${course._id}/common-questions${q ? `?q=${encodeURIComponent(q)}` : ''}`, { token });
  const all = await list();
  assert.equal(all.status, 200, JSON.stringify(all.body));
  assert.deepEqual(all.body.data.map((f) => f.question).sort(), ['作業怎麼交？', '期中考考哪些範圍？']);
  assert.deepEqual(all.body.data.find((f) => f.question === '作業怎麼交？').aliases, ['作業要交到哪裡？']);
  assert.deepEqual((await list('期中考範圍是什麼')).body.data.map((f) => f.question), ['期中考考哪些範圍？'], 'a close match leaves weak ones out');
  assert.deepEqual((await list('交到哪')).body.data.map((f) => f.question), ['作業怎麼交？'], 'other wordings are searched');
  assert.deepEqual((await list('JOIN')).body.data.map((f) => f.question), ['期中考考哪些範圍？'], 'answers are searched');
  assert.deepEqual((await list('外來鍵')).body.data, []);
  assert.deepEqual((await list('可以請假嗎')).body.data, [], 'function words alone find nothing');
  assert.deepEqual((await list('上傳 e-learning')).body.data.map((f) => f.question), ['作業怎麼交？'], 'words of the answer');
  assert.equal((await list('', teacher.token)).status, 200, 'the teacher previews the list');
  const outsider = await h.createUser('student');
  assert.equal((await list('', outsider.token)).status, 403);
});

test('撤下 / 恢復: a withdrawn certified answer is kept but neither served nor listed', async () => {
  const { teacher, student, course } = await setup();
  const faqUrl = `/api/courses/${course._id}/faqs`;
  const created = await h.call('POST', faqUrl, { token: teacher.token, body: { question: '期中考考哪些範圍？', answer: '第 1–4 講。', aliases: ['期中考會考到第幾講？'] } });
  const id = created.body.data.id;
  const listed = async () => (await h.call('GET', `/api/courses/${course._id}/common-questions`, { token: student.token })).body.data.map((f) => f.id);
  assert.deepEqual(await listed(), [id]);

  const setWithdrawn = (faqId, withdrawn, token = teacher.token) => h.call('PATCH', `${faqUrl}/${faqId}`, { token, body: { withdrawn } });
  assert.equal((await setWithdrawn(id, true, student.token)).status, 403);
  assert.equal((await setWithdrawn(id, 'yes')).status, 400);
  const withdrawn = await setWithdrawn(id, true);
  assert.equal(withdrawn.status, 200, JSON.stringify(withdrawn.body));
  assert.equal(withdrawn.body.data.withdrawn, true);
  assert.ok(withdrawn.body.data.withdrawnAt);
  assert.deepEqual(await listed(), [], 'students no longer see it');
  const asked = await ask(student.token, course._id, '期中考考哪些範圍？');
  assert.notEqual(asked.body.data.answerSource, 'teacher', 'the assistant no longer gives it');
  assert.deepEqual(asked.body.data.relatedFaqs, [], 'nor suggests it');
  const kept = (await h.call('GET', faqUrl, { token: teacher.token })).body.data.find((f) => f.id === id);
  assert.equal(kept.answer, '第 1–4 講。', 'the answer is kept, not overwritten by the AI answer');
  assert.deepEqual(kept.aliases, ['期中考會考到第幾講？']);
  assert.equal(kept.withdrawn, true);
  const edited = await h.call('PATCH', `${faqUrl}/${id}`, { token: teacher.token, body: { answer: '第 1–4 講（含習題）。' } });
  assert.equal(edited.body.data.withdrawn, true, 'editing without withdrawn keeps it withdrawn');
  const clash = await h.call('POST', faqUrl, { token: teacher.token, body: { question: '期中考範圍？', answer: 'x', aliases: ['期中考會考到第幾講'] } });
  assert.match(clash.body.error.message, /（已撤下）/, 'its wordings stay reserved');

  const restored = await setWithdrawn(id, false);
  assert.equal(restored.body.data.withdrawn, false);
  assert.deepEqual(await listed(), [id]);
  assert.equal((await ask(student.token, course._id, '期中考會考到第幾講')).body.data.answerSource, 'teacher');

  // Certifying the same question again (e.g. from a 問老師 reply) puts it back in use too.
  await setWithdrawn(id, true);
  await h.call('POST', faqUrl, { token: teacher.token, body: { question: '期中考考哪些範圍', answer: '第 1–5 講。' } });
  assert.deepEqual(await listed(), [id]);

  // AI cache entries are deleted, not withdrawn.
  await ask(student.token, course._id, '外來鍵的功能是什麼？');
  const cached = await h.models.Faq.findOne({ certified: { $ne: true } }).lean();
  const refused = await setWithdrawn(cached._id, true);
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error.code, 'FAQ_NOT_CERTIFIED');
});
