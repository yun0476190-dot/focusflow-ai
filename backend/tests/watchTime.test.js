'use strict';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

before(h.startServer);
after(h.stopServer);
beforeEach(h.resetDb);

/** Pretends the student's last credited second was `seconds` ago. */
async function ageClock(student, seconds) {
  const at = new Date(Date.now() - seconds * 1000);
  await h.models.Enrollment.updateMany({ studentId: student._id }, { $set: { 'videoStates.$[].lastReportAt': at } });
  await h.models.WatchClock.updateOne({ userId: student._id }, { $set: { lastCreditAt: new Date(Date.now() - seconds * 1000) } });
}

async function setup() {
  const { user: teacher } = await h.createUser('teacher');
  const { user: student, token } = await h.createUser('student');
  const course = await h.createCourse(teacher);
  await h.enroll(student, course);
  const v1 = await h.createProcessedVideo(course, teacher, ['a', 'b', 'c', 'd']); // 120 s
  const v2 = await h.createProcessedVideo(course, teacher, ['e', 'f']); // 60 s
  const progress = (video, body, t = token) => h.call('POST', `/api/courses/${course._id}/videos/${video._id}/progress`, { token: t, body });
  return { teacher, student, token, course, v1, v2, progress };
}

const totalStudy = async (student) =>
  (await h.models.UsageLog.aggregate([{ $match: { userId: student._id, event: 'watch' } }, { $group: { _id: null, s: { $sum: '$durationSec' } } }]))[0]?.s || 0;

test('no playback, no study time: opening a video or moving the resume point earns nothing', async () => {
  const { student, token, course, v1, progress } = await setup();
  await h.call('POST', `/api/courses/${course._id}/videos/${v1._id}/open`, { token });
  const seek = await progress(v1, { watchedSec: 0, positionSec: 50, ranges: [] });
  assert.equal(seek.body.data.creditedSec, 0);
  assert.equal(seek.body.data.resumeSec, 50);
  assert.equal(await totalStudy(student), 0);
  assert.equal(await h.models.WatchSession.countDocuments({ userId: student._id }), 0);
});

test('playing credits real seconds; pausing closes the session; replay opens a new one', async () => {
  const { student, v1, progress } = await setup();
  const first = await progress(v1, { watchedSec: 15, positionSec: 15, ranges: [[0, 15]] });
  assert.equal(first.body.data.creditedSec, 15);
  await ageClock(student, 10);
  const paused = await progress(v1, { watchedSec: 10, positionSec: 25, ranges: [[15, 25]], stopped: true });
  assert.equal(paused.body.data.creditedSec, 10);
  let sessions = await h.models.WatchSession.find({ userId: student._id }).lean();
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].effectiveSec, 25);
  assert.ok(sessions[0].endedAt, 'pausing ends the session');

  // A short pause (buffering) continues the same session.
  await ageClock(student, 3);
  await progress(v1, { watchedSec: 0, positionSec: 25, ranges: [], stopped: true });
  await h.models.WatchSession.updateMany({ userId: student._id }, { $set: { endedAt: new Date(Date.now() - 60000) } });
  await ageClock(student, 600); // paused for 10 minutes: none of it counts
  const resumed = await progress(v1, { watchedSec: 5, positionSec: 30, ranges: [[25, 30]] });
  assert.equal(resumed.body.data.creditedSec, 5);
  sessions = await h.models.WatchSession.find({ userId: student._id }).sort({ createdAt: 1 }).lean();
  assert.equal(sessions.length, 2);
  assert.equal(sessions[1].endedAt, null);
  assert.equal(await totalStudy(student), 30);
});

test('claims beyond real time are cut: two tabs at once, inflated seconds, a frozen player', async () => {
  const { student, v1, v2, progress } = await setup();
  await progress(v1, { watchedSec: 15, positionSec: 15, ranges: [[0, 15]] });
  // A second tab reports right away for another video: only ~1 s of wall-clock has passed.
  const parallel = await progress(v2, { watchedSec: 15, positionSec: 15, ranges: [[0, 15]] });
  assert.ok(parallel.body.data.creditedSec <= 1, `parallel tab credited ${parallel.body.data.creditedSec}`);

  await ageClock(student, 20);
  const inflated = await progress(v1, { watchedSec: 3600, positionSec: 35, ranges: [[15, 35]] });
  assert.ok(inflated.body.data.creditedSec <= 21, 'cannot exceed time since the last credit');

  await ageClock(student, 600);
  const pastEnd = await progress(v2, { watchedSec: 300, positionSec: 60, ranges: [[0, 900]] });
  assert.ok(pastEnd.body.data.creditedSec <= 4 * 60 + 1, 'a range past the end of the video is clipped');

  await ageClock(student, 60);
  const frozen = await progress(v1, { watchedSec: 60, positionSec: 35, ranges: [] });
  assert.ok(frozen.body.data.creditedSec <= 1, 'media that did not move earns nothing');
});

