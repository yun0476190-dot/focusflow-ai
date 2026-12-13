'use strict';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const h = require('./helpers');
const generation = require('../src/services/shortScriptGeneration.service');

before(h.startServer);
after(h.stopServer);
beforeEach(h.resetDb);

const TEXTS = [
  '很多同學以為索引建越多越好，但是其實每次寫入都要維護索引，索引越多寫入越慢。',
  '索引的結構通常是 B+ 樹，查詢是對數時間，很適合範圍查詢。',
  '所以索引要建在常出現在 WHERE 和 JOIN 的欄位，低選擇性的欄位效益不高。',
];

async function setup() {
  const teacher = await h.createUser('teacher');
  const student = await h.createUser('student');
  const course = await h.createCourse(teacher.user, { title: '資料庫' });
  await h.enroll(student.user, course);
  await h.createProcessedVideo(course, teacher.user, TEXTS, { title: '索引' });
  return { teacher, student, course };
}

test('topic suggestions cluster student questions', async () => {
  const { teacher, student, course } = await setup();
  const other = await h.createUser('student');
  await h.enroll(other.user, course);
  for (const [token, q] of [[student.token, '索引是不是建越多越好'], [other.token, '索引是不是建越多越好？'], [student.token, 'B+ 樹是什麼']]) {
    await h.call('POST', '/api/qa/ask', { token, body: { courseId: String(course._id), question: q } });
  }
  const topics = await h.call('GET', `/api/courses/${course._id}/short-scripts/topics`, { token: teacher.token });
  assert.equal(topics.status, 200, JSON.stringify(topics.body));
  const top = topics.body.data[0];
  assert.equal(top.uniqueAskerCount, 2);
  assert.equal(top.askCount, 2);
  assert.match(top.topic, /索引/);
});

