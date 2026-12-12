'use strict';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const { computeLineSignature } = require('../src/middleware/lineSignature.middleware');
const lineClient = require('../src/services/lineClient.service');
const lineService = require('../src/services/line.service');

before(h.startServer);
after(h.stopServer);
beforeEach(async () => {
  await h.resetDb();
  lineClient.outbox.length = 0;
});

const LINE_USER = 'U1234567890abcdef1234567890abcdef';

async function sendEvents(events) {
  const raw = JSON.stringify({ destination: 'Ubot', events });
  const res = await h.call('POST', '/api/line/webhook', {
    raw,
    headers: { 'content-type': 'application/json', 'x-line-signature': computeLineSignature(Buffer.from(raw), process.env.LINE_CHANNEL_SECRET) },
  });
  await lineService.drainBackground();
  return res;
}

const textEvent = (text, userId = LINE_USER) => ({
  type: 'message',
  mode: 'active',
  replyToken: `rt-${Math.random()}`,
  source: { type: 'user', userId },
  message: { type: 'text', id: '1', text },
});

function lastReply() {
  const replies = lineClient.outbox.filter((m) => m.path === '/v2/bot/message/reply');
  return replies[replies.length - 1]?.body.messages[0];
}

async function setup() {
  const teacher = await h.createUser('teacher');
  const student = await h.createUser('student', { name: '小華' });
  const course = await h.createCourse(teacher.user, { title: '資料庫' });
  const course2 = await h.createCourse(teacher.user, { title: '演算法' });
  await h.enroll(student.user, course);
  await h.enroll(student.user, course2);
  await h.createProcessedVideo(course, teacher.user, ['外來鍵的功能是維持參考完整性。', '索引可以加速查詢但會拖慢寫入。'], { youtubeVideoId: 'abcdefghijk', sourceType: 'youtube' });
  return { teacher, student, course, course2 };
}

test('webhook signature is verified over the raw body', async () => {
  const missing = await h.call('POST', '/api/line/webhook', { body: { events: [] } });
  assert.equal(missing.status, 401);
  assert.equal(missing.body.error.code, 'LINE_SIGNATURE_MISSING');
  const raw = JSON.stringify({ events: [] });
  const bad = await h.call('POST', '/api/line/webhook', { raw, headers: { 'content-type': 'application/json', 'x-line-signature': 'AAAA' } });
  assert.equal(bad.body.error.code, 'LINE_SIGNATURE_INVALID');
  const tampered = await h.call('POST', '/api/line/webhook', {
    raw: `${raw} `,
    headers: { 'content-type': 'application/json', 'x-line-signature': computeLineSignature(Buffer.from(raw), process.env.LINE_CHANNEL_SECRET) },
  });
  assert.equal(tampered.status, 401);
  assert.equal((await sendEvents([])).status, 200);
});

test('unbound users are told how to bind', async () => {
  await sendEvents([textEvent('外來鍵是什麼')]);
  assert.match(lastReply().text, /綁定碼/);
});

