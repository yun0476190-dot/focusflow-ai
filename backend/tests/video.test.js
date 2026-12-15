'use strict';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const h = require('./helpers');
const { parseYoutubeVideoId } = require('../src/services/video.service');
const { deriveBatchStatus } = require('../src/services/videoBatch.service');
const { parseRange } = require('../src/utils/rangeStream');

const SECRET = { 'x-processing-secret': 'test-processing-secret' };

before(h.startServer);
after(h.stopServer);
beforeEach(h.resetDb);

const storedFileCount = () => require('mongoose').connection.db.collection('videoFiles.files').countDocuments();

const srtForm = (videoBuffer, name = 'v.mp4') => {
  const form = h.videoForm('video', [{ name, buffer: videoBuffer }]);
  form.append('subtitle', new Blob(['1\n00:00:00,000 --> 00:00:04,000\n交易具有原子性\n'], { type: 'application/x-subrip' }), '字幕.srt');
  return form;
};

/** What a deploy on the free host does: the disk copies are gone, the database is not. */
async function wipeDisk(videoId) {
  const video = await h.models.Video.findById(videoId).lean();
  for (const file of [video.filePath, video.subtitlePath]) if (file) fs.rmSync(file, { force: true });
}

async function setup() {
  const teacher = await h.createUser('teacher');
  const student = await h.createUser('student');
  const course = await h.createCourse(teacher.user);
  await h.enroll(student.user, course);
  return { teacher, student, course };
}

test('upload validates the container, stores the file and queues processing', async () => {
  const { teacher, course } = await setup();
  const ok = await h.call('POST', `/api/courses/${course._id}/videos`, {
    token: teacher.token,
    form: h.videoForm('video', [{ name: '第一講.mp4', buffer: h.fakeMp4('a') }], { title: '第一講', week: '1' }),
  });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.data.processing.status, 'queued');
  assert.equal(ok.body.data.fileName, '第一講.mp4');
  assert.equal(ok.body.data.week, 1);
  const stored = await h.models.Video.findById(ok.body.data.id).lean();
  assert.ok(fs.existsSync(stored.filePath));
  assert.ok(stored.filePath.startsWith(h.UPLOAD_DIR));

  const dup = await h.call('POST', `/api/courses/${course._id}/videos`, {
    token: teacher.token,
    form: h.videoForm('video', [{ name: 'copy.mp4', buffer: h.fakeMp4('a') }]),
  });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.error.code, 'DUPLICATE_VIDEO');
  assert.equal(dup.body.error.details.existingVideoId, ok.body.data.id);

  const junk = await h.call('POST', `/api/courses/${course._id}/videos`, {
    token: teacher.token,
    form: h.videoForm('video', [{ name: 'fake.mp4', buffer: Buffer.from('this is not a video file, only text....') }]),
  });
  assert.equal(junk.body.error.code, 'INVALID_VIDEO_FILE');

  const wrongType = await h.call('POST', `/api/courses/${course._id}/videos`, {
    token: teacher.token,
    form: h.videoForm('video', [{ name: 'notes.txt', buffer: Buffer.from('x'), type: 'text/plain' }]),
  });
  assert.equal(wrongType.body.error.code, 'INVALID_FILE_TYPE');
  assert.equal(fs.readdirSync(`${h.UPLOAD_DIR}/videos`).length, 1, 'rejected uploads leave no files behind');
});

