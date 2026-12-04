'use strict';

const crypto = require('crypto');
const { env } = require('../config/env');
const { AppError } = require('../utils/appError');

/** Protects the Pipeline -> backend processing webhooks with a shared secret (not JWT). */
function requireProcessingSecret(req, res, next) {
  const expectedSecret = env.stt.processingWebhookSecret;
  if (!expectedSecret) {
    return next(new AppError(503, 'PROCESSING_WEBHOOK_NOT_CONFIGURED', 'PROCESSING_WEBHOOK_SECRET 尚未設定'));
  }
  const provided = req.get('x-processing-secret') || '';
  const a = Buffer.from(provided);
  const b = Buffer.from(expectedSecret);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return next(new AppError(401, 'UNAUTHORIZED', 'Processing secret 驗證失敗'));
  }
  return next();
}

module.exports = { requireProcessingSecret };
