'use strict';

/**
 * Real end-to-end run: backend spawns STT_Whisper/src/main.py, the pipeline posts the start /
 * complete webhooks and writes segments to the same MongoDB. Uses an uploaded subtitle file so
 * Whisper is not needed; skipped when the pipeline venv (with pymongo) is not installed.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const h = require('./helpers');
const { env } = require('../src/config/env');
const runtimeState = require('../src/services/runtimeState');
const queue = require('../src/services/videoProcessingQueue.service');
const { getResolvedMongoUri } = require('../src/config/database');
const { resolvePythonExecutable } = require('../src/services/sttProcess.service');

function pipelineAvailable() {
  const python = resolvePythonExecutable();
  const probe = spawnSync(python, ['-c', 'import pymongo'], { encoding: 'utf8' });
  return probe.status === 0;
}

const available = pipelineAvailable();

before(async () => {
  const base = await h.startServer();
  runtimeState.setBackendUrl(base);
  runtimeState.setMongoUri(getResolvedMongoUri());
  env.stt.autoProcess = true;
  env.stt.workDir = path.resolve(__dirname, '..', '..', 'STT_Whisper');
});
after(async () => {
  env.stt.autoProcess = false;
  await h.stopServer();
});

const SRT = `1
00:00:00,000 --> 00:00:06,000
今天介紹資料庫的交易。交易是一組必須一起成功或一起失敗的操作。

2
00:00:06,000 --> 00:00:14,000
很多人以為交易只是把 SQL 包起來，但是其實重點是 ACID 四個特性。

3
00:00:14,000 --> 00:00:22,000
原子性代表全部完成或全部不做，持久性代表提交後的結果不會因為當機而消失。
`;

test('upload with subtitles -> pipeline -> segments -> answer', { skip: !available && 'pipeline venv with pymongo not installed' }, async () => {
  const teacher = await h.createUser('teacher');
  const student = await h.createUser('student');
  const course = await h.createCourse(teacher.user, { title: '資料庫' });
  await h.enroll(student.user, course);

  const form = h.videoForm('video', [{ name: 'tx.mp4', buffer: h.fakeMp4('pipeline') }], { title: '交易' });
  form.append('subtitle', new Blob([SRT], { type: 'application/x-subrip' }), 'tx.srt');
  const created = await h.call('POST', `/api/courses/${course._id}/videos`, { token: teacher.token, form });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.data.hasSubtitle, true);

  await queue.drain();
  const video = await h.models.Video.findById(created.body.data.id).lean();
  assert.equal(video.processing.status, 'completed', JSON.stringify(video.processing));
  assert.equal(video.durationSec, 22);
  const segments = await h.models.VideoSegment.find({ videoId: String(video._id) }).sort({ startSec: 1 }).lean();
  assert.ok(segments.length >= 1);
  assert.equal(segments[0].embeddingProvider, 'mock');
  assert.equal(segments[0].embedding.length, env.embedding.dimension);
  assert.match(segments[0].chunkId, new RegExp(`^${video._id}_c0001$`));

  const notification = await h.models.Notification.findOne({ recipientId: student.user._id, videoId: video._id });
  assert.ok(notification, 'complete webhook fanned out notifications');

  const ask = await h.call('POST', '/api/qa/ask', { token: student.token, body: { courseId: String(course._id), question: '交易的原子性是什麼' } });
  assert.equal(ask.body.data.status, 'answered');
  assert.equal(ask.body.data.citations[0].videoId, String(video._id));
  const workDir = path.join(env.stt.workDir, 'work', String(video._id));
  assert.ok(!fs.existsSync(path.join(workDir, 'audio.wav')));
});
