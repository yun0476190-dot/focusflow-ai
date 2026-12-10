'use strict';

const asyncHandler = require('../utils/asyncHandler');
const { sendSuccess } = require('../utils/apiResponse');
const lineService = require('../services/line.service');

module.exports = {
  /** LINE console "Verify" and uptime checks. */
  webhookProbe: (req, res) => sendSuccess(res, { ok: true }),

  /** Signature already verified. Acknowledge at once; events are processed afterwards. */
  webhook: (req, res) => {
    const events = Array.isArray(req.body?.events) ? req.body.events : [];
    lineService.processInBackground(events);
    sendSuccess(res, { received: events.length });
  },

  bindToken: asyncHandler(async (req, res) => {
    sendSuccess(res, await lineService.createBindToken(req.user, { courseId: req.body?.courseId }), 201);
  }),
  status: asyncHandler(async (req, res) => {
    sendSuccess(res, await lineService.getLineStatus(req.user));
  }),
  unbind: asyncHandler(async (req, res) => {
    sendSuccess(res, await lineService.unbindLine(req.user));
  }),
  setActiveCourse: asyncHandler(async (req, res) => {
    sendSuccess(res, await lineService.setActiveCourse(req.user, req.body?.courseId));
  }),
  simulate: asyncHandler(async (req, res) => {
    sendSuccess(res, await lineService.simulateEvent(req.user, req.body || {}));
  }),
};
