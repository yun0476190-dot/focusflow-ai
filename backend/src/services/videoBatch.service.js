'use strict';

const crypto = require('crypto');
const VideoBatch = require('../models/videoBatch.model');
const Video = require('../models/video.model');
const VideoSegment = require('../models/videoSegment.model');
const { env } = require('../config/env');
const { VIDEO_BATCH_STATUSES, VIDEO_BATCH_ITEM_UPLOAD_STATUSES, VIDEO_PROCESSING_STATUSES } = require('../constants/enums');
const { AppError, badRequest, conflict, notFound } = require('../utils/appError');
const { loadCourse, assertCanManageCourse } = require('./courseAccess.service');
const { registerUploadedFile, removeFileQuietly } = require('./video.service');
const videoProcessing = require('./videoProcessing.service');

const B = VIDEO_BATCH_STATUSES;
const U = VIDEO_BATCH_ITEM_UPLOAD_STATUSES;
const P = VIDEO_PROCESSING_STATUSES;

function pad(n) {
  return String(n).padStart(2, '0');
}

/** batch_YYYYMMDDhhmmss_xxxxxxxx (UTC) */
function generateBatchId(now = new Date()) {
  const stamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}${pad(now.getUTCHours())}${pad(
    now.getUTCMinutes(),
  )}${pad(now.getUTCSeconds())}`;
  return `batch_${stamp}_${crypto.randomBytes(4).toString('hex')}`;
}

function parseTitles(raw, count) {
  if (raw === undefined || raw === null || raw === '') return new Array(count).fill(null);
  let titles = raw;
  if (typeof raw === 'string') {
    try {
      titles = JSON.parse(raw);
    } catch {
      titles = [raw];
    }
  }
  if (!Array.isArray(titles)) titles = [titles];
  return Array.from({ length: count }, (_, i) => (titles[i] == null ? null : String(titles[i])));
}

/**
 * Batch status is derived from the item upload outcomes plus each created video's processing
 * status, so it can never disagree with the videos themselves.
 *   any video queued/processing           -> processing
 *   nothing uploaded, or every video failed -> failed
 *   all uploaded videos completed, no upload failures -> completed (duplicates are skips)
 *   otherwise                              -> partial
 */
function deriveBatchStatus(items, videosById) {
  const uploaded = items.filter((item) => item.uploadStatus === U.UPLOADED && item.videoId);
  const uploadFailures = items.filter((item) => item.uploadStatus === U.FAILED).length;
  if (!uploaded.length) return items.length && items.every((item) => item.uploadStatus === U.DUPLICATE) ? B.COMPLETED : B.FAILED;
  const statuses = uploaded.map((item) => videosById.get(String(item.videoId))?.processing?.status || 'deleted');
  if (statuses.some((s) => s === P.QUEUED || s === P.PROCESSING)) return B.PROCESSING;
  const completed = statuses.filter((s) => s === P.COMPLETED).length;
  if (completed === 0) return B.FAILED;
  if (completed === uploaded.length && uploadFailures === 0) return B.COMPLETED;
  return B.PARTIAL;
}

async function loadVideosForBatch(batch) {
  const ids = batch.items.filter((item) => item.videoId).map((item) => item.videoId);
  const videos = ids.length ? await Video.find({ _id: { $in: ids } }).lean() : [];
  return new Map(videos.map((video) => [String(video._id), video]));
}

function presentBatch(batch, videosById) {
  const items = batch.items.map((item) => {
    const video = item.videoId ? videosById.get(String(item.videoId)) : null;
    return {
      itemId: item.itemId,
      originalName: item.originalName,
      title: item.title,
      uploadStatus: item.uploadStatus,
      errorCode: item.errorCode || null,
      errorMessage: item.errorMessage || null,
      videoId: item.videoId ? String(item.videoId) : null,
      videoDeleted: Boolean(item.videoId) && !video,
      processing: video
        ? {
            status: video.processing?.status,
            errorCode: video.processing?.errorCode || null,
            errorMessage: video.processing?.errorMessage || null,
            attemptCount: video.processing?.attemptCount || 0,
          }
        : null,
    };
  });
  const count = (predicate) => items.filter(predicate).length;
  return {
    batchId: batch.batchId,
    courseId: String(batch.courseId),
    status: batch.status,
    processingMode: batch.processingMode,
    createdAt: batch.createdAt,
    updatedAt: batch.updatedAt,
    summary: {
      total: items.length,
      uploaded: count((i) => i.uploadStatus === U.UPLOADED),
      duplicate: count((i) => i.uploadStatus === U.DUPLICATE),
      uploadFailed: count((i) => i.uploadStatus === U.FAILED),
      queued: count((i) => i.processing?.status === P.QUEUED),
      processing: count((i) => i.processing?.status === P.PROCESSING),
      completed: count((i) => i.processing?.status === P.COMPLETED),
      failed: count((i) => i.processing?.status === P.FAILED),
    },
    items,
  };
}

async function createBatch(user, courseId, files, body = {}) {
  const list = Array.isArray(files) ? files : [];
  const cleanup = () => Promise.all(list.map((file) => removeFileQuietly(file.path)));
  let course;
  try {
    if (!list.length) throw badRequest('VIDEO_BATCH_FILES_REQUIRED', '請至少選擇一支影片');
    if (list.length > env.upload.maxBatchFiles) {
      throw badRequest('VIDEO_BATCH_LIMIT_EXCEEDED', `一次最多上傳 ${env.upload.maxBatchFiles} 支影片`);
    }
    course = await loadCourse(courseId);
    assertCanManageCourse(user, course);
  } catch (error) {
    await cleanup();
    throw error;
  }

  const titles = parseTitles(body.titles, list.length);
  const batch = await VideoBatch.create({
    batchId: generateBatchId(),
    courseId: course._id,
    createdBy: user._id,
    status: B.CREATING,
    processingMode: env.stt.batchPipelineEnabled ? 'pipeline_batch' : 'single_adapter',
    items: [],
  });

  const items = [];
  const createdVideoIds = [];
  // Sequential on purpose: the duplicate check of file N sees the videos created for 1..N-1.
  for (const [index, file] of list.entries()) {
    const itemId = `item_${index + 1}_${crypto.randomBytes(3).toString('hex')}`;
    const originalName = file.originalname || `video-${index + 1}`;
    try {
      const video = await registerUploadedFile({ course, user, file, title: titles[index], schedule: false });
      // A lesson that got its lost file back is not new: it keeps its own processing state.
      if (!video.$locals.restored) createdVideoIds.push(video._id);
      items.push({ itemId, originalName, title: video.title, videoId: video._id, uploadStatus: U.UPLOADED });
    } catch (error) {
      const known = error instanceof AppError;
      items.push({
        itemId,
        originalName,
        title: titles[index] || originalName,
        videoId: error.details?.existingVideoId || null,
        uploadStatus: known && error.code === 'DUPLICATE_VIDEO' ? U.DUPLICATE : U.FAILED,
        errorCode: known ? error.code : 'UPLOAD_FAILED',
        errorMessage: known ? error.message : '影片建立失敗',
      });
    }
  }

  // A duplicate's videoId points at the pre-existing video: keep it for the UI link, but it
  // must not influence this batch's status.
  const statusItems = items.map((item) => (item.uploadStatus === U.DUPLICATE ? { ...item, videoId: null } : item));
  batch.items = items;
  batch.status = createdVideoIds.length ? B.PROCESSING : deriveBatchStatus(statusItems, await loadVideosForBatch({ items: statusItems }));
  await batch.save();

  if (createdVideoIds.length) {
    if (batch.processingMode === 'pipeline_batch') {
      videoProcessing.scheduleBatchProcessing(batch.batchId, createdVideoIds);
    } else {
      createdVideoIds.forEach((id) => videoProcessing.scheduleVideoProcessing(id));
    }
  }
  return refreshBatchFor(batch);
}

/** Duplicate items reference someone else's video; status derivation ignores them. */
async function refreshBatchFor(batch) {
  const videosById = await loadVideosForBatch(batch);
  const statusItems = batch.items.map((item) =>
    item.uploadStatus === U.DUPLICATE ? { ...(typeof item.toObject === 'function' ? item.toObject() : item), videoId: null } : item,
  );
  const status = deriveBatchStatus(statusItems, videosById);
  if (status !== batch.status) {
    batch.status = status;
    await VideoBatch.updateOne({ _id: batch._id }, { $set: { status } });
  }
  return presentBatch(batch, videosById);
}

async function loadManageableBatch(user, batchId) {
  const id = String(batchId || '').trim();
  if (!/^batch_\d{14}_[a-f0-9]{8}$/.test(id)) throw notFound('VIDEO_BATCH_NOT_FOUND', '找不到批次');
  const batch = await VideoBatch.findOne({ batchId: id });
  if (!batch) throw notFound('VIDEO_BATCH_NOT_FOUND', '找不到批次');
  const course = await loadCourse(String(batch.courseId));
  assertCanManageCourse(user, course);
  return batch;
}

async function getBatch(user, batchId) {
  const batch = await loadManageableBatch(user, batchId);
  return refreshBatchFor(batch);
}

async function listCourseBatches(user, courseId, { limit = 20 } = {}) {
  const course = await loadCourse(courseId);
  assertCanManageCourse(user, course);
  const batches = await VideoBatch.find({ courseId: course._id })
    .sort({ createdAt: -1 })
    .limit(Math.min(Math.max(Number(limit) || 20, 1), 50));
  const result = [];
  for (const batch of batches) result.push(await refreshBatchFor(batch));
  return result;
}

/** Re-queues the batch's failed videos. Refused while any of its videos is still running. */
async function retryBatch(user, batchId) {
  const batch = await loadManageableBatch(user, batchId);
  const videosById = await loadVideosForBatch(batch);
  const own = batch.items.filter((item) => item.uploadStatus === U.UPLOADED && item.videoId);
  const videos = own.map((item) => videosById.get(String(item.videoId))).filter(Boolean);
  if (videos.some((video) => [P.QUEUED, P.PROCESSING].includes(video.processing?.status))) {
    throw conflict('VIDEO_BATCH_RETRY_IN_PROGRESS', '批次仍有影片在處理中，請稍後再重試');
  }
  const failed = videos.filter((video) => video.processing?.status === P.FAILED);
  if (!failed.length) throw conflict('VIDEO_BATCH_NOTHING_TO_RETRY', '此批次沒有處理失敗的影片');
  for (const video of failed) {
    await VideoSegment.deleteMany({ videoId: String(video._id) });
    await videoProcessing.requeueFailedVideo(await Video.findById(video._id)).catch((error) => {
      if (!(error instanceof AppError)) throw error;
    });
  }
  return refreshBatchFor(await VideoBatch.findById(batch._id));
}

module.exports = {
  generateBatchId,
  deriveBatchStatus,
  createBatch,
  getBatch,
  listCourseBatches,
  retryBatch,
  presentBatch,
};
