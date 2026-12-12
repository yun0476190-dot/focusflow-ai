'use strict';

const jwt = require('jsonwebtoken');
const User = require('../models/user.model');
const { env, resolveJwtSecret } = require('../config/env');
const { unauthorized } = require('../utils/appError');

/**
 * Short-lived, resource-bound playback tokens. A <video> element cannot send an
 * Authorization header, so the token travels in the query string; it only grants streaming
 * of one resource and expires after MEDIA_TOKEN_TTL_SECONDS.
 */
function issueMediaToken(user, { kind, resourceId, urlPath, mimeType }) {
  const ttl = env.mediaTokenTtlSeconds;
  const ver = user.tokenVersion || 0;
  const token = jwt.sign({ sub: String(user._id), rid: resourceId, kind, typ: 'media', ver }, resolveJwtSecret(), { expiresIn: ttl });
  return {
    token,
    url: `${urlPath}?token=${encodeURIComponent(token)}`,
    expiresAt: new Date(Date.now() + ttl * 1000).toISOString(),
    mimeType,
  };
}

/** Verifies the token for this resource and returns the (still active) viewer. */
async function verifyMediaToken(token, { kind, resourceId }) {
  let payload;
  try {
    payload = jwt.verify(String(token || ''), resolveJwtSecret());
  } catch {
    throw unauthorized('INVALID_MEDIA_TOKEN', '播放連結已失效，請重新整理頁面');
  }
  if (payload.typ !== 'media' || payload.kind !== kind || payload.rid !== resourceId) {
    throw unauthorized('INVALID_MEDIA_TOKEN', '播放連結已失效，請重新整理頁面');
  }
  const user = await User.findById(payload.sub).lean();
  if (!user || user.isActive === false || (Number(payload.ver) || 0) !== (user.tokenVersion || 0)) {
    throw unauthorized('INVALID_MEDIA_TOKEN', '播放連結已失效，請重新整理頁面');
  }
  return {
    id: String(user._id),
    _id: user._id,
    name: user.name,
    email: user.email,
    role: user.role,
    isActive: user.isActive,
    dailyAskLimitOverride: user.dailyAskLimitOverride ?? null,
    tokenVersion: user.tokenVersion || 0,
  };
}

module.exports = { issueMediaToken, verifyMediaToken };