test('YouTube links are parsed and de-duplicated', async () => {
  assert.equal(parseYoutubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10'), 'dQw4w9WgXcQ');
  assert.equal(parseYoutubeVideoId('https://youtu.be/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(parseYoutubeVideoId('https://youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(parseYoutubeVideoId('https://evil.example/watch?v=dQw4w9WgXcQ'), null);
  const { teacher, course } = await setup();
  const ok = await h.call('POST', `/api/courses/${course._id}/videos/link`, { token: teacher.token, body: { url: 'https://youtu.be/dQw4w9WgXcQ', title: '外部' } });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.data.sourceType, 'youtube');
  assert.equal(ok.body.data.playback.type, 'youtube');
  const dup = await h.call('POST', `/api/courses/${course._id}/videos/link`, { token: teacher.token, body: { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' } });
  assert.equal(dup.body.error.code, 'DUPLICATE_VIDEO');
  const bad = await h.call('POST', `/api/courses/${course._id}/videos/link`, { token: teacher.token, body: { url: 'ftp://x' } });
  assert.equal(bad.body.error.code, 'INVALID_VIDEO_URL');
});

test('a linked video can carry a subtitle: the pipeline imports it instead of downloading', async () => {
  const { buildPipelineArgs } = require('../src/services/videoProcessing.service');
  const { teacher, course } = await setup();
  const linkForm = (url, subtitleText, fields = {}) => {
    const form = new FormData();
    form.append('url', url);
    for (const [key, value] of Object.entries(fields)) form.append(key, value);
    form.append('subtitle', new Blob([subtitleText], { type: 'application/x-subrip' }), '字幕.srt');
    return form;
  };
  const srt = '1\n00:00:00,000 --> 00:00:04,000\n主鍵用來唯一識別每一筆資料\n';
  const uploadedFiles = () => (fs.existsSync(`${h.UPLOAD_DIR}/videos`) ? fs.readdirSync(`${h.UPLOAD_DIR}/videos`).length : 0);
  const filesBefore = uploadedFiles();

  const ok = await h.call('POST', `/api/courses/${course._id}/videos/link`, {
    token: teacher.token,
    form: linkForm('https://youtu.be/dQw4w9WgXcQ', srt, { title: '第二講', week: '2' }),
  });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.data.sourceType, 'youtube');
  assert.equal(ok.body.data.hasSubtitle, true);
  assert.equal(ok.body.data.week, 2);
  const stored = await h.models.Video.findById(ok.body.data.id).lean();
  assert.ok(fs.existsSync(stored.subtitlePath));
  const args = buildPipelineArgs(stored);
  assert.deepEqual(args.slice(args.indexOf('--youtube-url'), args.indexOf('--youtube-url') + 2), ['--youtube-url', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ']);
  assert.equal(args[args.indexOf('--transcript-file') + 1], stored.subtitlePath);

  const notSubtitle = await h.call('POST', `/api/courses/${course._id}/videos/link`, {
    token: teacher.token,
    form: linkForm('https://youtu.be/aaaaaaaaaaa', 'just some text'),
  });
  assert.equal(notSubtitle.body.error.code, 'INVALID_SUBTITLE_FILE');
  const duplicate = await h.call('POST', `/api/courses/${course._id}/videos/link`, {
    token: teacher.token,
    form: linkForm('https://www.youtube.com/watch?v=dQw4w9WgXcQ', srt),
  });
  assert.equal(duplicate.body.error.code, 'DUPLICATE_VIDEO');
  assert.equal(uploadedFiles(), filesBefore + 1, 'rejected subtitles leave no files behind');
});

test('pipeline webhooks follow the processing state machine', async () => {
  const { teacher, student, course } = await setup();
  const created = await h.call('POST', `/api/courses/${course._id}/videos`, {
    token: teacher.token,
    form: h.videoForm('video', [{ name: 'l.mp4', buffer: h.fakeMp4() }], { title: '狀態機' }),
  });
  const id = created.body.data.id;
  const noSecret = await h.call('POST', `/api/internal/videos/${id}/processing/start`);
  assert.equal(noSecret.status, 401);

  const early = await h.call('POST', `/api/internal/videos/${id}/processing/complete`, { headers: SECRET, body: {} });
  assert.equal(early.status, 409);
  assert.equal(early.body.error.code, 'VIDEO_PROCESSING_TRANSITION_INVALID');

  assert.equal((await h.call('POST', `/api/internal/videos/${id}/processing/start`, { headers: SECRET, body: {} })).body.data.status, 'processing');
  assert.equal((await h.call('POST', `/api/internal/videos/${id}/processing/start`, { headers: SECRET, body: {} })).status, 200, 'repeat start is idempotent');
  const done = await h.call('POST', `/api/internal/videos/${id}/processing/complete`, { headers: SECRET, body: { durationSec: 321 } });
  assert.equal(done.body.data.status, 'completed');
  assert.equal((await h.call('POST', `/api/internal/videos/${id}/processing/complete`, { headers: SECRET, body: {} })).status, 200, 'repeat complete is idempotent');
  const late = await h.call('POST', `/api/internal/videos/${id}/processing/fail`, { headers: SECRET, body: { errorCode: 'X' } });
  assert.equal(late.status, 409);

  const video = await h.models.Video.findById(id).lean();
  assert.equal(video.durationSec, 321);
  const notes = await h.models.Notification.find({ recipientId: student.user._id }).lean();
  assert.equal(notes.length, 1, 'enrolled students are notified once (deduped)');
  assert.equal(notes[0].source, 'video_completed');
});

test('failed videos can be retried by the course teacher only', async () => {
  const { teacher, student, course } = await setup();
  const created = await h.call('POST', `/api/courses/${course._id}/videos`, {
    token: teacher.token,
    form: h.videoForm('video', [{ name: 'r.mp4', buffer: h.fakeMp4() }]),
  });
  const id = created.body.data.id;
  await h.call('POST', `/api/internal/videos/${id}/processing/fail`, { headers: SECRET, body: { errorCode: 'STT_FAILED', errorMessage: 'boom' } });
  const status = await h.call('GET', `/api/videos/${id}/processing`, { token: teacher.token });
  assert.equal(status.body.data.processing.status, 'failed');
  assert.equal(status.body.data.processing.errorCode, 'STT_FAILED');
  assert.equal((await h.call('POST', `/api/videos/${id}/processing/retry`, { token: student.token })).status, 403);
  const retry = await h.call('POST', `/api/videos/${id}/processing/retry`, { token: teacher.token });
  assert.equal(retry.body.data.processing.status, 'queued');
  const again = await h.call('POST', `/api/videos/${id}/processing/retry`, { token: teacher.token });
  assert.equal(again.status, 409);
});

test('local playback uses a short-lived media token with HTTP Range support', async () => {
  const { teacher, student, course } = await setup();
  const created = await h.call('POST', `/api/courses/${course._id}/videos`, {
    token: teacher.token,
    form: h.videoForm('video', [{ name: 'p.mp4', buffer: h.fakeMp4('play') }]),
  });
  const id = created.body.data.id;
  const notReady = await h.call('POST', `/api/videos/${id}/media-token`, { token: student.token });
  assert.equal(notReady.status, 404, 'students cannot open unfinished videos');
  await h.models.Video.updateOne({ _id: id }, { $set: { 'processing.status': 'completed' } });

  const issued = await h.call('POST', `/api/videos/${id}/media-token`, { token: student.token });
  assert.equal(issued.status, 200);
  const full = await h.call('GET', issued.body.data.url);
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('accept-ranges'), 'bytes');
  const ranged = await h.call('GET', issued.body.data.url, { headers: { range: 'bytes=0-9' } });
  assert.equal(ranged.status, 206);
  assert.equal(ranged.headers.get('content-length'), '10');
  const unsatisfiable = await h.call('GET', issued.body.data.url, { headers: { range: 'bytes=999999-' } });
  assert.equal(unsatisfiable.status, 416);

  assert.equal((await h.call('GET', `/api/videos/${id}/stream`)).status, 401);
  assert.equal((await h.call('GET', `/api/videos/${id}/stream?token=${issued.body.data.token}x`)).status, 401);
  const other = await h.createProcessedVideo(course, teacher.user, ['x']);
  assert.equal((await h.call('GET', `/api/videos/${other._id}/stream?token=${issued.body.data.token}`)).status, 401, 'token is bound to one video');

  await h.models.Enrollment.updateOne({ studentId: student.user._id }, { $set: { status: 'revoked' } });
  assert.equal((await h.call('GET', issued.body.data.url)).status, 403, 'access is re-checked when streaming');
  assert.deepEqual(parseRange('bytes=-5', 100), { start: 95, end: 99 });
});

test('deleting a video removes segments, files, notifications and FAQ', async () => {
  const { teacher, student, course } = await setup();
  const created = await h.call('POST', `/api/courses/${course._id}/videos`, {
    token: teacher.token,
    form: h.videoForm('video', [{ name: 'd.mp4', buffer: h.fakeMp4('del') }]),
  });
  const id = created.body.data.id;
  const filePath = (await h.models.Video.findById(id).lean()).filePath;
  assert.equal(await storedFileCount(), 1);
  await h.call('POST', `/api/internal/videos/${id}/processing/start`, { headers: SECRET, body: {} });
  const busy = await h.call('DELETE', `/api/videos/${id}`, { token: teacher.token });
  assert.equal(busy.body.error.code, 'VIDEO_PROCESSING_IN_PROGRESS');
  await h.models.VideoSegment.create({ videoId: id, courseId: course._id, chunkId: 'c1', text: '交易具有原子性', startSec: 0, endSec: 10, embedding: [] });
  await h.call('POST', `/api/internal/videos/${id}/processing/complete`, { headers: SECRET, body: {} });
  await h.call('POST', '/api/qa/ask', { token: student.token, body: { courseId: String(course._id), question: '原子性是什麼' } });

  const del = await h.call('DELETE', `/api/videos/${id}`, { token: teacher.token });
  assert.equal(del.status, 200, JSON.stringify(del.body));
  assert.equal(del.body.data.segmentsDeleted, 1);
  assert.equal(await h.models.Video.countDocuments({ _id: id }), 0);
  assert.equal(await h.models.Notification.countDocuments({ videoId: id }), 0);
  assert.equal(await h.models.Faq.countDocuments({ courseId: course._id }), 0);
  assert.equal(fs.existsSync(filePath), false);
  assert.equal(await storedFileCount(), 0, 'the database copy is deleted too');
});

test('batch upload: per-item duplicates and failures, derived status, retry', async () => {
  const { teacher, course } = await setup();
  await h.call('POST', `/api/courses/${course._id}/videos`, {
    token: teacher.token,
    form: h.videoForm('video', [{ name: 'existing.mp4', buffer: h.fakeMp4('exists') }]),
  });
  const res = await h.call('POST', `/api/courses/${course._id}/video-batches`, {
    token: teacher.token,
    form: h.videoForm(
      'videos',
      [
        { name: 'a.mp4', buffer: h.fakeMp4('b1') },
        { name: 'b.mp4', buffer: h.fakeMp4('exists') },
        { name: 'c.mp4', buffer: Buffer.from('broken content that is not a video....') },
        { name: 'd.mp4', buffer: h.fakeMp4('b1') },
      ],
      { titles: ['甲', '乙', '丙', '丁'] },
    ),
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const batch = res.body.data;
  assert.match(batch.batchId, /^batch_\d{14}_[a-f0-9]{8}$/);
  assert.deepEqual(batch.items.map((i) => i.uploadStatus), ['uploaded', 'duplicate', 'failed', 'duplicate']);
  assert.equal(batch.items[0].title, '甲');
  assert.equal(batch.status, 'processing');

  const videoId = batch.items[0].videoId;
  await h.call('POST', `/api/internal/videos/${videoId}/processing/fail`, { headers: SECRET, body: {} });
  const failed = await h.call('GET', `/api/video-batches/${batch.batchId}`, { token: teacher.token });
  assert.equal(failed.body.data.status, 'failed');
  const retry = await h.call('POST', `/api/video-batches/${batch.batchId}/retry`, { token: teacher.token });
  assert.equal(retry.body.data.status, 'processing');
  const inProgress = await h.call('POST', `/api/video-batches/${batch.batchId}/retry`, { token: teacher.token });
  assert.equal(inProgress.body.error.code, 'VIDEO_BATCH_RETRY_IN_PROGRESS');
  await h.call('POST', `/api/internal/videos/${videoId}/processing/start`, { headers: SECRET, body: {} });
  await h.call('POST', `/api/internal/videos/${videoId}/processing/complete`, { headers: SECRET, body: {} });
  const partial = await h.call('GET', `/api/video-batches/${batch.batchId}`, { token: teacher.token });
  assert.equal(partial.body.data.status, 'partial', 'an upload failure keeps the batch partial');

  const empty = await h.call('POST', `/api/courses/${course._id}/video-batches`, { token: teacher.token, form: new FormData() });
  assert.equal(empty.body.error.code, 'VIDEO_BATCH_FILES_REQUIRED');
});

test('deriveBatchStatus rules', () => {
  const vid = (status) => ({ processing: { status } });
  const item = (id, uploadStatus = 'uploaded') => ({ uploadStatus, videoId: id });
  const map = (entries) => new Map(entries);
  assert.equal(deriveBatchStatus([item('1'), item('2')], map([['1', vid('completed')], ['2', vid('queued')]])), 'processing');
  assert.equal(deriveBatchStatus([item('1'), item('2')], map([['1', vid('completed')], ['2', vid('completed')]])), 'completed');
  assert.equal(deriveBatchStatus([item('1'), item('2')], map([['1', vid('completed')], ['2', vid('failed')]])), 'partial');
  assert.equal(deriveBatchStatus([item('1')], map([['1', vid('failed')]])), 'failed');
  assert.equal(deriveBatchStatus([item(null, 'failed')], map([])), 'failed');
});

test('uploads are kept in the database: after the disk is wiped they still play and can be processed', async () => {
  const { ensureLocalSources, buildPipelineArgs } = require('../src/services/videoProcessing.service');
  const { teacher, student, course } = await setup();
  const original = h.fakeMp4('kept');
  const created = await h.call('POST', `/api/courses/${course._id}/videos`, { token: teacher.token, form: srtForm(original, '第四講.mp4') });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.data.hasFile, true);
  assert.equal(created.body.data.fileMissing, false);
  const id = created.body.data.id;
  const saved = await h.models.Video.findById(id).lean();
  assert.ok(saved.fileId && saved.subtitleFileId, 'video and subtitle are stored in GridFS');
  assert.equal(await storedFileCount(), 2);

  await h.models.Video.updateOne({ _id: id }, { $set: { 'processing.status': 'completed' } });
  await wipeDisk(id);
  const listed = await h.call('GET', `/api/courses/${course._id}/videos`, { token: teacher.token });
  const row = listed.body.data.find((v) => v.id === id);
  assert.equal(row.playback.type, 'local');
  assert.equal(row.fileMissing, false);

  const issued = await h.call('POST', `/api/videos/${id}/media-token`, { token: student.token });
  assert.equal(issued.status, 200, JSON.stringify(issued.body));
  const full = await fetch(`${h.baseUrl()}${issued.body.data.url}`);
  assert.equal(full.status, 200);
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), original, 'streamed from the database');
  const ranged = await fetch(`${h.baseUrl()}${issued.body.data.url}`, { headers: { range: 'bytes=4-7' } });
  assert.equal(ranged.status, 206);
  assert.equal(Buffer.from(await ranged.arrayBuffer()).toString('latin1'), 'ftyp');

  // A retry after the wipe: the pipeline gets the files back on disk first.
  const video = await h.models.Video.findById(id);
  assert.equal(await ensureLocalSources(video), null);
  assert.deepEqual(fs.readFileSync(video.filePath), original);
  assert.match(fs.readFileSync(video.subtitlePath, 'utf8'), /原子性/);
  const args = buildPipelineArgs(video);
  assert.equal(args[args.indexOf('--video-path') + 1], video.filePath);
  assert.equal(args[args.indexOf('--transcript-file') + 1], video.subtitlePath);
  assert.equal((await h.models.Video.findById(id).lean()).filePath, video.filePath, 'the new disk path is remembered');
});

test('a lesson that lost its file gets it back and keeps its transcript', async () => {
  const { teacher, student, course } = await setup();
  const original = h.fakeMp4('lesson4');
  const created = await h.call('POST', `/api/courses/${course._id}/videos`, {
    token: teacher.token,
    form: h.videoForm('video', [{ name: '第4講.mp4', buffer: original }], { title: '第4講：JOIN', week: '4' }),
  });
  const id = created.body.data.id;
  await h.call('POST', `/api/internal/videos/${id}/processing/start`, { headers: SECRET, body: {} });
  await h.models.VideoSegment.create({ videoId: id, courseId: course._id, chunkId: 'c1', text: 'JOIN 合併兩張表', startSec: 0, endSec: 5, embedding: [] });
  await h.call('POST', `/api/internal/videos/${id}/processing/complete`, { headers: SECRET, body: {} });

  // A video from before files were kept in the database, after a deploy wiped the disk.
  const legacy = await h.models.Video.findById(id).lean();
  await require('../src/services/videoFileStore.service').removeVideoFile(legacy.fileId);
  await h.models.Video.updateOne({ _id: id }, { $set: { fileId: null } });
  await wipeDisk(id);
  let row = (await h.call('GET', `/api/courses/${course._id}/videos`, { token: teacher.token })).body.data.find((v) => v.id === id);
  assert.equal(row.fileMissing, true);
  assert.equal(row.playback.type, 'none');

  // Uploading the same file again puts it back on the lesson instead of refusing a duplicate.
  const again = await h.call('POST', `/api/courses/${course._id}/videos`, {
    token: teacher.token,
    form: h.videoForm('video', [{ name: '第4講.mp4', buffer: original }], { title: '別的標題' }),
  });
  assert.equal(again.status, 201, JSON.stringify(again.body));
  assert.equal(again.body.data.id, id);
  assert.equal(again.body.data.restored, true);
  assert.equal(again.body.data.title, '第4講：JOIN', 'the lesson keeps its title');
  assert.equal(again.body.data.processing.status, 'completed', 'not processed again');
  assert.equal(again.body.data.fileMissing, false);
  assert.equal(await h.models.VideoSegment.countDocuments({ videoId: id }), 1, 'the transcript stays');
  assert.equal(await h.models.Video.countDocuments({}), 1);
  const duplicate = await h.call('POST', `/api/courses/${course._id}/videos`, { token: teacher.token, form: h.videoForm('video', [{ name: 'x.mp4', buffer: original }]) });
  assert.equal(duplicate.body.error.code, 'DUPLICATE_VIDEO', 'a file that is still there is a real duplicate');

  // 補上影片檔 from the list: also takes a re-exported copy with different bytes.
  const restoreForm = (buffer) => h.videoForm('video', [{ name: '第4講-重新匯出.mp4', buffer }]);
  const present = await h.call('PUT', `/api/videos/${id}/file`, { token: teacher.token, form: restoreForm(h.fakeMp4('re-export')) });
  assert.equal(present.status, 409);
  assert.equal(present.body.error.code, 'VIDEO_FILE_PRESENT');
  const before = await h.models.Video.findById(id).lean();
  await require('../src/services/videoFileStore.service').removeVideoFile(before.fileId);
  await wipeDisk(id);
  assert.equal((await h.call('PUT', `/api/videos/${id}/file`, { token: student.token, form: restoreForm(h.fakeMp4('s')) })).status, 403);
  const other = await h.call('POST', `/api/courses/${course._id}/videos`, { token: teacher.token, form: h.videoForm('video', [{ name: 'o.mp4', buffer: h.fakeMp4('other') }]) });
  const clash = await h.call('PUT', `/api/videos/${id}/file`, { token: teacher.token, form: restoreForm(h.fakeMp4('other')) });
  assert.equal(clash.body.error.code, 'DUPLICATE_VIDEO');
  assert.equal(clash.body.error.details.existingVideoId, other.body.data.id);
  const restored = await h.call('PUT', `/api/videos/${id}/file`, { token: teacher.token, form: restoreForm(h.fakeMp4('re-export')) });
  assert.equal(restored.status, 200, JSON.stringify(restored.body));
  assert.equal(restored.body.data.sameContent, false);
  assert.equal(restored.body.data.fileName, '第4講-重新匯出.mp4');
  assert.equal(restored.body.data.playback.type, 'local');
  assert.equal(await h.models.VideoSegment.countDocuments({ videoId: id }), 1);
  assert.equal(await storedFileCount(), 2, 'this lesson and the other one; the lost copy left nothing behind');
  const issued = await h.call('POST', `/api/videos/${id}/media-token`, { token: student.token });
  assert.equal(issued.status, 200);

  const linked = await h.call('POST', `/api/courses/${course._id}/videos/link`, { token: teacher.token, body: { url: 'https://youtu.be/dQw4w9WgXcQ' } });
  const notUpload = await h.call('PUT', `/api/videos/${linked.body.data.id}/file`, { token: teacher.token, form: restoreForm(h.fakeMp4('y')) });
  assert.equal(notUpload.body.error.code, 'VIDEO_NOT_UPLOADED');
});

test('a failed lesson whose file is put back is processed again', async () => {
  const { teacher, course } = await setup();
  const created = await h.call('POST', `/api/courses/${course._id}/videos`, { token: teacher.token, form: h.videoForm('video', [{ name: 'f.mp4', buffer: h.fakeMp4('f') }]) });
  const id = created.body.data.id;
  await h.call('POST', `/api/internal/videos/${id}/processing/fail`, { headers: SECRET, body: { errorCode: 'VIDEO_SOURCE_MISSING' } });
  const stored = await h.models.Video.findById(id).lean();
  await require('../src/services/videoFileStore.service').removeVideoFile(stored.fileId);
  await h.models.Video.updateOne({ _id: id }, { $set: { fileId: null } });
  await wipeDisk(id);
  const retry = await h.call('POST', `/api/videos/${id}/processing/retry`, { token: teacher.token });
  assert.equal(retry.body.error.code, 'VIDEO_SOURCE_MISSING');
  const restored = await h.call('PUT', `/api/videos/${id}/file`, { token: teacher.token, form: h.videoForm('video', [{ name: 'f.mp4', buffer: h.fakeMp4('f') }]) });
  assert.equal(restored.status, 200, JSON.stringify(restored.body));
  assert.equal(restored.body.data.sameContent, true);
  assert.equal(restored.body.data.processing.status, 'queued');
});

test('media stops at MEDIA_STORAGE_LIMIT_MB and leaves nothing behind', async () => {
  const { teacher, course } = await setup();
  const diskFiles = () => (fs.existsSync(`${h.UPLOAD_DIR}/videos`) ? fs.readdirSync(`${h.UPLOAD_DIR}/videos`).length : 0);
  const filesBefore = diskFiles();
  const limit = h.env.upload.mediaStorageLimitMb;
  h.env.upload.mediaStorageLimitMb = 0;
  try {
    const full = await h.call('POST', `/api/courses/${course._id}/videos`, { token: teacher.token, form: h.videoForm('video', [{ name: 'big.mp4', buffer: h.fakeMp4('big') }]) });
    assert.equal(full.status, 413);
    assert.equal(full.body.error.code, 'MEDIA_STORAGE_FULL');
    assert.match(full.body.error.message, /上限 0 MB/);
  } finally {
    h.env.upload.mediaStorageLimitMb = limit;
  }
  assert.equal(await h.models.Video.countDocuments({}), 0);
  assert.equal(await storedFileCount(), 0);
  assert.equal(diskFiles(), filesBefore);
});
