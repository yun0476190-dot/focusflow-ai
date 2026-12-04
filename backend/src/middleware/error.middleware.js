'use strict';

const mongoose = require('mongoose');
const { env } = require('../config/env');
const { AppError } = require('../utils/appError');
const { buildErrorBody } = require('../utils/apiResponse');
const logger = require('../utils/logger');

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  let status = 500;
  let code = 'INTERNAL_ERROR';
  let message = '伺服器發生錯誤，請稍後再試';
  let details;

  if (err instanceof AppError) {
    status = err.statusCode;
    code = err.code;
    message = err.message;
    details = err.details;
  } else if (err instanceof mongoose.Error.ValidationError) {
    status = 400;
    code = 'VALIDATION_ERROR';
    message = '資料欄位驗證失敗';
    details = Object.fromEntries(Object.entries(err.errors).map(([key, value]) => [key, value.message]));
  } else if (err instanceof mongoose.Error.CastError) {
    status = 400;
    code = 'INVALID_ID';
    message = `${err.path} 格式不正確`;
  } else if (err && err.code === 11000) {
    status = 409;
    code = 'DUPLICATE_RESOURCE';
    message = '資料已存在';
  } else if (err && err.type === 'entity.parse.failed') {
    status = 400;
    code = 'INVALID_JSON';
    message = '請求內容不是有效的 JSON';
  } else if (err && err.type === 'entity.too.large') {
    status = 413;
    code = 'PAYLOAD_TOO_LARGE';
    message = '請求內容過大';
  }

  if (status >= 500) {
    logger.error('request_failed', { method: req.method, path: req.originalUrl, code, error: err && err.message });
  }
  // Production never leaks internal details for 5xx.
  if (status >= 500 && env.isProduction && !(err instanceof AppError)) details = undefined;
  if (!res.headersSent) res.status(status).json(buildErrorBody(code, message, details));
}

function notFoundHandler(req, res) {
  res.status(404).json(buildErrorBody('NOT_FOUND', `找不到路徑 ${req.method} ${req.path}`));
}

module.exports = { errorHandler, notFoundHandler };
