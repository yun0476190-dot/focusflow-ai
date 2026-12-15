'use strict';

/**
 * Course video files (and their .srt/.vtt subtitles) are kept in MongoDB (GridFS bucket
 * `videoFiles`), not only on the host's disk: the free hosting plan wipes its disk on every
 * deploy or restart, which left lessons with a transcript and quizzes but nothing to play.
 *
 * The disk copy (`filePath`) stays as a cache: the transcription pipeline is a separate
 * process that reads a local file, so a video whose disk copy is gone is downloaded back from
 * the database before it is processed again. Older videos that only have a disk copy keep
 * working for as long as that file is there.
 */

const fs = require('fs');
const path = require('path');
const { pipeline } = require('stream/promises');
const mongoose = require('mongoose');
const { env } = require('../config/env');
const { AppError } = require('../utils/appError');
const { sendWithRange, mimeTypeOf } = require('../utils/rangeStream');
const logger = require('../utils/logger');

const BUCKET_NAME = 'videoFiles';
/** Every GridFS bucket that holds media and counts against MEDIA_STORAGE_LIMIT_MB. */
const MEDIA_BUCKETS = [BUCKET_NAME, 'shortFiles'];
const MB = 1024 * 1024;

function bucket() {
  return new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: BUCKET_NAME });
}

function filesCollection() {
  return mongoose.connection.db.collection(`${BUCKET_NAME}.files`);
}

/** Bytes of media stored in the database, all buckets together. */
async function mediaBytesUsed() {
  const totals = await Promise.all(
    MEDIA_BUCKETS.map(async (name) => {
      const [row] = await mongoose.connection.db
        .collection(`${name}.files`)
        .aggregate([{ $group: { _id: null, total: { $sum: '$length' } } }])
        .toArray();
      return row ? row.total : 0;
    }),
  );
  return totals.reduce((sum, n) => sum + n, 0);
}

/** Refuses (413 MEDIA_STORAGE_FULL) a file that would take media past the storage limit. */
async function assertMediaRoom(incomingBytes) {
  const limit = env.upload.mediaStorageLimitMb * MB;
  const used = await mediaBytesUsed();
  if (used + incomingBytes <= limit) return;
  const usedMb = Math.round(used / MB);
  throw new AppError(
    413,
    'MEDIA_STORAGE_FULL',
    `影片儲存空間不足：已用 ${usedMb} MB，上限 ${env.upload.mediaStorageLimitMb} MB，這個檔案 ${Math.ceil(incomingBytes / MB)} MB。請先刪除不需要的影片或短影音。`,
    { usedBytes: used, limitBytes: limit, incomingBytes },
  );
}

/** Copies a local file into the database. Returns its GridFS id and size in bytes. */
async function storeVideoFile(localPath, fileName) {
  const { size } = await fs.promises.stat(localPath);
  await assertMediaRoom(size);
  const name = fileName || path.basename(localPath);
  const upload = bucket().openUploadStream(name, { metadata: { contentType: mimeTypeOf(name) } });
  try {
    await pipeline(fs.createReadStream(localPath), upload);
  } catch (error) {
    await removeVideoFile(upload.id);
    throw error;
  }
  return { fileId: upload.id, size };
}

/** Deletes a stored file; a file that is already gone is not an error. */
async function removeVideoFile(fileId) {
  if (!fileId) return;
  try {
    await bucket().delete(fileId);
  } catch (error) {
    if (!/file not found/i.test(error.message)) logger.warn('video_file_remove_failed', { fileId: String(fileId), error: error.message });
  }
}

/** Whether the database still holds the file. */
async function isStored(fileId) {
  return Boolean(fileId) && Boolean(await filesCollection().countDocuments({ _id: fileId }, { limit: 1 }));
}

/** Streams a stored file with Range support. Throws an ENOENT-coded error when it is gone. */
async function sendVideoFile(req, res, fileId) {
  const stored = await filesCollection().findOne({ _id: fileId });
  if (!stored) throw Object.assign(new Error('video file not found'), { code: 'ENOENT' });
  return sendWithRange(req, res, {
    size: stored.length,
    contentType: stored.metadata?.contentType || mimeTypeOf(stored.filename),
    // GridFS `end` is exclusive; the range helper's is inclusive.
    open: (start, end) => bucket().openDownloadStream(fileId, { start, end: end + 1 }),
    source: `gridfs:${fileId}`,
  });
}

/** Writes a stored file to `targetPath` (its folder is created). */
async function downloadVideoFile(fileId, targetPath) {
  await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });
  const partial = `${targetPath}.part`;
  try {
    await pipeline(bucket().openDownloadStream(fileId), fs.createWriteStream(partial));
    await fs.promises.rename(partial, targetPath);
  } catch (error) {
    await fs.promises.unlink(partial).catch(() => {});
    throw error;
  }
  return targetPath;
}

module.exports = {
  BUCKET_NAME,
  mediaBytesUsed,
  assertMediaRoom,
  storeVideoFile,
  removeVideoFile,
  isStored,
  sendVideoFile,
  downloadVideoFile,
};
