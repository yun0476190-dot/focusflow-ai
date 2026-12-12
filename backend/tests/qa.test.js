'use strict';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const { NO_ANSWER_TEXT } = require('../src/services/answerGeneration.service');

before(h.startServer);
after(h.stopServer);
beforeEach(h.resetDb);

const DB_TEXTS = [
  '外來鍵最重要的功能是維持參考完整性，資料庫會檢查參考的值真的存在。',
  '第三正規化要求消除遞移相依，非鍵屬性不能間接相依於主鍵。',
  '交易必須滿足 ACID：原子性、一致性、隔離性與持久性。',
];

async function setup() {
  const teacher = await h.createUser('teacher');
  const student = await h.createUser('student');
  const course = await h.createCourse(teacher.user, { title: '資料庫' });
  await h.enroll(student.user, course);
  const video = await h.createProcessedVideo(course, teacher.user, DB_TEXTS, { title: '資料庫第一講', youtubeVideoId: 'abcdefghijk', sourceType: 'youtube' });
  return { teacher, student, course, video };
}

const ask = (token, courseId, question) => h.call('POST', '/api/qa/ask', { token, body: { courseId: String(courseId), question } });

test('answers with citations that point into the course video', async () => {
  const { student, course, video } = await setup();
  const res = await ask(student.token, course._id, '外來鍵的功能是什麼？');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const data = res.body.data;
  assert.equal(data.status, 'answered');
  assert.ok(data.citations.length >= 1 && data.citations.length <= 3);
  assert.equal(data.citations[0].videoId, String(video._id));
  assert.equal(data.citations[0].videoTitle, '資料庫第一講');
  assert.match(data.citations[0].jumpUrl, /youtube\.com\/watch\?v=abcdefghijk&t=\d+s/);
  assert.equal(data.quota.used, 1);
  assert.equal(data.quota.remaining, 4);
  assert.equal(data.runtime, undefined, 'students do not get runtime internals');

  const q = await h.models.Question.findById(data.questionId).lean();
  assert.equal(q.status, 'answered');
  assert.ok(q.sourceUsageLogId);
  assert.ok(await h.models.UsageLog.exists({ _id: q.sourceUsageLogId, event: 'ask' }));
});

test('a long question with pasted SQL is accepted', async () => {
  const { student, course } = await setup();
  const sql = 'SELECT o.id, c.name FROM orders o JOIN customers c ON o.customer_id = c.id WHERE c.id NOT IN (SELECT id FROM vip);';
  const question = `我寫了下面的查詢，想確認外來鍵 customer_id 會不會檢查參考的值真的存在：\n${sql}\n${'這樣寫對嗎？'.repeat(30)}`;
  assert.ok([...question].length > 200 && [...question].length <= 500);
  const res = await ask(student.token, course._id, `  ${question}   \n\n\n\n`);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.status, 'answered');
  const stored = await h.models.Question.findById(res.body.data.questionId).lean();
  assert.equal(stored.question, question, 'line breaks of pasted code are kept; outer blank space is trimmed');
});

test('off-topic questions get the fixed no-answer reply', async () => {
  const { student, course } = await setup();
  const res = await ask(student.token, course._id, '明天會下雨嗎');
  assert.equal(res.body.data.status, 'no_match');
  assert.equal(res.body.data.answer, NO_ANSWER_TEXT);
  assert.deepEqual(res.body.data.citations, []);
});

test('validation: empty, too long, broken encoding', async () => {
  const { student, course } = await setup();
  assert.equal((await ask(student.token, course._id, '   ')).body.error.code, 'VALIDATION_ERROR');
  assert.equal(h.env.qa.maxQuestionLength, 500);
  const long = await ask(student.token, course._id, '問'.repeat(501));
  assert.equal(long.body.error.code, 'QUESTION_TOO_LONG');
  assert.equal(long.body.error.details.maxLength, 500);
  // Emoji are one character each, as the student counts them.
  assert.equal((await ask(student.token, course._id, '🙂'.repeat(501))).body.error.code, 'QUESTION_TOO_LONG');
  const broken = await ask(student.token, course._id, 'å¤–ä¾†éµ�');
  assert.equal(broken.body.error.code, 'QUESTION_ENCODING_INVALID');
  assert.equal(await h.models.Question.countDocuments(), 0, 'rejected input is not recorded');
});

test('the second identical question is served from the FAQ cache', async () => {
  const { student, course } = await setup();
  const first = await ask(student.token, course._id, '什麼是第三正規化');
  assert.equal(first.body.data.fromCache, null);
  const second = await ask(student.token, course._id, '什麼是第三正規化？');
  assert.equal(second.body.data.fromCache, 'exact');
  assert.equal(second.body.data.answer, first.body.data.answer);
  assert.deepEqual(second.body.data.citations, first.body.data.citations);
  const faq = await h.models.Faq.findOne({ courseId: course._id }).lean();
  assert.equal(faq.hitCount, 1);
});

test('daily limit: 5 per Taipei day, per-student override, failed questions do not count', async () => {
  const { student, course } = await setup();
  for (let i = 0; i < 5; i += 1) assert.equal((await ask(student.token, course._id, `交易特性 ${i}`)).status, 200);
  const blocked = await ask(student.token, course._id, '再一題');
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.error.code, 'DAILY_ASK_LIMIT_REACHED');
  assert.equal(blocked.body.error.details.limit, 5);

  await h.models.Question.updateOne({ userId: student.user._id }, { $set: { status: 'failed' } });
  assert.equal((await ask(student.token, course._id, '失敗的不算')).status, 200);

  await h.models.User.updateOne({ _id: student.user._id }, { $set: { dailyAskLimitOverride: -1 } });
  assert.equal((await ask(student.token, course._id, '無上限')).status, 200);
  const quota = await h.call('GET', '/api/qa/quota', { token: student.token });
  assert.equal(quota.body.data.unlimited, true);
});

