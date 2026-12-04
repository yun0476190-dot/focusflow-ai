'use strict';

/** Wraps an async Express handler so rejections reach the error middleware. */
module.exports = function asyncHandler(handler) {
  return function wrapped(req, res, next) {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
};