test('a failure while crediting study time still saves the resume point and coverage', async () => {
  const { student, v1, progress } = await setup();
  const watchTime = require('../src/services/watchTime.service');
  const original = watchTime.creditWatch;
  watchTime.creditWatch = async () => {
    throw new Error('watch_clocks unavailable');
  };
  try {
    const report = await progress(v1, { watchedSec: 15, positionSec: 15, ranges: [[0, 15]] });
    assert.equal(report.status, 200);
    assert.equal(report.body.data.creditedSec, 0);
    assert.equal(report.body.data.resumeSec, 15);
    assert.equal(report.body.data.watchedPercent, 12);
  } finally {
    watchTime.creditWatch = original;
  }
  assert.equal(await totalStudy(student), 0);
});

test('switching video ends the previous session; times add up across videos', async () => {
  const { student, v1, v2, progress } = await setup();
  await progress(v1, { watchedSec: 15, positionSec: 15, ranges: [[0, 15]] });
  await ageClock(student, 20);
  await progress(v2, { watchedSec: 20, positionSec: 20, ranges: [[0, 20]] });
  const sessions = await h.models.WatchSession.find({ userId: student._id }).sort({ createdAt: 1 }).lean();
  assert.equal(sessions.length, 2);
  assert.ok(sessions[0].endedAt, 'the first video stopped counting');
  assert.equal(sessions[1].endedAt, null);
  assert.equal(await totalStudy(student), 35);
});

test('focus mode is remembered, off by default, and does not change the credit', async () => {
  const { student, token, v1, progress } = await setup();
  assert.equal((await h.call('GET', '/api/focus/mode', { token })).body.data.enabled, false);
  assert.equal((await h.call('PUT', '/api/focus/mode', { token, body: { enabled: true } })).body.data.enabled, true);
  assert.equal((await h.call('GET', '/api/focus/mode', { token })).body.data.enabled, true);
  assert.equal((await h.call('PUT', '/api/focus/mode', { token, body: { enabled: 'yes' } })).status, 400);
  const report = await progress(v1, { watchedSec: 15, positionSec: 15, ranges: [[0, 15]], focusMode: true });
  assert.equal(report.body.data.creditedSec, 15);
  assert.equal((await h.models.WatchSession.findOne({ userId: student._id }).lean()).focusMode, true);
});

test('leaderboard ranks me and my friends only, per day / week / all time', async () => {
  const { student: me, token, course, v1 } = await setup();
  const { user: friend, token: friendToken } = await h.createUser('student', { name: '小明' });
  const { user: stranger, token: strangerToken } = await h.createUser('student', { name: '路人' });
  await h.enroll(friend, course);
  await h.enroll(stranger, course);
  await h.models.Friendship.create({ requesterId: me._id, receiverId: friend._id, status: 'accepted', pairKey: h.models.Friendship.pairKeyFor(me._id, friend._id) });
  const play = (t, sec) => h.call('POST', `/api/courses/${course._id}/videos/${v1._id}/progress`, { token: t, body: { watchedSec: sec, positionSec: sec, ranges: [[0, sec]] } });
  await play(token, 30);
  await play(friendToken, 60);
  await play(strangerToken, 90);
  // An older session of mine: counts all-time, not today.
  await h.models.UsageLog.create({ userId: me._id, courseId: course._id, event: 'watch', durationSec: 1000, timestamp: new Date(Date.now() - 40 * 86400000) });

  const day = (await h.call('GET', '/api/friends/leaderboard?period=day', { token })).body.data;
  assert.deepEqual(day.rows.map((r) => [r.name, r.seconds, r.rank]), [['小明', 60, 1], [me.name, 30, 2]]);
  assert.equal(day.me.rank, 2);
  assert.ok(!day.rows.some((r) => r.name === '路人'), 'strangers never appear');

  const all = (await h.call('GET', '/api/friends/leaderboard?period=all', { token })).body.data;
  assert.equal(all.me.rank, 1);
  assert.equal(all.me.seconds, 1030);

  const theirs = (await h.call('GET', '/api/friends/leaderboard?period=week', { token: friendToken })).body.data;
  assert.equal(theirs.me.name, '小明');
  assert.equal(theirs.me.rank, 1);
  assert.equal((await h.call('GET', '/api/friends/leaderboard?period=year', { token })).status, 400);
});

test('watch history: one row per video, newest first, with progress and completion', async () => {
  const { student, token, course, v1, v2, progress } = await setup();
  await progress(v1, { watchedSec: 15, positionSec: 15, durationSec: 120, ranges: [[0, 15]] });
  await ageClock(student, 60);
  await progress(v2, { watchedSec: 55, positionSec: 60, durationSec: 60, ranges: [[0, 55]] });
  await ageClock(student, 60);
  await new Promise((r) => setTimeout(r, 5));
  await progress(v1, { watchedSec: 15, positionSec: 30, durationSec: 120, ranges: [[15, 30]] });

  const items = (await h.call('GET', '/api/watch-history', { token })).body.data.items;
  assert.equal(items.length, 2, 'watching again updates the row instead of adding one');
  assert.equal(items[0].videoId, String(v1._id));
  assert.equal(items[0].resumeSec, 30);
  assert.equal(items[0].watchedPercent, 25);
  assert.equal(items[0].completed, false);
  assert.equal(items[0].courseTitle, course.title);
  assert.equal(items[0].studySec, 30);
  assert.equal(items[1].completed, true);
  assert.equal(items[1].available, true);

  const { token: other } = await h.createUser('student');
  assert.deepEqual((await h.call('GET', '/api/watch-history', { token: other })).body.data.items, []);
});
