'use strict';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

before(h.startServer);
after(h.stopServer);
beforeEach(h.resetDb);

test('teacher creates, updates and lists own courses; students cannot create', async () => {
  const { token: teacherToken } = await h.createUser('teacher');
  const { token: otherTeacher } = await h.createUser('teacher');
  const { token: studentToken } = await h.createUser('student');

  const created = await h.call('POST', '/api/courses', { token: teacherToken, body: { title: '資料結構', description: '堆疊與佇列' } });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.status, 'draft');
  const id = created.body.data.id;

  assert.equal((await h.call('POST', '/api/courses', { token: studentToken, body: { title: 'x' } })).status, 403);
  assert.equal((await h.call('POST', '/api/courses', { token: teacherToken, body: { title: '' } })).status, 400);

  const patch = await h.call('PATCH', `/api/courses/${id}`, { token: teacherToken, body: { status: 'published' } });
  assert.equal(patch.body.data.status, 'published');
  const foreign = await h.call('PATCH', `/api/courses/${id}`, { token: otherTeacher, body: { title: 'hack' } });
  assert.equal(foreign.status, 403);
  assert.equal(foreign.body.error.code, 'COURSE_MANAGE_DENIED');

  const list = await h.call('GET', '/api/courses', { token: otherTeacher });
  assert.equal(list.body.data.length, 0);
});

test('admin must name an active teacher when creating a course', async () => {
  const { token: adminToken } = await h.createUser('admin');
  const { user: teacher } = await h.createUser('teacher');
  const missing = await h.call('POST', '/api/courses', { token: adminToken, body: { title: 'AI' } });
  assert.equal(missing.status, 400);
  const ok = await h.call('POST', '/api/courses', { token: adminToken, body: { title: 'AI', teacherId: String(teacher._id) } });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.data.teacherId, String(teacher._id));
});

test('student access requires an active enrollment AND a published course', async () => {
  const { user: teacher } = await h.createUser('teacher');
  const { user: student, token } = await h.createUser('student');
  const course = await h.createCourse(teacher, { status: 'draft' });
  await h.createProcessedVideo(course, teacher, ['內容一']);

  assert.equal((await h.call('GET', `/api/courses/${course._id}`, { token })).status, 403);
  await h.enroll(student, course);
  const draft = await h.call('GET', `/api/courses/${course._id}`, { token });
  assert.equal(draft.status, 403);
  assert.equal(draft.body.error.code, 'COURSE_ACCESS_DENIED');

  await h.models.Course.updateOne({ _id: course._id }, { $set: { status: 'published' } });
  const ok = await h.call('GET', `/api/courses/${course._id}`, { token });
  assert.equal(ok.status, 200);
  const list = await h.call('GET', '/api/courses', { token });
  assert.deepEqual(list.body.data.map((c) => c.id), [String(course._id)]);
  const videos = await h.call('GET', `/api/courses/${course._id}/videos`, { token });
  assert.equal(videos.body.data.length, 1);
  assert.equal(videos.body.data[0].watched, false);
});

test('students only see completed videos', async () => {
  const { user: teacher, token: teacherToken } = await h.createUser('teacher');
  const { user: student, token } = await h.createUser('student');
  const course = await h.createCourse(teacher);
  await h.enroll(student, course);
  await h.createProcessedVideo(course, teacher, ['完成']);
  await h.createProcessedVideo(course, teacher, ['處理中'], { status: 'processing' });
  assert.equal((await h.call('GET', `/api/courses/${course._id}/videos`, { token })).body.data.length, 1);
  assert.equal((await h.call('GET', `/api/courses/${course._id}/videos`, { token: teacherToken })).body.data.length, 2);
});

test('enrollment assign / revoke / CSV import', async () => {
  const { user: teacher, token } = await h.createUser('teacher');
  const { user: student } = await h.createUser('student', { email: 'known@test.local' });
  await h.createUser('teacher', { email: 'teacher-row@test.local' });
  const course = await h.createCourse(teacher);
  const studentLogin = require('../src/services/auth.service').signAccessToken(student);

  const assigned = await h.call('POST', `/api/courses/${course._id}/enrollments`, { token, body: { email: 'KNOWN@test.local' } });
  assert.equal(assigned.status, 201);
  const unknown = await h.call('POST', `/api/courses/${course._id}/enrollments`, { token, body: { email: 'ghost@test.local' } });
  assert.equal(unknown.body.error.code, 'STUDENT_NOT_FOUND');

  await h.models.User.updateOne({ _id: student._id }, { $set: { activeCourseId: course._id } });
  const revoked = await h.call('DELETE', `/api/courses/${course._id}/enrollments/${student._id}`, { token });
  assert.equal(revoked.body.data.status, 'revoked');
  const after = await h.models.User.findById(student._id).lean();
  assert.equal(after.activeCourseId, null, 'LINE scope is cleared on revoke');
  assert.equal((await h.call('GET', `/api/courses/${course._id}`, { token: studentLogin })).status, 403);

  const csv = '姓名,Email,學號\n新同學,new1@test.local,A1234567\n,blank@test.local,A1\n舊同學,known@test.local,\n老師,teacher-row@test.local,T0001\n壞信箱,not-an-email,B12345\n重複,new1@test.local,A1234567\n短學號,short@test.local,12';
  const form = new FormData();
  form.append('file', new Blob([csv], { type: 'text/csv' }), 'students.csv');
  const imported = await h.call('POST', `/api/courses/${course._id}/enrollments/import`, { token, form });
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
  assert.equal(imported.body.data.summary.created, 1);
  assert.equal(imported.body.data.summary.enrolled, 2);
  const reasons = imported.body.data.skipped.map((s) => s.reason);
  assert.ok(reasons.includes('姓名空白'));
  assert.ok(reasons.includes('此帳號不是學生'));
  assert.ok(reasons.includes('Email 格式錯誤'));
  assert.ok(reasons.some((r) => r.includes('重複')));
  assert.ok(reasons.includes('學號過短'));
  const login = await h.call('POST', '/api/auth/login', { body: { email: 'new1@test.local', password: 'A1234567' } });
  assert.equal(login.status, 200, 'new students log in with their student number');
});