test('script lifecycle: evidence -> 8-beat generation -> review', async () => {
  const { teacher, course } = await setup();
  const created = await h.call('POST', `/api/courses/${course._id}/short-scripts`, {
    token: teacher.token,
    body: { topic: '索引是不是越多越好', sourceQuestions: [{ question: '索引是不是建越多越好', askCount: 3, uniqueAskerCount: 2 }] },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.data.status, 'evidence_ready');
  assert.ok(created.body.data.evidence.length >= 1);
  assert.equal(created.body.data.evidence[0].code, 'E1');
  const dup = await h.call('POST', `/api/courses/${course._id}/short-scripts`, { token: teacher.token, body: { topic: '索引是不是越多越好？' } });
  assert.equal(dup.body.error.code, 'SHORT_SCRIPT_TOPIC_EXISTS');

  const id = created.body.data.id;
  const gen = await h.call('POST', `/api/short-scripts/${id}/generate`, { token: teacher.token, body: {} });
  assert.equal(gen.status, 200, JSON.stringify(gen.body));
  const payload = gen.body.data.versions[0].payload;
  assert.equal(payload.beats.length, 8);
  assert.deepEqual(payload.beats.map((b) => b.key), generation.BEATS.map((b) => b.key));
  assert.deepEqual(generation.validatePayload(payload, gen.body.data.evidence), []);

  const noFeedback = await h.call('POST', `/api/short-scripts/${id}/review`, { token: teacher.token, body: { decision: 'request_changes' } });
  assert.equal(noFeedback.status, 400);
  const changes = await h.call('POST', `/api/short-scripts/${id}/review`, { token: teacher.token, body: { decision: 'request_changes', feedback: '開場更口語', feedbackType: 'narrative' } });
  assert.equal(changes.body.data.status, 'changes_requested');
  const v2 = await h.call('POST', `/api/short-scripts/${id}/generate`, { token: teacher.token, body: { feedback: '開場更口語', feedbackType: 'narrative' } });
  assert.equal(v2.body.data.latestVersionNo, 2);
  const stale = await h.call('POST', `/api/short-scripts/${id}/review`, { token: teacher.token, body: { decision: 'approve', versionNo: 1 } });
  assert.equal(stale.body.error.code, 'SHORT_SCRIPT_VERSION_STALE');
  const approved = await h.call('POST', `/api/short-scripts/${id}/review`, { token: teacher.token, body: { decision: 'approve', versionNo: 2 } });
  assert.equal(approved.body.data.status, 'approved');
  assert.ok(await h.models.UsageLog.exists({ event: 'short_script_generate' }));
});

test('evidence without a contrast cue cannot use the misconception arc', () => {
  const evidence = [{ code: 'E1', rawText: '索引的結構是 B+ 樹。', chunkId: 'c1' }];
  assert.throws(() => generation.assertArcApplicable(evidence), (error) => error.code === 'SHORT_SCRIPT_ARC_NOT_APPLICABLE' && error.statusCode === 422);
  const problems = generation.validatePayload({ title: 't', beats: [{ key: 'hook', narration: 'x', evidence: ['E9'] }] }, evidence);
  assert.ok(problems.length > 0);
});

test('short asset: disclosure, review STALE/CONFLICT, publish, wall, archive', async () => {
  const { teacher, student, course } = await setup();
  const noDisclosure = await h.call('POST', `/api/courses/${course._id}/shorts`, {
    token: teacher.token,
    form: h.videoForm('file', [{ name: 's.mp4', buffer: h.fakeMp4('short1') }], { title: '索引迷思' }),
  });
  assert.equal(noDisclosure.body.error.code, 'SHORT_ASSET_DISCLOSURE_REQUIRED');

  const created = await h.call('POST', `/api/courses/${course._id}/shorts`, {
    token: teacher.token,
    form: h.videoForm('file', [{ name: 's.mp4', buffer: h.fakeMp4('short1') }], { title: '索引迷思', aiDisclosureConfirmed: 'true', consentConfirmed: 'true' }),
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.data.id;
  assert.equal(created.body.data.reviewStatus, 'pending');

  const notApproved = await h.call('POST', `/api/shorts/${id}/publish`, { token: teacher.token, body: {} });
  assert.equal(notApproved.body.error.code, 'SHORT_ASSET_NOT_APPROVED');

  const rejectNoReason = await h.call('POST', `/api/shorts/${id}/review`, { token: teacher.token, body: { decision: 'reject', generationVersion: 1 } });
  assert.equal(rejectNoReason.body.error.code, 'SHORT_ASSET_REVIEW_REASON_REQUIRED');
  const rejected = await h.call('POST', `/api/shorts/${id}/review`, {
    token: teacher.token,
    body: { decision: 'reject', generationVersion: 1, reasons: [{ code: 'subtitleIssue', note: '字幕錯字' }] },
  });
  assert.equal(rejected.body.data.reviewStatus, 'rejected');
  assert.equal(await h.models.Notification.countDocuments({ source: 'short_asset_rejected' }), 1);
  const conflict = await h.call('POST', `/api/shorts/${id}/review`, { token: teacher.token, body: { decision: 'approve', generationVersion: 1 } });
  assert.equal(conflict.body.error.code, 'SHORT_ASSET_REVIEW_CONFLICT');

  const form = h.videoForm('file', [{ name: 's2.mp4', buffer: h.fakeMp4('short2') }]);
  const replaced = await h.call('PUT', `/api/shorts/${id}/file`, { token: teacher.token, form });
  assert.equal(replaced.body.data.generationVersion, 2);
  const stale = await h.call('POST', `/api/shorts/${id}/review`, { token: teacher.token, body: { decision: 'approve', generationVersion: 1 } });
  assert.equal(stale.body.error.code, 'SHORT_ASSET_REVIEW_STALE');
  const approved = await h.call('POST', `/api/shorts/${id}/review`, { token: teacher.token, body: { decision: 'approve', generationVersion: 2 } });
  assert.equal(approved.body.data.status, 'ready');

  const published = await h.call('POST', `/api/shorts/${id}/publish`, { token: teacher.token, body: { generationVersion: 2 } });
  assert.equal(published.status, 200, JSON.stringify(published.body));
  assert.equal(published.body.data.status, 'published');
  assert.equal(published.body.data.playback.type, 'local', 'mock YouTube ids fall back to the local file');

  const wall = await h.call('GET', '/api/shorts/wall', { token: student.token });
  assert.equal(wall.body.data.items.length, 1);
  assert.equal(wall.body.data.items[0].reviewStatus, undefined, 'students get the public projection');
  const media = await h.call('POST', `/api/shorts/${id}/media-token`, { token: student.token });
  assert.equal(media.status, 200);
  assert.equal((await h.call('GET', media.body.data.url, { headers: { range: 'bytes=0-3' } })).status, 206);

  const archived = await h.call('POST', `/api/shorts/${id}/archive`, { token: teacher.token, body: { reason: '過時' } });
  assert.equal(archived.body.data.status, 'archived');
  assert.equal((await h.call('GET', '/api/shorts/wall', { token: student.token })).body.data.items.length, 0);
  assert.equal((await h.call('POST', `/api/shorts/${id}/media-token`, { token: student.token })).status, 404);
  const restored = await h.call('POST', `/api/shorts/${id}/unarchive`, { token: teacher.token });
  assert.equal(restored.body.data.status, 'published');
});

test('script routes are hidden when the feature flag is off', async () => {
  const { env } = require('../src/config/env');
  const { teacher, course } = await setup();
  env.shortScript.automationEnabled = false;
  try {
    const res = await h.call('GET', `/api/courses/${course._id}/short-scripts`, { token: teacher.token });
    assert.equal(res.status, 404);
  } finally {
    env.shortScript.automationEnabled = true;
  }
});

test('short asset: a WebM recorded in the browser is accepted, a renamed file is not', async () => {
  const { teacher, course } = await setup();
  const fields = { title: '索引迷思', aiDisclosureConfirmed: 'true', consentConfirmed: 'true' };
  const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01]), Buffer.from('webm-cluster'.padEnd(256, '.'))]);
  const ok = await h.call('POST', `/api/courses/${course._id}/shorts`, {
    token: teacher.token,
    form: h.videoForm('file', [{ name: 'short.webm', buffer: webm, type: 'video/webm' }], fields),
  });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  const media = await h.call('POST', `/api/shorts/${ok.body.data.id}/media-token`, { token: teacher.token });
  const stream = await h.call('GET', media.body.data.url, { headers: { range: 'bytes=0-3' } });
  assert.equal(stream.status, 206);
  assert.equal(stream.headers.get('content-type'), 'video/webm');

  const renamed = await h.call('POST', `/api/courses/${course._id}/shorts`, {
    token: teacher.token,
    form: h.videoForm('file', [{ name: 'short.webm', buffer: h.fakeMp4('x'), type: 'video/webm' }], fields),
  });
  assert.equal(renamed.body.error.code, 'INVALID_VIDEO_FILE');
  assert.match(renamed.body.error.message, /WEBM/);
  const avi = await h.call('POST', `/api/courses/${course._id}/shorts`, {
    token: teacher.token,
    form: h.videoForm('file', [{ name: 'short.avi', buffer: h.fakeMp4('y'), type: 'video/x-msvideo' }], fields),
  });
  assert.equal(avi.body.error.code, 'INVALID_FILE_TYPE');
  assert.match(avi.body.error.message, /MP4、MOV、MKV、WEBM/);
});

