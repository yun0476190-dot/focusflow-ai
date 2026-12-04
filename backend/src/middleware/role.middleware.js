'use strict';

const { forbidden, unauthorized } = require('../utils/appError');

/** Must run after authenticate(). Role checks live at the route layer only. */
function authorizeRoles(...roles) {
  const allowed = new Set(roles.flat());
  return function roleGuard(req, res, next) {
    if (!req.user) return next(unauthorized());
    if (!allowed.has(req.user.role)) return next(forbidden('FORBIDDEN', '您的角色無法使用此功能'));
    return next();
  };
}

module.exports = { authorizeRoles };