test('bind with a course-scoped token, then ask; history is kept to 8 messages', async () => {
  const { student, course } = await setup();
  const token = await h.call('POST', '/api/line/bind-token', { token: student.token, body: { courseId: String(course._id) } });
  assert.equal(token.status, 201);
  assert.match(token.body.data.bindMessage, /^BIND:[a-f0-9]{64}:COURSE:[a-f0-9]{24}$/);
  assert.match(token.body.data.lineMessageUrl, /^https:\/\/line\.me\/R\/oaMessage\//);

  await sendEvents([textEvent(token.body.data.bindMessage)]);
  assert.match(lastReply().text, /綁定成功/);
  assert.match(lastReply().text, /資料庫/);
  const status = await h.call('GET', '/api/line/status', { token: student.token });
  assert.equal(status.body.data.bound, true);
  assert.equal(status.body.data.activeCourse.title, '資料庫');

  await sendEvents([textEvent(token.body.data.bindMessage)]);
  assert.match(lastReply().text, /無效或已過期/, 'tokens are single-use');

  await sendEvents([textEvent('外來鍵的功能是什麼')]);
  const answer = lastReply().text;
  assert.match(answer, /參考影片片段/);
  assert.match(answer, /https:\/\/youtu\.be\/abcdefghijk\?t=\d+/);
  const q = await h.models.Question.findOne({ userId: student.user._id }).lean();
  assert.equal(q.source, 'line');

  for (let i = 0; i < 5; i += 1) await sendEvents([textEvent(`索引會拖慢寫入嗎 ${i}`)]);
  const user = await h.models.User.findById(student.user._id).lean();
  assert.ok(user.lineConversationHistory.length <= 8);
  assert.match(lastReply().text, /提問次數已用完|今日剩餘提問/);
});

test('plain token binding asks for a course; postback switches course', async () => {
  const { student, course2 } = await setup();
  const token = await h.call('POST', '/api/line/bind-token', { token: student.token, body: {} });
  await sendEvents([textEvent(token.body.data.token)]);
  const prompt = lastReply();
  assert.equal(prompt.type, 'template');
  assert.equal(prompt.template.type, 'buttons');
  assert.equal(prompt.template.actions.length, 2);

  await sendEvents([textEvent('外來鍵')]);
  assert.equal(lastReply().type, 'template', 'asking without a course re-prompts the selection');

  const data = `action=select_course&courseId=${course2._id}`;
  await sendEvents([{ type: 'postback', replyToken: 'rt', source: { type: 'user', userId: LINE_USER }, postback: { data } }]);
  assert.match(lastReply().text, /已切換到課程：演算法/);

  await sendEvents([textEvent('切換課程')]);
  assert.equal(lastReply().type, 'template');
  await sendEvents([textEvent('額度')]);
  assert.match(lastReply().text, /剩餘/);
});

test('a LINE account cannot be bound to two FocusFlow accounts; unbind works', async () => {
  const { student } = await setup();
  const other = await h.createUser('student');
  const t1 = await h.call('POST', '/api/line/bind-token', { token: student.token, body: {} });
  await sendEvents([textEvent(t1.body.data.token)]);
  const t2 = await h.call('POST', '/api/line/bind-token', { token: other.token, body: {} });
  await sendEvents([textEvent(t2.body.data.token)]);
  assert.match(lastReply().text, /已綁定其他/);
  const unbind = await h.call('DELETE', '/api/line/binding', { token: student.token });
  assert.equal(unbind.body.data.bound, false);
  const doc = await h.models.User.findById(student.user._id).lean();
  assert.equal(doc.lineUserId, undefined);
});

test('revoking enrollment removes the LINE course scope', async () => {
  const { teacher, student, course } = await setup();
  const token = await h.call('POST', '/api/line/bind-token', { token: student.token, body: { courseId: String(course._id) } });
  await sendEvents([textEvent(token.body.data.bindMessage)]);
  await h.call('DELETE', `/api/courses/${course._id}/enrollments/${student.user._id}`, { token: teacher.token });
  await sendEvents([textEvent('外來鍵是什麼')]);
  assert.equal(lastReply().type, 'template', 'student must pick an accessible course again');
});

test('teachers cannot create bind tokens', async () => {
  const { teacher } = await setup();
  assert.equal((await h.call('POST', '/api/line/bind-token', { token: teacher.token, body: {} })).status, 403);
});

/* ---------------------------------------------------------------- web simulator */

const { env } = require('../src/config/env');

const simulate = (token, body) => h.call('POST', '/api/line/simulator', { token, body });

test('the simulator runs the real LINE flow and returns replies instead of sending them', async () => {
  const { student, course, course2 } = await setup();

  const welcome = await simulate(student.token, { type: 'follow' });
  assert.equal(welcome.status, 200);
  assert.match(welcome.body.data.messages[0].text, /綁定碼/);
  assert.equal(welcome.body.data.status.simulator, true);

  const unbound = await simulate(student.token, { text: '外來鍵是什麼' });
  assert.match(unbound.body.data.messages[0].text, /綁定碼/);

  const token = await h.call('POST', '/api/line/bind-token', { token: student.token, body: { courseId: String(course._id) } });
  const bound = await simulate(student.token, { text: token.body.data.bindMessage });
  assert.match(bound.body.data.messages[0].text, /綁定成功/);
  assert.equal(bound.body.data.status.bound, true);
  assert.equal(bound.body.data.status.simulated, true);
  assert.equal(bound.body.data.status.activeCourse.title, '資料庫');

  const answer = await simulate(student.token, { text: '外來鍵的功能是什麼' });
  assert.match(answer.body.data.messages[0].text, /參考影片片段/);
  const q = await h.models.Question.findOne({ userId: student.user._id }).lean();
  assert.equal(q.source, 'line');

  const picker = await simulate(student.token, { text: '切換課程' });
  assert.equal(picker.body.data.messages[0].type, 'template');
  const switched = await simulate(student.token, { type: 'postback', data: `action=select_course&courseId=${course2._id}` });
  assert.match(switched.body.data.messages[0].text, /已切換到課程：演算法/);
  assert.equal(switched.body.data.status.activeCourse.title, '演算法');

  assert.deepEqual(lineClient.outbox, [], 'simulated replies never reach the LINE API path');
});

test('the simulator binds only the signed-in student and validates input', async () => {
  const { student } = await setup();
  const other = await h.createUser('student');
  const othersToken = await h.call('POST', '/api/line/bind-token', { token: other.token, body: {} });
  const stolen = await simulate(student.token, { text: othersToken.body.data.token });
  assert.match(stolen.body.data.messages[0].text, /無效或已過期/);
  const otherDoc = await h.models.User.findById(other.user._id).lean();
  assert.equal(otherDoc.lineUserId, undefined);

  assert.equal((await simulate(student.token, { text: '   ' })).status, 400);
  assert.equal((await simulate(student.token, { text: 'x'.repeat(501) })).status, 400);
  assert.equal((await simulate(student.token, { type: 'image' })).status, 400);
  const teacher = await h.createUser('teacher');
  assert.equal((await simulate(teacher.token, { text: '說明' })).status, 403);
});

test('the simulator turns itself off once the Messaging API is configured', async () => {
  const { student } = await setup();
  const saved = env.line.channelAccessToken;
  env.line.channelAccessToken = 'configured-token';
  try {
    const res = await simulate(student.token, { text: '說明' });
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'LINE_SIMULATOR_DISABLED');
    const status = await h.call('GET', '/api/line/status', { token: student.token });
    assert.equal(status.body.data.simulator, false);
  } finally {
    env.line.channelAccessToken = saved;
  }
});

