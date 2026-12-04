'use strict';

const crypto = require('crypto');
const { env } = require('../config/env');
const { AppError } = require('../utils/appError');

function computeLineSignature(rawBody, channelSecret) {
  return crypto.createHmac('sha256', channelSecret).update(rawBody).digest('base64');
}

/** Verifies X-Line-Signature over the *raw* request body (captured in app.js). */
function verifyLineSignature(req, res, next) {
  const secret = env.line.channelSecret;
  if (!secret) return next(new AppError(500, 'LINE_NOT_CONFIGURED', 'LINE Channel Secret 尚未設定'));
  const signature = req.get('x-line-signature');
  if (!signature) return next(new AppError(401, 'LINE_SIGNATURE_MISSING', '缺少 LINE 簽章'));
  const rawBody = req.rawBody || Buffer.from('');
  const expected = Buffer.from(computeLineSignature(rawBody, secret));
  const received = Buffer.from(signature);
  if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) {
    return next(new AppError(401, 'LINE_SIGNATURE_INVALID', 'LINE 簽章驗證失敗'));
  }
  return next();
}

module.exports = { verifyLineSignature, computeLineSignature };
