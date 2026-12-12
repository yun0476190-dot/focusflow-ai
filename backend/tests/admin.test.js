'use strict';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

before(h.startServer);
after(h.stopServer);
beforeEach(h.resetDb);

test('admin console endpoints are admin-only', async () => {
  const { token: teacherToken } = await h.createUser('teacher');
  for (const url of ['/api/admin/stats', '/api/admin/users', '/api/admin/videos', '/api/admin/events', '/api/admin/system-status', '/api/admin/feedback']) {
    assert.equal((await h.call('GET', url, { token: teacherToken })).status, 403, url);
  }
});

test('overview, users, events and questions', async () => {
  const { token, user: admin } = await h.createUser('admin');
  const teacher = await h.createUser('teacher');
  const student = await h.createUser('student');
  const course = await h.createCourse(teacher.user);
  await h.enroll(student.user, course);
  await h.createProcessedVideo(course, teacher.user, ['交易具有原子性與持久性']);
  await h.call('POST', '/api/qa/ask', { token: student.token, body: { courseId: String(course._id), question: '交易的原子性' } });

  const stats = await h.call('GET', '/api/admin/stats', { token });
  assert.equal(stats.status, 200);
  assert.equal(stats.body.data.users.students, 1);
  assert.equal(stats.body.data.questionsToday, 1);
  assert.equal(stats.body.data.videos.completed, 1);

  const users = await h.call('GET', '/api/admin/users?role=student', { token });
  assert.equal(users.body.data.total, 1);
  const created = await h.call('POST', '/api/admin/users', { token, body: { name: '新老師', email: 'nt@test.local', password: 'Password123!', role: 'teacher' } });
  assert.equal(created.status, 201);

  const limit = await h.call('PATCH', `/api/admin/users/${student.user._id}`, { token, body: { dailyAskLimitOverride: 10 } });
  assert.equal(limit.body.data.dailyAskLimitOverride, 10);
  const teacherLimit = await h.call('PATCH', `/api/admin/users/${teacher.user._id}`, { token, body: { dailyAskLimitOverride: 10 } });
  assert.equal(teacherLimit.status, 400);
  const demote = await h.call('PATCH', `/api/admin/users/${teacher.user._id}`, { token, body: { role: 'student' } });
  assert.equal(demote.body.error.code, 'TEACHER_HAS_COURSES');
  const self = await h.call('PATCH', `/api/admin/users/${admin._id}`, { token, body: { isActive: false } });
  assert.equal(self.body.error.code, 'CANNOT_MODIFY_SELF');
  const deactivate = await h.call('PATCH', `/api/admin/users/${student.user._id}`, { token, body: { isActive: false } });
  assert.equal(deactivate.body.data.isActive, false);
  assert.equal((await h.call('GET', '/api/auth/me', { token: student.token })).status, 401);

  const events = await h.call('GET', '/api/admin/events?event=ask', { token });
  assert.equal(events.body.data.items.length, 1);
  const questions = await h.call('GET', '/api/admin/questions', { token });
  assert.equal(questions.body.data.items[0].question, '交易的原子性');

  const status = await h.call('GET', '/api/admin/system-status', { token });
  assert.equal(status.body.data.database.state, 'connected');
  assert.ok(Array.isArray(status.body.data.warnings));
  assert.equal(status.body.data.retrieval.segments.total, 1);
});

test('broadcast notifications reach active students; read / read-all', async () => {
  const { token } = await h.createUser('admin');
  const s1 = await h.createUser('student');
  await h.createUser('student', { isActive: false });
  const res = await h.call('POST', '/api/admin/notifications', { token, body: { title: '系統維護', content: '今晚 23:00 維護', urgent: true } });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.recipients, 1);
  const list = await h.call('GET', '/api/notifications', { token: s1.token });
  assert.equal(list.body.data.unreadCount, 1);
  assert.equal(list.body.data.items[0].urgent, true);
  await h.call('POST', `/api/notifications/${list.body.data.items[0].id}/read`, { token: s1.token });
  assert.equal((await h.call('GET', '/api/notifications', { token: s1.token })).body.data.unreadCount, 0);
  assert.equal((await h.call('POST', '/api/notifications/read-all', { token: s1.token })).status, 200);
});

test('feedback with screenshots, visible to owner and admin only', async () => {
  const { token: adminToken } = await h.createUser('admin');
  const student = await h.createUser('student');
  const other = await h.createUser('student');
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 7)]);
  const form = new FormData();
  form.append('category', 'ai_qa');
  form.append('severity', 'partial');
  form.append('description', 'AI 回答的時間點不對');
  form.append('attachments', new Blob([png], { type: 'image/png' }), 'shot.png');
  const created = await h.call('POST', '/api/feedback', { token: student.token, form });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const attachmentUrl = created.body.data.attachments[0].url;
  assert.equal((await h.call('GET', attachmentUrl, { token: student.token })).status, 200);
  assert.equal((await h.call('GET', attachmentUrl, { token: other.token })).status, 404);
  assert.equal((await h.call('GET', attachmentUrl, { token: adminToken })).headers.get('content-type'), 'image/png');

  const bad = new FormData();
  bad.append('category', 'nope');
  bad.append('severity', 'minor');
  bad.append('description', 'x');
  assert.equal((await h.call('POST', '/api/feedback', { token: student.token, form: bad })).status, 400);

  const list = await h.call('GET', '/api/admin/feedback', { token: adminToken });
  assert.equal(list.body.data.counts.open, 1);
  const updated = await h.call('PATCH', `/api/admin/feedback/${created.body.data.id}`, { token: adminToken, body: { status: 'resolved', adminNote: '已修正' } });
  assert.equal(updated.body.data.status, 'resolved');
  const mine = await h.call('GET', '/api/feedback/mine', { token: student.token });
  assert.equal(mine.body.data[0].adminNote, '已修正');
});

test('teacher and student statistics', async () => {
  const teacher = await h.createUser('teacher');
  const student = await h.createUser('student');
  const course = await h.createCourse(teacher.user);
  await h.enroll(student.user, course);
  await h.createProcessedVideo(course, teacher.user, ['正規化減少資料重複']);
  await h.call('POST', '/api/qa/ask', { token: student.token, body: { courseId: String(course._id), question: '正規化的目的' } });
  const overview = await h.call('GET', '/api/stats/teacher', { token: teacher.token });
  assert.equal(overview.body.data.courseCount, 1);
  assert.equal(overview.body.data.questions.total, 1);
  const detail = await h.call('GET', `/api/stats/teacher?courseId=${course._id}`, { token: teacher.token });
  assert.equal(detail.body.data.students[0].questionCount, 1);
  assert.equal(detail.body.data.hotQuestions[0].question, '正規化的目的');
  assert.equal(detail.body.data.questions.daily.length, 14);
  const mine = await h.call('GET', '/api/stats/student', { token: student.token });
  assert.equal(mine.body.data.quota.used, 1);
  assert.equal(mine.body.data.courseCount, 1);
  assert.equal((await h.call('GET', '/api/stats/teacher', { token: student.token })).status, 403);
});

test('health and public config need no login', async () => {
  const health = await h.call('GET', '/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.data.status, 'ok');
  const config = await h.call('GET', '/api/config/public');
  assert.equal(config.body.data.maxQuestionLength, 500);
  assert.equal(config.body.data.lineBotBasicId, '@focusflow');
  const unknown = await h.call('GET', '/api/nope');
  assert.ok([401, 404].includes(unknown.status));
});
