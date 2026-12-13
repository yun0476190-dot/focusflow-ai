'use strict';
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const { dayKey, computeStreak, nagLevel, nagMessage } = require('../src/utils/streak');
const focus = require('../src/services/focus.service');
const lineClient = require('../src/services/lineClient.service');

before(() => h.startServer());
after(() => h.stopServer());
beforeEach(() => h.resetDb());

const overview = (token) => h.call('GET', '/api/focus', { token });

/** The first report may credit 60 s of video, the next one another 60 s after 20 s of wall-clock time. */
async function watchWholeVideo(student, course, video) {
  const progress = (body) => h.call('POST', `/api/courses/${course._id}/videos/${video._id}/progress`, { token: student.token, body });
  await progress({ watchedSec: 20, positionSec: 60, ranges: [[0, 60]] });
  const at = new Date(Date.now() - 20 * 1000);
  await h.models.Enrollment.updateOne({ studentId: student.user._id, courseId: course._id }, { $set: { 'videoStates.$[].lastReportAt': at } });
  return progress({ watchedSec: 20, positionSec: 120, ranges: [[60, 120]] });
}

test('台北時間跨日', () => {
  assert.equal(dayKey(new Date('2026-01-01T15:59:59Z')), '2026-01-01');
  assert.equal(dayKey(new Date('2026-01-01T16:00:00Z')), '2026-01-02');
});

test('連續天數', () => {
  assert.equal(computeStreak([], '2026-01-03'), 0);
  assert.equal(computeStreak(['2026-01-01', '2026-01-02'], '2026-01-03'), 2);
  assert.equal(computeStreak(['2026-01-02', '2026-01-03', '2026-01-03'], '2026-01-03'), 2);
  assert.equal(computeStreak(['2026-01-01'], '2026-01-03'), 0);
});

test('提醒等級', () => {
  const at = (hour) => nagLevel(new Date(`2026-01-01T${hour}:00:00+08:00`));
  assert.deepEqual([at('17'), at('18'), at('21'), at('23')], [0, 1, 2, 3]);
});

test('提醒文案：有連續紀錄時提天數，沒有時不提', () => {
  assert.match(nagMessage(2, 3).content, /連續 3 天/);
  assert.doesNotMatch(nagMessage(2, 0).content, /連續|第一步/);
  assert.doesNotMatch(nagMessage(3, 0).content, /連續|第一步/);
});

test('計時：只限學生、一次一個、時間到才算完成，完成即自動打卡', async () => {
  const student = await h.createUser('student');
  const teacher = await h.createUser('teacher');
  assert.equal((await overview(teacher.token)).status, 403);

  let res = await overview(student.token);
  assert.equal(res.status, 200);
  assert.deepEqual(
    { checkedIn: res.body.data.checkedIn, reason: res.body.data.checkInReason, streak: res.body.data.streak, nag: res.body.data.nagEnabled },
    { checkedIn: false, reason: null, streak: 0, nag: false },
  );

  assert.equal((await h.call('POST', '/api/focus/start', { token: student.token, body: { minutes: 0 } })).status, 400);
  const both = await Promise.all([
    h.call('POST', '/api/focus/start', { token: student.token, body: { minutes: 25, label: '複習' } }),
    h.call('POST', '/api/focus/start', { token: student.token, body: { minutes: 50 } }),
  ]);
  assert.deepEqual(both.map((r) => r.status), [200, 200]);
  assert.equal(await h.models.FocusSession.countDocuments({ status: 'active' }), 1);

  res = await h.call('POST', '/api/focus/finish', { token: student.token, body: {} });
  assert.equal(res.status, 400, 'finishing early is refused');

  await h.models.FocusSession.updateOne({ status: 'active' }, { startedAt: new Date(Date.now() - 60 * 60000) });
  res = await h.call('POST', '/api/focus/finish', { token: student.token, body: {} });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.active, null);
  assert.ok([25, 50].includes(res.body.data.todayMinutes));
  assert.equal(res.body.data.checkedIn, true);
  assert.equal(res.body.data.checkInReason, 'focus');
  assert.equal(res.body.data.streak, 1);
});

