'use strict';

const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const User = require('../models/user.model');
const { env, resolveJwtSecret } = require('../config/env');
const { ROLES, USAGE_EVENTS } = require('../constants/enums');
const { badRequest, conflict, forbidden, notFound, AppError } = require('../utils/appError');
const { toPublicUser } = require('../utils/publicUser');
const loginThrottle = require('./loginThrottle.service');
const { recordUsage } = require('./usageLog.service');

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 8;
const BCRYPT_ROUNDS = 10;

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function assertValidEmail(email) {
  if (!EMAIL_PATTERN.test(email)) throw badRequest('VALIDATION_ERROR', 'Email 格式不正確', { field: 'email' });
}

function assertValidPassword(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    throw badRequest('VALIDATION_ERROR', `密碼至少需要 ${MIN_PASSWORD_LENGTH} 個字元`, { field: 'password' });
  }
}

function hashPassword(password) {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

/**
 * Access tokens carry the user's tokenVersion as `ver`; auth.middleware rejects a token whose
 * version is behind the user's. Tokens issued before versions existed have no `ver` and
 * count as version 0.
 */
function signAccessToken(user) {
  return jwt.sign({ sub: String(user._id), typ: 'access', ver: user.tokenVersion || 0 }, resolveJwtSecret(), { expiresIn: env.jwtExpiresIn });
}

function tokenVersionMatches(payload, user) {
  return (Number(payload?.ver) || 0) === (user?.tokenVersion || 0);
}

/** Invalidates every token issued so far (on a user document that the caller saves). */
function revokeTokens(user) {
  user.tokenVersion = (user.tokenVersion || 0) + 1;
}

/** "Sign out everywhere": every device, this one included, has to sign in again. */
async function logoutEverywhere(userId) {
  const updated = await User.findByIdAndUpdate(userId, { $inc: { tokenVersion: 1 } }, { new: true });
  if (!updated) throw notFound('NOT_FOUND', '找不到使用者');
  return { loggedOut: true };
}

/** FR-01: public self-registration is students only. */
async function register({ name, email, password, role }) {
  if (role && role !== ROLES.STUDENT) {
    throw badRequest('VALIDATION_ERROR', '僅開放學生自行註冊', { field: 'role' });
  }
  const trimmedName = String(name || '').trim();
  if (!trimmedName) throw badRequest('VALIDATION_ERROR', '請填寫姓名', { field: 'name' });
  const normalizedEmail = normalizeEmail(email);
  assertValidEmail(normalizedEmail);
  assertValidPassword(password);
  if (await User.exists({ email: normalizedEmail })) {
    throw conflict('DUPLICATE_RESOURCE', '此 Email 已被註冊');
  }
  let user;
  try {
    user = await User.create({
      name: trimmedName,
      email: normalizedEmail,
      passwordHash: await hashPassword(password),
      role: ROLES.STUDENT,
    });
  } catch (error) {
    // Unique index catches concurrent duplicate registrations.
    if (error && error.code === 11000) throw conflict('DUPLICATE_RESOURCE', '此 Email 已被註冊');
    throw error;
  }
  await recordUsage({ userId: user._id, event: USAGE_EVENTS.LOGIN, metadata: { via: 'register' } });
  return { token: signAccessToken(user), user: toPublicUser(user) };
}

/**
 * FR-02 order matters: lock check -> credentials -> active -> role. The role comparison runs
 * after the password check so an attacker cannot learn an email's role.
 */
async function login({ email, password, role, adminEntry = false }) {
  if (role && !Object.values(ROLES).includes(role)) {
    throw badRequest('VALIDATION_ERROR', '角色參數不正確', { field: 'role' });
  }
  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail || typeof password !== 'string' || !password) {
    throw badRequest('VALIDATION_ERROR', '請輸入 Email 與密碼');
  }
  loginThrottle.assertLoginAllowed(normalizedEmail);

  const user = await User.findOne({ email: normalizedEmail });
  const passwordOk = user ? await bcrypt.compare(password, user.passwordHash) : false;
  if (!user || !passwordOk) throw loginThrottle.buildLoginFailureError(normalizedEmail);
  loginThrottle.recordLoginSuccess(normalizedEmail);

  if (user.isActive === false) throw forbidden('USER_INACTIVE', '此帳號已停用，請聯絡管理員');
  const expectedRole = adminEntry ? ROLES.ADMIN : role;
  if (expectedRole && user.role !== expectedRole) {
    throw forbidden('ROLE_MISMATCH', adminEntry ? '此入口僅供管理員使用' : '帳號身分與所選角色不符');
  }

  await recordUsage({ userId: user._id, event: USAGE_EVENTS.LOGIN, metadata: { role: user.role } });
  return { token: signAccessToken(user), user: toPublicUser(user) };
}

