'use strict';

const multer = require('multer');
const { IMAGE_MIME_TYPES } = require('../constants/enums');
const { AppError } = require('../utils/appError');
const { handleUpload } = require('./upload.middleware');

function imageFilter(req, file, cb) {
  if (!IMAGE_MIME_TYPES.includes(file.mimetype)) {
    return cb(new AppError(400, 'INVALID_AVATAR_TYPE', '只接受 JPEG、PNG 或 WebP 圖片'));
  }
  return cb(null, true);
}

const avatarMulter = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 1024 * 1024, files: 1 },
  fileFilter: imageFilter,
});

const feedbackMulter = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 3 },
  fileFilter: imageFilter,
});

const csvMulter = multer({ storage: multer.memoryStorage(), limits: { fileSize: 1024 * 1024, files: 1 } });

function mapSizeError(code, message) {
  return function sizeAware(mw) {
    return function wrapped(req, res, next) {
      mw(req, res, (error) => {
        if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
          return next(new AppError(413, code, message));
        }
        if (error instanceof multer.MulterError && (error.code === 'LIMIT_FILE_COUNT' || error.code === 'LIMIT_UNEXPECTED_FILE')) {
          return next(new AppError(400, 'UPLOAD_ERROR', '附件數量超過上限'));
        }
        return next(error);
      });
    };
  };
}

module.exports = {
  uploadAvatar: mapSizeError('AVATAR_TOO_LARGE', '頭貼不可超過 1 MiB')(avatarMulter.single('avatar')),
  uploadFeedbackAttachments: mapSizeError('ATTACHMENT_TOO_LARGE', '單張截圖不可超過 10 MiB')(
    feedbackMulter.array('attachments', 3),
  ),
  uploadCsv: handleUpload(csvMulter.single('file')),
};