test('watch progress reaches 100% after 80% of every video', async () => {
  const { user: teacher } = await h.createUser('teacher');
  const { user: student, token } = await h.createUser('student');
  const course = await h.createCourse(teacher);
  await h.enroll(student, course);
  const v1 = await h.createProcessedVideo(course, teacher, ['a', 'b', 'c', 'd']); // 120 s
  const v2 = await h.createProcessedVideo(course, teacher, ['e', 'f']); // 60 s
  const open = await h.call('POST', `/api/courses/${course._id}/videos/${v1._id}/open`, { token });
  assert.equal(open.body.data.recorded, true);
  const partial = await h.call('POST', `/api/courses/${course._id}/videos/${v1._id}/progress`, { token, body: { watchedSec: 30, positionSec: 60 } });
  assert.equal(partial.body.data.watched, false);
  const done = await h.call('POST', `/api/courses/${course._id}/videos/${v1._id}/progress`, { token, body: { watchedSec: 40, positionSec: 100 } });
  assert.equal(done.body.data.watched, true);
  assert.equal(done.body.data.progress, 50);
  const second = await h.call('POST', `/api/courses/${course._id}/videos/${v2._id}/progress`, { token, body: { watchedSec: 60, completed: true } });
  assert.equal(second.body.data.progress, 100);
  const logs = await h.models.UsageLog.countDocuments({ userId: student._id, event: 'watch' });
  assert.equal(logs, 3);
});

test('course deletion cascades but keeps questions and usage logs', async () => {
  const { user: teacher, token } = await h.createUser('teacher');
  const { user: student, token: studentToken } = await h.createUser('student');
  const course = await h.createCourse(teacher);
  await h.enroll(student, course);
  const video = await h.createProcessedVideo(course, teacher, ['外來鍵維持參考完整性']);
  const ask = await h.call('POST', '/api/qa/ask', { token: studentToken, body: { courseId: String(course._id), question: '外來鍵是什麼' } });
  assert.equal(ask.status, 200);
  const conv = await h.call('POST', `/api/courses/${course._id}/conversations`, { token: studentToken, body: {} });
  assert.equal(conv.status, 201);
  await h.models.User.updateOne({ _id: student._id }, { $set: { activeCourseId: course._id } });

  const del = await h.call('DELETE', `/api/courses/${course._id}`, { token });
  assert.equal(del.status, 200, JSON.stringify(del.body));
  assert.equal(del.body.data.videosDeleted, 1);
  assert.equal(await h.models.Course.countDocuments(), 0);
  assert.equal(await h.models.Video.countDocuments(), 0);
  assert.equal(await h.models.VideoSegment.countDocuments({ videoId: String(video._id) }), 0);
  assert.equal(await h.models.Enrollment.countDocuments(), 0);
  assert.equal(await h.models.Conversation.countDocuments(), 0);
  assert.equal(await h.models.Faq.countDocuments(), 0);
  assert.equal(await h.models.Question.countDocuments(), 1, 'questions are audit history');
  assert.ok((await h.models.UsageLog.countDocuments()) >= 1);
  assert.equal((await h.models.User.findById(student._id).lean()).activeCourseId, null);
});

test('mounting a video from another course shares it without copying', async () => {
  const { user: teacher, token } = await h.createUser('teacher');
  const { user: student, token: studentToken } = await h.createUser('student');
  const source = await h.createCourse(teacher);
  const target = await h.createCourse(teacher);
  await h.enroll(student, target);
  const video = await h.createProcessedVideo(source, teacher, ['正規化可以減少資料重複與更新異常']);

  const mountable = await h.call('GET', `/api/courses/${target._id}/videos/mountable`, { token });
  assert.equal(mountable.body.data.length, 1);
  const attach = await h.call('POST', `/api/courses/${target._id}/videos/${video._id}/attach`, { token });
  assert.equal(attach.status, 201);
  assert.equal(attach.body.data.mounted, true);
  const again = await h.call('POST', `/api/courses/${target._id}/videos/${video._id}/attach`, { token });
  assert.equal(again.body.error.code, 'VIDEO_ALREADY_IN_COURSE');

  const ask = await h.call('POST', '/api/qa/ask', { token: studentToken, body: { courseId: String(target._id), question: '正規化的目的' } });
  assert.equal(ask.body.data.status, 'answered');
  assert.equal(ask.body.data.citations[0].videoId, String(video._id));

  const primary = await h.call('DELETE', `/api/courses/${source._id}/videos/${video._id}/attach`, { token });
  assert.equal(primary.body.error.code, 'CANNOT_DETACH_PRIMARY_VIDEO');
  const detach = await h.call('DELETE', `/api/courses/${target._id}/videos/${video._id}/attach`, { token });
  assert.equal(detach.status, 200);
  assert.equal(await h.models.Faq.countDocuments({ courseId: target._id }), 0, 'FAQ cache cleared on detach');
});