test('放棄的計時不算打卡；沒有手動打卡按鈕', async () => {
  const student = await h.createUser('student');
  await h.call('POST', '/api/focus/start', { token: student.token, body: { minutes: 25 } });
  const res = await h.call('POST', '/api/focus/finish', { token: student.token, body: { abandon: true } });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.checkedIn, false);
  assert.equal((await h.call('POST', '/api/focus/check-in', { token: student.token })).status, 404);
});

test('問 AI 一題或看完一部影片會自動打卡，老師提問不算', async () => {
  const teacher = await h.createUser('teacher');
  const asker = await h.createUser('student');
  const watcher = await h.createUser('student');
  const course = await h.createCourse(teacher.user);
  await h.enroll(asker.user, course);
  await h.enroll(watcher.user, course);
  const video = await h.createProcessedVideo(course, teacher.user, ['外來鍵維持參考完整性', '主鍵唯一識別一筆資料', '正規化減少重複', '交易滿足 ACID']); // 120 s

  const asked = await h.call('POST', '/api/qa/ask', { token: asker.token, body: { courseId: String(course._id), question: '外來鍵是什麼？' } });
  assert.equal(asked.status, 200, JSON.stringify(asked.body));
  let res = await overview(asker.token);
  assert.equal(res.body.data.checkedIn, true);
  assert.equal(res.body.data.checkInReason, 'question');

  await h.call('POST', '/api/qa/ask', { token: teacher.token, body: { courseId: String(course._id), question: '外來鍵是什麼？' } });
  assert.equal(await h.models.CheckIn.countDocuments({ userId: teacher.user._id }), 0);

  // Half a video is not enough; the second half makes it "watched" and checks the student in.
  const progress = (body) => h.call('POST', `/api/courses/${course._id}/videos/${video._id}/progress`, { token: watcher.token, body });
  await progress({ watchedSec: 20, positionSec: 60, ranges: [[0, 60]] });
  assert.equal((await overview(watcher.token)).body.data.checkedIn, false);
  const watched = await watchWholeVideo(watcher, course, video);
  assert.equal(watched.body.data.watched, true);
  res = await overview(watcher.token);
  assert.equal(res.body.data.checkedIn, true);
  assert.equal(res.body.data.checkInReason, 'video');
  assert.equal(await h.models.CheckIn.countDocuments({ userId: watcher.user._id }), 1);
});

test('提醒預設關閉；只提醒自己打開且當天還沒學習的學生，每級一次，不推 LINE', async () => {
  const optedIn = await h.createUser('student');
  const studied = await h.createUser('student');
  await h.createUser('student'); // never opted in
  const inactive = await h.createUser('student', { isActive: false });
  for (const s of [optedIn, studied]) {
    const res = await h.call('PUT', '/api/focus/nag', { token: s.token, body: { enabled: true } });
    assert.equal(res.body.data.nagEnabled, true);
  }
  await h.models.FocusSetting.create({ userId: inactive.user._id, nagEnabled: true }); // opted in before being deactivated
  assert.equal((await h.call('PUT', '/api/focus/nag', { token: optedIn.token, body: { enabled: 'yes' } })).status, 400);

  const day = '2026-12-13';
  await h.models.CheckIn.create({ userId: studied.user._id, day, reason: 'video' });
  await h.models.CheckIn.create({ userId: optedIn.user._id, day: '2026-12-12', reason: 'question' });
  const outbox = lineClient.outbox.length;

  assert.equal(await focus.sendNags(new Date(`${day}T17:30:00+08:00`)), 0, 'nothing before 18:00');
  assert.equal(await focus.sendNags(new Date(`${day}T18:05:00+08:00`)), 1);
  assert.equal(await focus.sendNags(new Date(`${day}T18:15:00+08:00`)), 0, 'once per level');
  assert.equal(await focus.sendNags(new Date(`${day}T21:05:00+08:00`)), 1);

  const notes = await h.models.Notification.find({ source: 'study_reminder' }).sort({ createdAt: 1 }).lean();
  assert.deepEqual(notes.map((n) => String(n.recipientId)), [String(optedIn.user._id), String(optedIn.user._id)]);
  assert.match(notes[1].content, /連續 1 天/);
  assert.equal(lineClient.outbox.length, outbox, 'no LINE push');

  await h.call('PUT', '/api/focus/nag', { token: optedIn.token, body: { enabled: false } });
  assert.equal(await focus.sendNags(new Date(`${day}T23:05:00+08:00`)), 0, 'turned off again');
});