test('publish without YouTube: the short goes on the site wall and streams from this server', async () => {
  const { teacher, student, course } = await setup();
  const created = await h.call('POST', `/api/courses/${course._id}/shorts`, {
    token: teacher.token,
    form: h.videoForm('file', [{ name: 's.mp4', buffer: h.fakeMp4('site-only') }], { title: '索引迷思', aiDisclosureConfirmed: 'true', consentConfirmed: 'true' }),
  });
  const id = created.body.data.id;
  await h.call('POST', `/api/shorts/${id}/review`, { token: teacher.token, body: { decision: 'approve', generationVersion: 1 } });

  const uploadMode = h.env.youtube.uploadMode;
  h.env.youtube.uploadMode = 'disabled';
  try {
    assert.equal((await h.call('GET', '/api/config/public')).body.data.youtubeUploadEnabled, false);
    const bad = await h.call('POST', `/api/shorts/${id}/publish`, { token: teacher.token, body: { destination: 'tiktok' } });
    assert.equal(bad.status, 400);
    const youtube = await h.call('POST', `/api/shorts/${id}/publish`, { token: teacher.token, body: { destination: 'youtube' } });
    assert.equal(youtube.body.error.code, 'YOUTUBE_UPLOAD_NOT_CONFIGURED');

    const published = await h.call('POST', `/api/shorts/${id}/publish`, { token: teacher.token, body: { generationVersion: 1 } });
    assert.equal(published.status, 200, JSON.stringify(published.body));
    assert.equal(published.body.data.status, 'published');
    assert.equal(published.body.data.publishedTo, 'site');
    assert.equal(published.body.data.youtubeVideoId, null);
    assert.equal(published.body.data.playback.type, 'local');
    assert.equal(published.body.data.youtubeUpload, null, 'nothing was uploaded');

    const wall = await h.call('GET', '/api/shorts/wall', { token: student.token });
    assert.deepEqual(wall.body.data.items.map((item) => item.id), [id]);
    const media = await h.call('POST', `/api/shorts/${id}/media-token`, { token: student.token });
    assert.equal((await h.call('GET', media.body.data.url, { headers: { range: 'bytes=0-3' } })).status, 206);
    assert.equal((await h.call('POST', `/api/shorts/${id}/publish`, { token: teacher.token, body: {} })).body.error.code, 'SHORT_ASSET_ALREADY_PUBLISHED');

    // A short whose stored file is gone cannot be published to the site.
    const second = await h.call('POST', `/api/courses/${course._id}/shorts`, {
      token: teacher.token,
      form: h.videoForm('file', [{ name: 's2.mp4', buffer: h.fakeMp4('gone') }], { title: '正規化', aiDisclosureConfirmed: 'true', consentConfirmed: 'true' }),
    });
    await h.call('POST', `/api/shorts/${second.body.data.id}/review`, { token: teacher.token, body: { decision: 'approve', generationVersion: 1 } });
    const asset = await h.models.ShortAsset.findById(second.body.data.id);
    await shortFiles().delete(asset.fileId);
    const missing = await h.call('POST', `/api/shorts/${second.body.data.id}/publish`, { token: teacher.token, body: {} });
    assert.equal(missing.status, 409);
    assert.equal(missing.body.error.code, 'SHORT_ASSET_FILE_MISSING');
  } finally {
    h.env.youtube.uploadMode = uploadMode;
  }
});