test('LINE replies turn the Markdown of web answers into plain text', () => {
  const { markdownToPlainText } = require('../src/utils/markdownText');
  const answer = [
    '### 重點整理',
    '**外來鍵**會檢查參考的值，例如 `customer_id`：',
    '- 維持*參考完整性*',
    '* 刪除時可設定 CASCADE',
    '1. 第一步',
    '',
    '| 特性 | 說明 |',
    '| --- | :---: |',
    '| 原子性 | 全做或全不做 |',
    '---',
    '```sql',
    'SELECT * FROM orders;',
    '```',
    '參考 [講義](https://example.edu/notes)',
  ].join('\n');
  assert.equal(
    markdownToPlainText(answer),
    [
      '重點整理',
      '外來鍵會檢查參考的值，例如 customer_id：',
      '• 維持參考完整性',
      '• 刪除時可設定 CASCADE',
      '1. 第一步',
      '',
      '特性｜說明',
      '原子性｜全做或全不做',
      '',
      'SELECT * FROM orders;',
      '參考 講義（https://example.edu/notes）',
    ].join('\n'),
  );
  assert.equal(markdownToPlainText('a * b * c 與 2*3*4'), 'a * b * c 與 2*3*4', 'lone asterisks are left alone');
});

test('LINE: teacher answers are free, and similar ones are offered as quick replies', async () => {
  const { teacher, student, course } = await setup();
  await h.call('POST', `/api/courses/${course._id}/faqs`, { token: teacher.token, body: { question: '期中考考哪些範圍？', answer: '**第 1–4 講**，含 JOIN。' } });
  const token = await h.call('POST', '/api/line/bind-token', { token: student.token, body: { courseId: String(course._id) } });
  await sendEvents([textEvent(token.body.data.bindMessage)]);
  await h.models.User.updateOne({ _id: student.user._id }, { dailyAskLimitOverride: 0 });

  await sendEvents([textEvent('期中考範圍是什麼')]);
  assert.match(lastReply().text, /老師認證的回答：\n第 1–4 講，含 JOIN。/);
  assert.match(lastReply().text, /今日剩餘提問：0 次（老師認證的回答不扣次數）/);

  await sendEvents([textEvent('考試範圍')]);
  const refused = lastReply();
  assert.match(refused.text, /提問次數已用完/);
  assert.match(refused.text, /老師回答過相似的問題[\s\S]*• 期中考考哪些範圍？/);
  assert.deepEqual(refused.quickReply.items.map((item) => item.action), [{ type: 'message', label: '期中考考哪些範圍？', text: '期中考考哪些範圍？' }]);
});
