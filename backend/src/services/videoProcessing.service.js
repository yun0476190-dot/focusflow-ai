'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const Video = require('../models/video.model');
const VideoSegment = require('../models/videoSegment.model');
const { env } = require('../config/env');
const { VIDEO_PROCESSING_STATUSES, VIDEO_SOURCE_TYPES } = require('../constants/enums');
const { conflict, notFound, AppError } = require('../utils/appError');
const { assertObjectId } = require('../utils/objectId');
const logger = require('../utils/logger');
const queue = require('./videoProcessingQueue.service');
const sttProcess = require('./sttProcess.service');
const { clearFaqsForVideoCourses } = require('./faqCache.service');
const { fanoutVideoCompletedNotifications } = require('./notification.service');
const youtubeUpload = require('./youtubeUpload.service');
const videoFiles = require('./videoFileStore.service');

const S = VIDEO_PROCESSING_STATUSES;

function createQueuedProcessingState(now = new Date()) {
  return { status: S.QUEUED, queuedAt: now, attemptCount: 0, errorCode: null, errorMessage: null };
}

function transitionError(from, to) {
  return conflict('VIDEO_PROCESSING_TRANSITION_INVALID', `影片處理狀態無法由 ${from} 轉為 ${to}`, { from, to });
}

async function loadVideo(videoId) {
  const id = assertObjectId(String(videoId), 'videoId');
  const video = await Video.findById(id);
  if (!video) throw notFound('VIDEO_NOT_FOUND', '找不到影片');
  return video;
}

/** queued -> processing. A repeated start while processing is acknowledged without recounting. */
async function startVideoProcessing(videoId) {
  const id = assertObjectId(String(videoId), 'videoId');
  const now = new Date();
  const updated = await Video.findOneAndUpdate(
    { _id: id, 'processing.status': S.QUEUED },
    { $set: { 'processing.status': S.PROCESSING, 'processing.startedAt': now }, $inc: { 'processing.attemptCount': 1 } },
    { new: true },
  );
  if (updated) return updated;
  const video = await loadVideo(id);
  if (video.processing.status === S.PROCESSING) return video;
  throw transitionError(video.processing.status, S.PROCESSING);
}

/**
 * Completion side effects. They run again on a repeated `complete` webhook, so a failed cache
 * clear or notification fan-out can be retried safely (notifications are deduped).
 */
async function runCompletionSideEffects(video) {
  await clearFaqsForVideoCourses(video);
  await fanoutVideoCompletedNotifications(video);
  // Chapters and key points (required lazily: videoOutline.service depends on video.service).
  require('./videoOutline.service').scheduleOutline(video);
  if (youtubeUpload.shouldAutoUpload(video)) {
    youtubeUpload.scheduleAutoUpload(video._id);
  }
}

/** processing -> completed. A repeated complete re-runs the side effects only. */
async function completeVideoProcessing(videoId, { durationSec } = {}) {
  const id = assertObjectId(String(videoId), 'videoId');
  const set = {
    'processing.status': S.COMPLETED,
    'processing.completedAt': new Date(),
    'processing.errorCode': null,
    'processing.errorMessage': null,
  };
  if (Number.isFinite(Number(durationSec)) && Number(durationSec) >= 0) set.durationSec = Number(durationSec);
  let video = await Video.findOneAndUpdate({ _id: id, 'processing.status': S.PROCESSING }, { $set: set }, { new: true });
  if (!video) {
    video = await loadVideo(id);
    if (video.processing.status !== S.COMPLETED) throw transitionError(video.processing.status, S.COMPLETED);
  }
  try {
    await runCompletionSideEffects(video);
  } catch (error) {
    logger.error('video_completion_side_effects_failed', { videoId: String(id), error: error.message });
    throw new AppError(503, 'COMPLETION_SIDE_EFFECTS_FAILED', '影片已完成，但快取清除或通知失敗，請重送完成事件');
  }
  return video;
}

/** queued|processing -> failed. A repeated fail keeps the first reason. */
async function failVideoProcessing(videoId, { errorCode = 'PIPELINE_FAILED', errorMessage = '影片處理失敗' } = {}) {
  const id = assertObjectId(String(videoId), 'videoId');
  const updated = await Video.findOneAndUpdate(
    { _id: id, 'processing.status': { $in: [S.QUEUED, S.PROCESSING] } },
    {
      $set: {
        'processing.status': S.FAILED,
        'processing.failedAt': new Date(),
        'processing.errorCode': String(errorCode).slice(0, 80),
        'processing.errorMessage': String(errorMessage).slice(0, 500),
      },
    },
    { new: true },
  );
  if (updated) return updated;
  const video = await loadVideo(id);
  if (video.processing.status === S.FAILED) return video;
  throw transitionError(video.processing.status, S.FAILED);
}