function shortFiles() {
  return new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'shortFiles' });
}

const uploadedShorts = () => fs.readdirSync(path.join(h.UPLOAD_DIR, 'shorts'));

test('short files are kept in the database, so wiping the upload folder loses nothing', async () => {
  const { teacher, student, course } = await setup();
  const first = h.fakeMp4('stored-in-db');
  const created = await h.call('POST', `/api/courses/${course._id}/shorts`, {
    token: teacher.token,
    form: h.videoForm('file', [{ name: '索引.mp4', buffer: first }], { title: '索引迷思', aiDisclosureConfirmed: 'true', consentConfirmed: 'true' }),
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.data.id;
  assert.equal(created.body.data.fileSize, first.length);
  const asset = await h.models.ShortAsset.findById(id);
  assert.ok(asset.fileId, 'stored in GridFS');
  assert.equal(asset.filePath, null);
  assert.deepEqual(uploadedShorts(), [], 'no copy is left on disk');

  // Replacing the file deletes the previous generation's stored file.
  const second = h.fakeMp4('replacement');
  const replaced = await h.call('PUT', `/api/shorts/${id}/file`, { token: teacher.token, form: h.videoForm('file', [{ name: '索引v2.mp4', buffer: second }]) });
  assert.equal(replaced.status, 200, JSON.stringify(replaced.body));
  const files = await mongoose.connection.db.collection('shortFiles.files').find().toArray();
  assert.equal(files.length, 1);
  assert.equal(files[0].filename, '索引v2.mp4');
  assert.deepEqual(uploadedShorts(), []);

  await h.call('POST', `/api/shorts/${id}/review`, { token: teacher.token, body: { decision: 'approve', generationVersion: 2 } });
  const uploadMode = h.env.youtube.uploadMode;
  h.env.youtube.uploadMode = 'disabled';
  try {
    const published = await h.call('POST', `/api/shorts/${id}/publish`, { token: teacher.token, body: {} });
    assert.equal(published.status, 200, JSON.stringify(published.body));
  } finally {
    h.env.youtube.uploadMode = uploadMode;
  }
  fs.rmSync(h.UPLOAD_DIR, { recursive: true, force: true }); // what a redeploy does to the host disk
  fs.mkdirSync(path.join(h.UPLOAD_DIR, 'shorts'), { recursive: true });

  assert.deepEqual((await h.call('GET', '/api/shorts/wall', { token: student.token })).body.data.items.map((i) => i.id), [id]);
  const media = await h.call('POST', `/api/shorts/${id}/media-token`, { token: student.token });
  assert.equal(media.status, 200, JSON.stringify(media.body));
  const whole = await fetch(new URL(media.body.data.url, h.baseUrl()));
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get('content-type'), 'video/mp4');
  assert.deepEqual(Buffer.from(await whole.arrayBuffer()), second);
  const part = await fetch(new URL(media.body.data.url, h.baseUrl()), { headers: { range: 'bytes=4-11' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), `bytes 4-11/${second.length}`);
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), second.subarray(4, 12));
  const tail = await fetch(new URL(media.body.data.url, h.baseUrl()), { headers: { range: 'bytes=-5' } });
  assert.deepEqual(Buffer.from(await tail.arrayBuffer()), second.subarray(second.length - 5));
});

