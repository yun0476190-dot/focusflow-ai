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

/** Pretends the previous progress report of every video arrived `seconds` ago. */
async function ageWatchReports(student, course, seconds) {
  const at = new Date(Date.now() - seconds * 1000);
  await h.models.Enrollment.updateOne({ studentId: student._id, courseId: course._id }, { $set: { 'videoStates.$[].lastReportAt': at } });
}

test('watch progress counts the stretches actually played, 80% of every video', async () => {
  const { user: teacher } = await h.createUser('teacher');
  const { user: student, token } = await h.createUser('student');
  const course = await h.createCourse(teacher);
  await h.enroll(student, course);
  const v1 = await h.createProcessedVideo(course, teacher, ['a', 'b', 'c', 'd']); // 120 s
  const v2 = await h.createProcessedVideo(course, teacher, ['e', 'f']); // 60 s
  const progress = (video, body) => h.call('POST', `/api/courses/${course._id}/videos/${video._id}/progress`, { token, body });
  const open = await h.call('POST', `/api/courses/${course._id}/videos/${v1._id}/open`, { token });
  assert.equal(open.body.data.recorded, true);

  const first = await progress(v1, { watchedSec: 15, positionSec: 15, ranges: [[0, 15]] });
  assert.equal(first.body.data.watched, false);
  assert.equal(first.body.data.watchedPercent, 12);
  assert.equal(first.body.data.resumeSec, 15);
  await ageWatchReports(student, course, 30);
  const more = await progress(v1, { watchedSec: 30, positionSec: 45, ranges: [[15, 45]] });
  assert.equal(more.body.data.watchedPercent, 37);
  await ageWatchReports(student, course, 30);
  // Replaying the same stretch adds nothing; the stretch after it does.
  await progress(v1, { watchedSec: 20, positionSec: 30, ranges: [[10, 30]] });
  await ageWatchReports(student, course, 30);
  const done = await progress(v1, { watchedSec: 50, positionSec: 100, ranges: [[45, 100]] });
  assert.equal(done.body.data.watched, true, JSON.stringify(done.body));
  assert.equal(done.body.data.progress, 50);
  assert.equal(done.body.data.resumeSec, 100);

  const videos = await h.call('GET', `/api/courses/${course._id}/videos`, { token });
  const listed = new Map(videos.body.data.map((v) => [v.id, v]));
  assert.equal(listed.get(String(v1._id)).watched, true);
  assert.equal(listed.get(String(v1._id)).resumeSec, 100);
  assert.equal(listed.get(String(v2._id)).watched, false);
  assert.equal(listed.get(String(v2._id)).resumeSec, null);

  await ageWatchReports(student, course, 60);
  const second = await progress(v2, { watchedSec: 55, positionSec: 60, ranges: [[0, 55]] });
  assert.equal(second.body.data.progress, 100);
  assert.equal(second.body.data.resumeSec, null, 'the end of a video is not a resume point');
  const logs = await h.models.UsageLog.countDocuments({ userId: student._id, event: 'watch' });
  assert.equal(logs, 5, 'every report with playing time is a usage event');
});

test('watch ranges: merging, uncovered parts, the credit budget and resume points', () => {
  const { normalizeRanges, mergeRanges, addRanges, creditBudget, resumePoint, watchedPercent } = require('../src/utils/watchRanges');
  assert.deepEqual(normalizeRanges([[5, 1], [-3, 4], ['x', 9], { start: 10, end: 200 }], 100), [
    { start: 0, end: 4 },
    { start: 10, end: 100 },
  ]);
  assert.deepEqual(mergeRanges([{ start: 10, end: 20 }, { start: 0, end: 5 }, { start: 20.5, end: 30 }]), [
    { start: 0, end: 5 },
    { start: 10, end: 30 },
  ]);
  const added = addRanges([{ start: 0, end: 10 }], [{ start: 5, end: 40 }], 20);
  assert.deepEqual(added, { ranges: [{ start: 0, end: 30 }], addedSec: 20 }, 'only uncovered seconds spend the budget');
  const now = new Date('2026-12-11T10:00:00Z');
  assert.equal(creditBudget(null, now), 60);
  assert.equal(creditBudget(new Date('2026-12-11T09:59:50Z'), now), 30);
  assert.equal(creditBudget(new Date('2026-12-10T10:00:00Z'), now), 360, 'a long pause earns no more than two minutes');
  assert.equal(resumePoint(5, 600), null);
  assert.equal(resumePoint(300.7, 600), 300);
  assert.equal(resumePoint(590, 600), null);
  assert.equal(watchedPercent(50, 0), null);
  assert.equal(watchedPercent(130, 120), 100);
});

test('jumping to the end, `completed: true` or a forged long range does not mark a video watched', async () => {
  const { user: teacher } = await h.createUser('teacher');
  const { user: student, token } = await h.createUser('student');
  const course = await h.createCourse(teacher);
  await h.enroll(student, course);
  const video = await h.createProcessedVideo(course, teacher, ['a', 'b', 'c', 'd']); // 120 s
  const progress = (body) => h.call('POST', `/api/courses/${course._id}/videos/${video._id}/progress`, { token, body });

  const dragged = await progress({ watchedSec: 2, positionSec: 118, ranges: [[0, 2]] });
  assert.equal(dragged.body.data.watched, false);
  assert.equal((await progress({ watchedSec: 1, positionSec: 120, completed: true })).body.data.watched, false);
  // One request claiming the whole video: only what fits in the time since the last report counts.
  const forged = await progress({ watchedSec: 120, positionSec: 120, ranges: [[0, 120]] });
  assert.equal(forged.body.data.watched, false);
  assert.ok(forged.body.data.watchedPercent < 10, `credited ${forged.body.data.watchedPercent}%`);
  await ageWatchReports(student, course, 20); // 20 s of wall-clock time earns at most 60 s of video
  const capped = await progress({ watchedSec: 120, positionSec: 120, ranges: [[0, 120]] });
  assert.equal(capped.body.data.watched, false);
  assert.ok(capped.body.data.watchedPercent <= 55, `credited ${capped.body.data.watchedPercent}%`);
  const enrollment = await h.models.Enrollment.findOne({ studentId: student._id, courseId: course._id }).lean();
  assert.equal(enrollment.progress, 0);
  assert.equal(enrollment.videoStates.length, 1);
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
