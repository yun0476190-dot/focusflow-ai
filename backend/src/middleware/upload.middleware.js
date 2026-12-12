'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { env } = require('../config/env');
const { AppError } = require('../utils/appError');

const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.mkv']);
/** Shorts may also be WebM: what Firefox records when a teacher makes one in the studio. */
const SHORT_VIDEO_EXTENSIONS = new Set([...VIDEO_EXTENSIONS, '.webm']);

const formatList = (extensions) => [...extensions].map((ext) => ext.slice(1).toUpperCase()).join('、');

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Browsers send multipart file names as latin1; re-decode as UTF-8 so Chinese file names
 * survive (e.g. "第三講.mp4").
 */
function decodeOriginalName(name) {
  if (!name) return '';
  // Characters above U+00FF mean the name is already proper Unicode.
  if (/[^\u0000-ÿ]/.test(name)) return name;
  const decoded = Buffer.from(name, 'latin1').toString('utf8');
  return decoded.includes('�') ? name : decoded;
}

function diskStorage(subdir) {
  return multer.diskStorage({
    destination(req, file, cb) {
      try {
        cb(null, ensureDir(path.join(env.upload.dir, subdir)));
      } catch (error) {
        cb(error);
      }
    },
    filename(req, file, cb) {
      file.originalname = decodeOriginalName(file.originalname);
      const ext = path.extname(file.originalname).toLowerCase();
      cb(null, `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`);
    },
  });
}

const SUBTITLE_EXTENSIONS = new Set(['.srt', '.vtt']);
const MAX_SUBTITLE_MB = 5;

function videoFileFilterFor(extensions) {
  return function videoFileFilter(req, file, cb) {
    const ext = path.extname(decodeOriginalName(file.originalname)).toLowerCase();
    if (file.fieldname === 'subtitle') {
      if (!SUBTITLE_EXTENSIONS.has(ext)) return cb(new AppError(400, 'INVALID_SUBTITLE_FILE', '字幕只接受 SRT 或 VTT 檔'));
      return cb(null, true);
    }
    if (!String(file.mimetype || '').startsWith('video/') || !extensions.has(ext)) {
      return cb(new AppError(400, 'INVALID_FILE_TYPE', `只接受 ${formatList(extensions)} 影片檔`));
    }
    return cb(null, true);
  };
}

const videoFileFilter = videoFileFilterFor(VIDEO_EXTENSIONS);

function createVideoUpload(subdir = 'videos', extensions = VIDEO_EXTENSIONS) {
  return multer({
    storage: diskStorage(subdir),
    limits: { fileSize: env.upload.maxVideoSizeMb * 1024 * 1024, files: env.upload.maxBatchFiles },
    fileFilter: videoFileFilterFor(extensions),
  });
}

/** Removes files written by multer when a request is rejected after upload. */
function cleanupUploadedFiles(req) {
  const files = [];
  if (req.file) files.push(req.file);
  if (Array.isArray(req.files)) files.push(...req.files);
  else if (req.files && typeof req.files === 'object') Object.values(req.files).forEach((list) => files.push(...list));
  for (const file of files) {
    if (file && file.path) fs.promises.unlink(file.path).catch(() => {});
  }
}

/** Wraps a multer middleware so its errors become AppErrors and leftovers are deleted. */
function handleUpload(multerMiddleware) {
  return function uploadHandler(req, res, next) {
    multerMiddleware(req, res, (error) => {
      if (!error) return next();
      cleanupUploadedFiles(req);
      if (error instanceof AppError) return next(error);
      if (error instanceof multer.MulterError) {
        if (error.code === 'LIMIT_FILE_SIZE') {
          if (error.field === 'subtitle') return next(new AppError(413, 'FILE_TOO_LARGE', `字幕檔不可超過 ${MAX_SUBTITLE_MB} MB`));
          return next(new AppError(413, 'FILE_TOO_LARGE', `單一影片不可超過 ${env.upload.maxVideoSizeMb} MB`));
        }
        if (error.code === 'LIMIT_FILE_COUNT' || error.code === 'LIMIT_UNEXPECTED_FILE') {
          return next(new AppError(400, 'UPLOAD_ERROR', `一次最多上傳 ${env.upload.maxBatchFiles} 支影片`));
        }
        return next(new AppError(400, 'UPLOAD_ERROR', error.message));
      }
      return next(error);
    });
  };
}

const videoUpload = createVideoUpload('videos');
const shortAssetUpload = createVideoUpload('shorts', SHORT_VIDEO_EXTENSIONS);

/** A subtitle next to a linked video: multipart requests only, JSON bodies pass through. */
const subtitleUpload = multer({
  storage: diskStorage('videos'),
  limits: { fileSize: MAX_SUBTITLE_MB * 1024 * 1024, files: 1 },
  fileFilter(req, file, cb) {
    if (file.fieldname !== 'subtitle') return cb(new AppError(400, 'UPLOAD_ERROR', '只能附上一個字幕檔（欄位 subtitle）'));
    return videoFileFilter(req, file, cb);
  },
});

module.exports = {
  uploadSingleVideo: [
    handleUpload(videoUpload.fields([{ name: 'video', maxCount: 1 }, { name: 'subtitle', maxCount: 1 }])),
    (req, res, next) => {
      req.file = req.files?.video?.[0];
      req.subtitleFile = req.files?.subtitle?.[0];
      next();
    },
  ],
  uploadOptionalSubtitle: [
    handleUpload(subtitleUpload.fields([{ name: 'subtitle', maxCount: 1 }])),
    (req, res, next) => {
      req.subtitleFile = req.files?.subtitle?.[0];
      next();
    },
  ],
  uploadVideoBatch: handleUpload(videoUpload.array('videos', env.upload.maxBatchFiles)),
  uploadShortAsset: handleUpload(shortAssetUpload.single('file')),
  handleUpload,
  cleanupUploadedFiles,
  decodeOriginalName,
  VIDEO_EXTENSIONS,
  SHORT_VIDEO_EXTENSIONS,
};
