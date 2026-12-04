'use strict';

class AppError extends Error {
  constructor(statusCode, code, message, details) {
    super(message || code);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const badRequest = (code, message, details) => new AppError(400, code, message, details);
const unauthorized = (code = 'UNAUTHORIZED', message = '請先登入') => new AppError(401, code, message);
const forbidden = (code = 'FORBIDDEN', message = '沒有權限執行此操作') => new AppError(403, code, message);
const notFound = (code = 'NOT_FOUND', message = '找不到資源') => new AppError(404, code, message);
const conflict = (code, message, details) => new AppError(409, code, message, details);
const unprocessable = (code, message, details) => new AppError(422, code, message, details);
const tooMany = (code, message, details) => new AppError(429, code, message, details);

module.exports = { AppError, badRequest, unauthorized, forbidden, notFound, conflict, unprocessable, tooMany };