async function getMe(userId) {
  const user = await User.findById(userId);
  if (!user) throw notFound('NOT_FOUND', '找不到使用者');
  return toPublicUser(user);
}

async function verifyCurrentPassword(user, currentPassword) {
  if (typeof currentPassword !== 'string' || !currentPassword) {
    throw badRequest('CURRENT_PASSWORD_INCORRECT', '請輸入目前密碼');
  }
  const ok = await bcrypt.compare(currentPassword, user.passwordHash);
  if (!ok) throw badRequest('CURRENT_PASSWORD_INCORRECT', '目前密碼錯誤');
}

/** Name changes need no password; changing email does (it controls account recovery). */
async function updateProfile(userId, { name, email, currentPassword }) {
  const user = await User.findById(userId);
  if (!user) throw notFound('NOT_FOUND', '找不到使用者');
  if (name !== undefined) {
    const trimmed = String(name).trim();
    if (!trimmed) throw badRequest('VALIDATION_ERROR', '姓名不可為空', { field: 'name' });
    user.name = trimmed;
  }
  if (email !== undefined) {
    const normalizedEmail = normalizeEmail(email);
    assertValidEmail(normalizedEmail);
    if (normalizedEmail !== user.email) {
      await verifyCurrentPassword(user, currentPassword);
      if (await User.exists({ email: normalizedEmail, _id: { $ne: user._id } })) {
        throw conflict('DUPLICATE_RESOURCE', '此 Email 已被使用');
      }
      user.email = normalizedEmail;
    }
  }
  await user.save();
  return toPublicUser(user);
}

/**
 * A new password signs out every other device (someone who knew the old password may be
 * signed in there). This device gets a fresh token back and stays signed in.
 */
async function changePassword(userId, { currentPassword, newPassword }) {
  const user = await User.findById(userId);
  if (!user) throw notFound('NOT_FOUND', '找不到使用者');
  await verifyCurrentPassword(user, currentPassword);
  assertValidPassword(newPassword);
  if (await bcrypt.compare(newPassword, user.passwordHash)) {
    throw badRequest('VALIDATION_ERROR', '新密碼不可與目前密碼相同', { field: 'newPassword' });
  }
  user.passwordHash = await hashPassword(newPassword);
  revokeTokens(user);
  await user.save();
  return { token: signAccessToken(user) };
}

/** Admin-only account creation (teacher/admin accounts are not self-registered). */
async function createUserByAdmin({ name, email, password, role }) {
  if (!Object.values(ROLES).includes(role)) throw badRequest('VALIDATION_ERROR', '角色參數不正確', { field: 'role' });
  const trimmedName = String(name || '').trim();
  if (!trimmedName) throw badRequest('VALIDATION_ERROR', '請填寫姓名', { field: 'name' });
  const normalizedEmail = normalizeEmail(email);
  assertValidEmail(normalizedEmail);
  assertValidPassword(password);
  if (await User.exists({ email: normalizedEmail })) throw conflict('DUPLICATE_RESOURCE', '此 Email 已被註冊');
  const user = await User.create({
    name: trimmedName,
    email: normalizedEmail,
    passwordHash: await hashPassword(password),
    role,
  });
  return toPublicUser(user);
}

module.exports = {
  register,
  login,
  getMe,
  updateProfile,
  changePassword,
  logoutEverywhere,
  createUserByAdmin,
  hashPassword,
  normalizeEmail,
  assertValidEmail,
  assertValidPassword,
  signAccessToken,
  tokenVersionMatches,
  revokeTokens,
  EMAIL_PATTERN,
  AppError,
};
