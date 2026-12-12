'use strict';

const crypto = require('crypto');
const User = require('../models/user.model');
const { env, resolveJwtSecret } = require('../config/env');
const { AppError, badRequest } = require('../utils/appError');
const { sendMail, isMailConfigured } = require('./mailer.service');
const authService = require('./auth.service');
const logger = require('../utils/logger');

function hashCode(email, code) {
  return crypto.createHmac('sha256', resolveJwtSecret()).update(`${email}:${code}`).digest('hex');
}

function generateCode() {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
}

/**
 * Always answers the same way whether or not the email exists, so it cannot be used to
 * enumerate accounts. Throttled to one email per PASSWORD_RESET_RESEND_SECONDS.
 */
async function requestPasswordReset(email) {
  if (!isMailConfigured()) {
    throw new AppError(503, 'PASSWORD_RESET_UNAVAILABLE', '系統尚未設定寄信服務，請聯絡授課教師或管理員');
  }
  const normalizedEmail = authService.normalizeEmail(email);
  authService.assertValidEmail(normalizedEmail);
  const user = await User.findOne({ email: normalizedEmail });
  if (!user || user.isActive === false) return { sent: true };

  const now = Date.now();
  const previous = user.passwordReset;
  if (previous && now - new Date(previous.requestedAt).getTime() < env.passwordReset.resendIntervalSeconds * 1000) {
    return { sent: true };
  }
  const code = generateCode();
  user.passwordReset = {
    codeHash: hashCode(normalizedEmail, code),
    expiresAt: new Date(now + env.passwordReset.codeTtlMinutes * 60_000),
    attempts: 0,
    requestedAt: new Date(now),
  };
  await user.save();
  try {
    await sendMail({
      to: normalizedEmail,
      subject: 'FocusFlow 密碼重設驗證碼',
      text: [
        `${user.name} 您好：`,
        '',
        `您的 FocusFlow 密碼重設驗證碼是 ${code}`,
        `驗證碼 ${env.passwordReset.codeTtlMinutes} 分鐘內有效，請勿提供給他人。`,
        '',
        '如果不是您本人申請，請忽略這封信，您的密碼不會被更改。',
      ].join('\n'),
    });
  } catch (error) {
    logger.error('password_reset_mail_failed', { error: error.message });
    user.passwordReset = null;
    await user.save();
    throw new AppError(502, 'PASSWORD_RESET_EMAIL_FAILED', '驗證信寄送失敗，請稍後再試');
  }
  return { sent: true };
}

async function confirmPasswordReset({ email, code, newPassword }) {
  const normalizedEmail = authService.normalizeEmail(email);
  const invalid = () => badRequest('PASSWORD_RESET_CODE_INVALID', '驗證碼錯誤或已過期，請重新申請');
  const user = await User.findOne({ email: normalizedEmail });
  const reset = user && user.passwordReset;
  if (!user || !reset) throw invalid();
  if (new Date(reset.expiresAt).getTime() < Date.now() || reset.attempts >= env.passwordReset.maxAttempts) {
    user.passwordReset = null;
    await user.save();
    throw invalid();
  }
  const expected = Buffer.from(reset.codeHash, 'hex');
  const actual = Buffer.from(hashCode(normalizedEmail, String(code || '').trim()), 'hex');
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
    user.passwordReset.attempts = reset.attempts + 1;
    if (user.passwordReset.attempts >= env.passwordReset.maxAttempts) user.passwordReset = null;
    await user.save();
    throw invalid();
  }
  authService.assertValidPassword(newPassword);
  user.passwordHash = await authService.hashPassword(newPassword);
  user.passwordReset = null;
  // Whoever triggered the reset may be locked out of a device that someone else still holds.
  authService.revokeTokens(user);
  await user.save();
  return { reset: true };
}

module.exports = { requestPasswordReset, confirmPasswordReset };