test('publishing to YouTube uploads a temporary copy of the stored file and removes it', async () => {
  const { teacher, course } = await setup();
  const created = await h.call('POST', `/api/courses/${course._id}/shorts`, {
    token: teacher.token,
    form: h.videoForm('file', [{ name: 's.mp4', buffer: h.fakeMp4('to-youtube') }], { title: '索引迷思', aiDisclosureConfirmed: 'true', consentConfirmed: 'true' }),
  });
  const id = created.body.data.id;
  await h.call('POST', `/api/shorts/${id}/review`, { token: teacher.token, body: { decision: 'approve', generationVersion: 1 } });
  const published = await h.call('POST', `/api/shorts/${id}/publish`, { token: teacher.token, body: { destination: 'youtube' } });
  assert.equal(published.status, 200, JSON.stringify(published.body));
  assert.equal(published.body.data.youtubeUpload.status, 'uploaded');
  const tmp = path.join(h.UPLOAD_DIR, 'tmp');
  assert.deepEqual(fs.existsSync(tmp) ? fs.readdirSync(tmp) : [], []);
});

test('the wall leaves out shorts whose file is gone and the player gets a clear error', async () => {
  const { teacher, student, course } = await setup();
  const base = {
    courseId: course._id,
    status: 'published',
    reviewStatus: 'approved',
    youtubeAvailability: 'playable',
    courseSnapshot: { courseId: course._id, title: course.title, teacherId: teacher.user._id, status: course.status },
  };
  const day = (n) => new Date(Date.UTC(2026, 11, n));
  // An old short whose file was on the host disk and got wiped by a redeploy...
  const wiped = await h.models.ShortAsset.create({ ...base, title: '磁碟上被清掉的', filePath: path.join(h.UPLOAD_DIR, 'shorts', 'gone.mp4'), publishedAt: day(12) });
  // ...an old one whose disk file is still there, and one with nothing at all.
  const keptPath = path.join(h.UPLOAD_DIR, 'shorts', 'kept.mp4');
  fs.mkdirSync(path.dirname(keptPath), { recursive: true });
  fs.writeFileSync(keptPath, h.fakeMp4('kept'));
  const kept = await h.models.ShortAsset.create({ ...base, title: '磁碟上還在的', filePath: keptPath, fileName: 'kept.mp4', publishedAt: day(11) });
  await h.models.ShortAsset.create({ ...base, title: '沒有檔案的', publishedAt: day(10) });
  const youtube = await h.models.ShortAsset.create({ ...base, title: 'YouTube 上的', youtubeVideoId: 'abcdefghijk', publishedAt: day(9) });

  const wall = await h.call('GET', '/api/shorts/wall', { token: student.token });
  assert.deepEqual(wall.body.data.items.map((i) => i.title), ['磁碟上還在的', 'YouTube 上的']);
  assert.equal(wall.body.data.nextCursor, null);

  // Pages skip missing ones too: one per page still walks through everything.
  const firstPage = await h.call('GET', '/api/shorts/wall?limit=1', { token: student.token });
  assert.deepEqual(firstPage.body.data.items.map((i) => i.id), [String(kept._id)]);
  const secondPage = await h.call('GET', `/api/shorts/wall?limit=1&cursor=${firstPage.body.data.nextCursor}`, { token: student.token });
  assert.deepEqual(secondPage.body.data.items.map((i) => i.id), [String(youtube._id)]);

  const gone = await h.call('POST', `/api/shorts/${wiped._id}/media-token`, { token: teacher.token });
  assert.equal(gone.status, 404);
  assert.equal(gone.body.error.code, 'VIDEO_FILE_NOT_FOUND');
  assert.match(gone.body.error.message, /找不到這支短影片的影片檔/);
  const media = await h.call('POST', `/api/shorts/${kept._id}/media-token`, { token: student.token });
  assert.equal((await h.call('GET', media.body.data.url, { headers: { range: 'bytes=0-3' } })).status, 206, 'older disk files still play');
});
