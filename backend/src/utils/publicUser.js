'use strict';

/**
 * Whitelists the user fields that may leave the API. passwordHash, lineUserId and the
 * password-reset state are never included (NFR-03).
 */
function toPublicUser(user) {
  if (!user) return null;
  const source = typeof user.toObject === 'function' ? user.toObject() : user;
  return {
    id: String(source._id || source.id),
    name: source.name,
    email: source.email,
    role: source.role,
    isActive: source.isActive !== false,
    lineBound: Boolean(source.lineUserId),
    lineBindAt: source.lineBindAt || null,
    avatar: source.avatar
      ? { mimeType: source.avatar.mimeType, updatedAt: source.avatar.updatedAt }
      : null,
    dailyAskLimitOverride: source.role === 'student' ? source.dailyAskLimitOverride ?? null : undefined,
    createdAt: source.createdAt,
  };
}

module.exports = { toPublicUser };