const onDisk = (filePath) => Boolean(filePath && fs.existsSync(filePath));

function sourceAvailable(video) {
  if (video.sourceType === VIDEO_SOURCE_TYPES.UPLOAD) return Boolean(video.fileId) || onDisk(video.filePath);
  return Boolean(video.sourceUrl);
}

/**
 * The pipeline reads local files. When the host's disk was wiped (every deploy or restart on
 * the free plan), download the video and its subtitle back from the database first, and
 * remember where. Returns null when ready, or the reason it cannot be processed.
 */
async function ensureLocalSources(video) {
  const set = {};
  try {
    if (video.sourceType === VIDEO_SOURCE_TYPES.UPLOAD && !onDisk(video.filePath)) {
      if (!video.fileId) return { errorCode: 'VIDEO_SOURCE_MISSING', errorMessage: '找不到原始影片檔，請在影片列表按「補上影片檔」重新上傳' };
      const extension = path.extname(video.fileName || video.filePath || '') || '.mp4';
      set.filePath = await videoFiles.downloadVideoFile(video.fileId, path.join(env.upload.dir, 'videos', `${video._id}${extension}`));
    }
    if (video.subtitleFileId && !onDisk(video.subtitlePath)) {
      const extension = path.extname(video.subtitlePath || '') || '.srt';
      set.subtitlePath = await videoFiles.downloadVideoFile(video.subtitleFileId, path.join(env.upload.dir, 'videos', `${video._id}-subtitle${extension}`));
    }
  } catch (error) {
    logger.warn('video_source_download_failed', { videoId: String(video._id), error: error.message });
    return { errorCode: 'VIDEO_SOURCE_MISSING', errorMessage: `無法從資料庫取回影片檔：${error.message}` };
  }
  if (Object.keys(set).length) {
    Object.assign(video, set);
    await Video.updateOne({ _id: video._id }, { $set: set });
  }
  return null;
}

/** failed -> queued (manual retry). The caller has already checked manage permission. */
async function requeueFailedVideo(video) {
  if (video.processing.status !== S.FAILED) throw transitionError(video.processing.status, S.QUEUED);
  if (!sourceAvailable(video)) {
    throw conflict('VIDEO_SOURCE_MISSING', '找不到原始影片檔，請重新上傳');
  }
  const updated = await Video.findOneAndUpdate(
    { _id: video._id, 'processing.status': S.FAILED },
    {
      $set: {
        'processing.status': S.QUEUED,
        'processing.queuedAt': new Date(),
        'processing.startedAt': null,
        'processing.completedAt': null,
        'processing.failedAt': null,
        'processing.errorCode': null,
        'processing.errorMessage': null,
      },
    },
    { new: true },
  );
  if (!updated) throw transitionError('unknown', S.QUEUED);
  scheduleVideoProcessing(updated);
  return updated;
}

function buildPipelineArgs(video) {
  const args = ['--video-id', String(video._id), '--course-id', String(video.courseId), '--title', video.title];
  if (video.sourceType === VIDEO_SOURCE_TYPES.UPLOAD) args.push('--video-path', video.filePath);
  else args.push('--youtube-url', video.sourceUrl);
  if (video.subtitlePath && fs.existsSync(video.subtitlePath)) args.push('--transcript-file', video.subtitlePath);
  return args;
}

function exitToError(result) {
  if (result.spawnError) {
    return { errorCode: 'STT_ENGINE_UNAVAILABLE', errorMessage: `無法啟動 AI Pipeline：${result.spawnError}` };
  }
  const lastLine = String(result.stderrTail || '').trim().split(/\r?\n/).filter(Boolean).pop() || '';
  const errorCode = result.code === 3 ? 'STT_ENGINE_UNAVAILABLE' : 'STT_PROCESS_EXITED';
  return { errorCode, errorMessage: `${sttProcess.describeExit(result.code, result.signal)}${lastLine ? `：${lastLine}` : ''}` };
}