test('LINE and web questions share one daily counter', async () => {
  const { student, course } = await setup();
  await h.models.User.updateOne({ _id: student.user._id }, { $set: { dailyAskLimitOverride: 2 } });
  await h.models.Question.create({ userId: student.user._id, courseId: course._id, question: 'line q', source: 'line', status: 'answered' });
  assert.equal((await ask(student.token, course._id, '外來鍵')).status, 200);
  assert.equal((await ask(student.token, course._id, '交易')).status, 429);
});

test('retrieval never crosses course boundaries', async () => {
  const { teacher, student, course } = await setup();
  const other = await h.createCourse(teacher.user, { title: '別的課' });
  await h.createProcessedVideo(other, teacher.user, ['機密考題：期末考會考紅黑樹的旋轉操作與平衡條件。']);
  const res = await ask(student.token, course._id, '期末考會考紅黑樹嗎');
  for (const citation of res.body.data.citations) {
    const video = await h.models.Video.findById(citation.videoId).lean();
    assert.equal(String(video.courseId), String(course._id));
  }
  assert.ok(!res.body.data.answer.includes('紅黑樹'));
  const denied = await ask(student.token, other._id, '紅黑樹');
  assert.equal(denied.status, 403);
});

test('unpublished course or revoked enrollment blocks asking', async () => {
  const { student, course } = await setup();
  await h.models.Course.updateOne({ _id: course._id }, { $set: { status: 'draft' } });
  assert.equal((await ask(student.token, course._id, '外來鍵')).status, 403);
  await h.models.Course.updateOne({ _id: course._id }, { $set: { status: 'published' } });
  await h.models.Enrollment.updateOne({ studentId: student.user._id }, { $set: { status: 'revoked' } });
  assert.equal((await ask(student.token, course._id, '外來鍵')).status, 403);
});

test('a course without processed segments answers no_match without retrieval', async () => {
  const teacher = await h.createUser('teacher');
  const student = await h.createUser('student');
  const course = await h.createCourse(teacher.user);
  await h.enroll(student.user, course);
  const res = await ask(student.token, course._id, '任何問題');
  assert.equal(res.body.data.status, 'no_match');
  const q = await h.models.Question.findById(res.body.data.questionId).lean();
  assert.equal(q.runtime.reason, 'empty_scope');
});

test('conversations: follow-ups are rewritten, history is kept, failed answers can be retried', async () => {
  const { student, course } = await setup();
  const conv = await h.call('POST', `/api/courses/${course._id}/conversations`, { token: student.token, body: {} });
  const cid = conv.body.data.id;
  const first = await h.call('POST', `/api/conversations/${cid}/messages`, { token: student.token, body: { content: '外來鍵的功能？' } });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.data.assistantMessage.status, 'completed');
  assert.ok(first.body.data.assistantMessage.sources.length >= 1);
  assert.equal(first.body.data.conversation.title, '外來鍵的功能？', 'unnamed conversation takes the first question as title');

  const follow = await h.call('POST', `/api/conversations/${cid}/messages`, { token: student.token, body: { content: '那它怎麼檢查？' } });
  assert.equal(follow.body.data.assistantMessage.status, 'completed');
  assert.ok(follow.body.data.assistantMessage.standaloneQuestion.includes('外來鍵'), 'referential follow-up is expanded for retrieval');
  assert.equal(await h.models.Faq.countDocuments({ question: '那它怎麼檢查？' }), 0, 'follow-ups never enter the FAQ cache');

  const standalone = await h.call('POST', `/api/conversations/${cid}/messages`, { token: student.token, body: { content: '什麼是主鍵與索引' } });
  assert.equal(standalone.body.data.assistantMessage.standaloneQuestion, null, 'a short but self-contained question is not merged with history');

  const failed = await h.models.Message.create({ conversationId: cid, role: 'user', content: '交易是什麼', status: 'completed' });
  const bad = await h.models.Message.create({ conversationId: cid, role: 'assistant', content: 'x', status: 'failed', replyToMessageId: failed._id, errorCode: 'ANSWER_GENERATION_FAILED' });
  const retry = await h.call('POST', `/api/conversations/${cid}/messages/${bad._id}/retry`, { token: student.token });
  assert.equal(retry.status, 200, JSON.stringify(retry.body));
  assert.equal(retry.body.data.assistantMessage.status, 'completed');
  const notFailed = await h.call('POST', `/api/conversations/${cid}/messages/${bad._id}/retry`, { token: student.token });
  assert.equal(notFailed.body.error.code, 'MESSAGE_RETRY_NOT_ALLOWED');

  const list = await h.call('GET', `/api/conversations/${cid}/messages`, { token: student.token });
  assert.equal(list.body.data.messages.length, 8);
  const other = await h.createUser('student');
  assert.equal((await h.call('GET', `/api/conversations/${cid}/messages`, { token: other.token })).status, 404);
  const del = await h.call('DELETE', `/api/conversations/${cid}`, { token: student.token });
  assert.equal(del.body.data.messagesDeleted, 8);
});

test('teachers and admins are not daily-limited and see runtime details', async () => {
  const { teacher, course } = await setup();
  for (let i = 0; i < 6; i += 1) assert.equal((await ask(teacher.token, course._id, `外來鍵 ${i}`)).status, 200);
  const res = await ask(teacher.token, course._id, 'ACID 是什麼');
  assert.ok(res.body.data.runtime);
  assert.equal(res.body.data.runtime.provider, 'template');
});
