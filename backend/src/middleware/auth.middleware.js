'use strict';

const jwt = require('jsonwebtoken');
const User = require('../models/user.model');
const { resolveJwtSecret } = require('../config/env');
const { unauthorized } = require('../utils/appError');

function extractBearer(req) {
  const header = req.headers.authorization || '';
  const [scheme, token] = header.split(' ');
  return scheme === 'Bearer' && token ? token.trim() : null;
}

/**
 * Verifies the JWT and re-loads the user on every request, so deactivation or a role change
 * takes effect immediately instead of when the token expires.
 */
async function authenticate(req, res, next) {
  try {
    const token = extractBearer(req);
    if (!token) throw unauthorized('UNAUTHORIZED', '請先登入');
    let payload;
    try {
      payload = jwt.verify(token, resolveJwtSecret());
    } catch {
      throw unauthorized('INVALID_TOKEN', '登入已失效，請重新登入');
    }
    if (payload.typ && payload.typ !== 'access') throw unauthorized('INVALID_TOKEN', '登入已失效，請重新登入');
    const user = await User.findById(payload.sub).lean();
    if (!user || user.isActive === false) throw unauthorized('UNAUTHORIZED', '帳號不存在或已停用');
    req.user = {
      id: String(user._id),
      _id: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
      isActive: user.isActive,
      dailyAskLimitOverride: user.dailyAskLimitOverride ?? null,
    };
    next();
  } catch (error) {
    next(error);
  }
}

module.exports = { authenticate, extractBearer };
