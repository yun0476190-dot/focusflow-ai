'use strict';

const { env } = require('../config/env');
const { AppError } = require('../utils/appError');

/**
 * Per-email login failure counter (process memory, as in the manual's design: a restart
 * clears locks). Window/attempt/lock values come from LOGIN_* env settings.
 */
const attempts = new Map();

function key(email) {
  return String(email || '').trim().toLowerCase();
}

function prune(entry, now) {
  const windowMs = env.login.windowMinutes * 60_000;
  entry.failures = entry.failures.filter((ts) => now - ts < windowMs);
}

function assertLoginAllowed(email, now = Date.now()) {
  const entry = attempts.get(key(email));
  if (entry && entry.lockedUntil && entry.lockedUntil > now) {
    const retryAfterSeconds = Math.ceil((entry.lockedUntil - now) / 1000);
    throw new AppError(429, 'TOO_MANY_LOGIN_ATTEMPTS', '登入失敗次數過多，請稍後再試', { retryAfterSeconds });
  }
}

/** Records a failure and returns the error to throw (401 with remaining attempts, or 429). */
function buildLoginFailureError(email, now = Date.now()) {
  const k = key(email);
  const entry = attempts.get(k) || { failures: [], lockedUntil: 0 };
  if (entry.lockedUntil && entry.lockedUntil <= now) entry.lockedUntil = 0;
  prune(entry, now);
  entry.failures.push(now);
  if (entry.failures.length >= env.login.maxAttempts) {
    entry.lockedUntil = now + env.login.lockMinutes * 60_000;
    entry.failures = [];
    attempts.set(k, entry);
    return new AppError(429, 'TOO_MANY_LOGIN_ATTEMPTS', '登入失敗次數過多，請稍後再試', {
      retryAfterSeconds: env.login.lockMinutes * 60,
    });
  }
  attempts.set(k, entry);
  const remainingAttempts = env.login.maxAttempts - entry.failures.length;
  return new AppError(401, 'INVALID_CREDENTIALS', `Email 或密碼錯誤，還可嘗試 ${remainingAttempts} 次`, {
    remainingAttempts,
  });
}

function recordLoginSuccess(email) {
  attempts.delete(key(email));
}

function resetLoginThrottle() {
  attempts.clear();
}

module.exports = { assertLoginAllowed, buildLoginFailureError, recordLoginSuccess, resetLoginThrottle };