/**
 * After the pipeline exits, make sure the video did not get stuck: if the webhooks never
 * arrived (e.g. network) but segments exist and the exit was clean, complete it here;
 * otherwise mark it failed with the exit reason.
 */
async function reconcileAfterExit(videoId, result) {
  const video = await Video.findById(videoId);
  if (!video || ![S.QUEUED, S.PROCESSING].includes(video.processing.status)) return;
  if (result.code === 0) {
    const segments = await VideoSegment.countDocuments({ videoId: String(video._id) });
    if (segments > 0) {
      if (video.processing.status === S.QUEUED) await startVideoProcessing(video._id);
      await completeVideoProcessing(video._id, {});
      return;
    }
    await failVideoProcessing(video._id, { errorCode: 'NO_SEGMENTS_PRODUCED', errorMessage: 'pipeline 結束但沒有產生任何片段' });
    return;
  }
  await failVideoProcessing(video._id, exitToError(result));
}

async function runSingleVideoJob(videoId) {
  const video = await Video.findById(videoId);
  if (!video || video.processing.status !== S.QUEUED) return;
  const missing = await ensureLocalSources(video);
  if (missing) {
    await failVideoProcessing(video._id, missing);
    return;
  }
  const result = await sttProcess.runPipeline(env.stt.scriptPath, buildPipelineArgs(video));
  if (result.code !== 0) logger.warn('pipeline_exit_nonzero', { videoId: String(videoId), code: result.code, stderr: result.stderrTail.slice(-500) });
  await reconcileAfterExit(videoId, result);
}

async function runBatchJob(batchKey, videoIds) {
  const queued = await Video.find({ _id: { $in: videoIds }, 'processing.status': S.QUEUED }).lean();
  const videos = [];
  for (const video of queued) {
    const missing = await ensureLocalSources(video);
    if (missing) await failVideoProcessing(video._id, missing);
    else videos.push(video);
  }
  if (!videos.length) return;
  const requestPath = path.join(os.tmpdir(), `focusflow-${batchKey}-${Date.now()}.json`);
  await fs.promises.writeFile(
    requestPath,
    JSON.stringify({ batchId: batchKey, videos: videos.map((v) => ({ args: buildPipelineArgs(v), videoId: String(v._id) })) }),
    'utf8',
  );
  try {
    const result = await sttProcess.runPipeline(env.stt.batchScriptPath, ['--batch-request', requestPath]);
    for (const video of videos) {
      await reconcileAfterExit(video._id, result.code === 0 ? result : { ...result, code: result.code ?? 1 });
    }
  } finally {
    fs.promises.unlink(requestPath).catch(() => {});
  }
}

function scheduleVideoProcessing(video) {
  if (!env.stt.autoProcess) return false;
  const id = String(video._id || video);
  return queue.enqueue(`video:${id}`, () => runSingleVideoJob(id));
}

function scheduleBatchProcessing(batchId, videoIds) {
  if (!env.stt.autoProcess || !videoIds.length) return false;
  return queue.enqueue(`batch:${batchId}`, () => runBatchJob(batchId, videoIds.map(String)));
}

/** Boot recovery: videos left `queued` by a restart are re-scheduled; stale `processing` fail. */
async function recoverQueuedVideos() {
  if (!env.stt.autoProcess) return { requeued: 0, failed: 0 };
  const staleBefore = new Date(Date.now() - 6 * 60 * 60 * 1000);
  const stale = await Video.updateMany(
    { 'processing.status': S.PROCESSING, 'processing.startedAt': { $lt: staleBefore } },
    {
      $set: {
        'processing.status': S.FAILED,
        'processing.failedAt': new Date(),
        'processing.errorCode': 'PROCESSING_INTERRUPTED',
        'processing.errorMessage': '伺服器重啟時處理中斷，請重試',
      },
    },
  );
  const queued = await Video.find({ 'processing.status': S.QUEUED, deletedAt: null }).select('_id').lean();
  queued.forEach((video) => scheduleVideoProcessing(video._id));
  return { requeued: queued.length, failed: stale.modifiedCount };
}

module.exports = {
  createQueuedProcessingState,
  startVideoProcessing,
  completeVideoProcessing,
  failVideoProcessing,
  requeueFailedVideo,
  scheduleVideoProcessing,
  scheduleBatchProcessing,
  recoverQueuedVideos,
  reconcileAfterExit,
  buildPipelineArgs,
  ensureLocalSources,
  runCompletionSideEffects,
};
