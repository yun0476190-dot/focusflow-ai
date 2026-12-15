'use strict';

/**
 * Short videos are kept in MongoDB (GridFS bucket `shortFiles`), not on the host's disk: the
 * free hosting plan wipes its disk on every deploy or restart, which used to leave published
 * shorts on the wall with nothing to play. Older assets may still point at a disk file
 * (`filePath`); those keep working for as long as the file is there.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { pipeline } = require('stream/promises');
const mongoose = require('mongoose');
const { env } = require('../config/env');
const { sendWithRange, sendFileWithRange, mimeTypeOf } = require('../utils/rangeStream');
const logger = require('../utils/logger');

const BUCKET_NAME = 'shortFiles';

function bucket() {
  return new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: BUCKET_NAME });
}

function filesCollection() {
  return mongoose.connection.db.collection(`${BUCKET_NAME}.files`);
}

/** Copies an uploaded file into the database. Returns its GridFS id and size in bytes. */
async function storeShortFile(localPath, fileName) {
  // Lazily required: videoFileStore counts this bucket too.
  await require('./videoFileStore.service').assertMediaRoom((await fs.promises.stat(localPath)).size);
  const name = fileName || path.basename(localPath);
  const upload = bucket().openUploadStream(name, { metadata: { contentType: mimeTypeOf(name) } });
  try {
    await pipeline(fs.createReadStream(localPath), upload);
  } catch (error) {
    await removeShortFile(upload.id);
    throw error;
  }
  const stored = await filesCollection().findOne({ _id: upload.id }, { projection: { length: 1 } });
  return { fileId: upload.id, size: stored ? stored.length : null };
}

/** Deletes a stored file; a file that is already gone is not an error. */
async function removeShortFile(fileId) {
  if (!fileId) return;
  try {
    await bucket().delete(fileId);
  } catch (error) {
    if (!/file not found/i.test(error.message)) logger.warn('short_file_remove_failed', { fileId: String(fileId), error: error.message });
  }
}

async function localFileExists(filePath) {
  return filePath ? fs.promises.access(filePath).then(() => true, () => false) : false;
}

/** Whether an asset still has a playable file, in the database or (older assets) on disk. */
async function hasShortFile(asset) {
  if (asset.fileId) return Boolean(await filesCollection().countDocuments({ _id: asset.fileId }, { limit: 1 }));
  return localFileExists(asset.filePath);
}

/** hasShortFile for many assets with one query: the set of asset ids whose file is there. */
async function assetIdsWithFile(assets) {
  const fileIds = assets.filter((a) => a.fileId).map((a) => a.fileId);
  const stored = fileIds.length ? await filesCollection().find({ _id: { $in: fileIds } }, { projection: { _id: 1 } }).toArray() : [];
  const storedIds = new Set(stored.map((f) => String(f._id)));
  const present = new Set();
  await Promise.all(
    assets.map(async (asset) => {
      const ok = asset.fileId ? storedIds.has(String(asset.fileId)) : await localFileExists(asset.filePath);
      if (ok) present.add(String(asset._id));
    }),
  );
  return present;
}

/** Streams an asset's file with Range support. Throws an ENOENT-coded error when it is gone. */
async function sendShortFile(req, res, asset) {
  if (!asset.fileId) return sendFileWithRange(req, res, asset.filePath);
  const stored = await filesCollection().findOne({ _id: asset.fileId });
  if (!stored) throw Object.assign(new Error('short file not found'), { code: 'ENOENT' });
  return sendWithRange(req, res, {
    size: stored.length,
    contentType: stored.metadata?.contentType || mimeTypeOf(stored.filename),
    // GridFS `end` is exclusive; the range helper's is inclusive.
    open: (start, end) => bucket().openDownloadStream(asset.fileId, { start, end: end + 1 }),
    source: `gridfs:${asset.fileId}`,
  });
}

/**
 * Runs fn(localPath) with the asset's file on disk (YouTube uploads read a local file): a
 * database file is copied to a temporary file that is deleted afterwards.
 */
async function withLocalShortFile(asset, fn) {
  if (!asset.fileId) return fn(asset.filePath);
  const dir = path.join(env.upload.dir, 'tmp');
  await fs.promises.mkdir(dir, { recursive: true });
  const extension = path.extname(asset.fileName || '') || '.mp4';
  const tmpPath = path.join(dir, `short-${crypto.randomBytes(8).toString('hex')}${extension}`);
  try {
    await pipeline(bucket().openDownloadStream(asset.fileId), fs.createWriteStream(tmpPath));
    return await fn(tmpPath);
  } finally {
    await fs.promises.unlink(tmpPath).catch(() => {});
  }
}

module.exports = {
  BUCKET_NAME,
  storeShortFile,
  removeShortFile,
  hasShortFile,
  assetIdsWithFile,
  sendShortFile,
  withLocalShortFile,
};
