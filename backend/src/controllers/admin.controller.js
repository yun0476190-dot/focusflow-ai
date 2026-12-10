'use strict';

const asyncHandler = require('../utils/asyncHandler');
const { sendSuccess } = require('../utils/apiResponse');
const adminService = require('../services/admin.service');
const statsService = require('../services/stats.service');
const systemStatus = require('../services/systemStatus.service');
const notificationService = require('../services/notification.service');
const feedbackService = require('../services/feedback.service');
const shortAssetService = require('../services/shortAsset.service');
const exportService = require('../services/export.service');
const { sendCsv } = require('../utils/csv');

module.exports = {
  stats: asyncHandler(async (req, res) => {
    sendSuccess(res, await statsService.getAdminOverview());
  }),
  listUsers: asyncHandler(async (req, res) => {
    sendSuccess(res, await adminService.listUsers(req.query));
  }),
  createUser: asyncHandler(async (req, res) => {
    sendSuccess(res, await adminService.createUser(req.body || {}), 201);
  }),
  updateUser: asyncHandler(async (req, res) => {
    sendSuccess(res, await adminService.updateUser(req.user, req.params.userId, req.body || {}));
  }),
  listVideos: asyncHandler(async (req, res) => {
    sendSuccess(res, await adminService.listVideos(req.query));
  }),
  listEvents: asyncHandler(async (req, res) => {
    sendSuccess(res, await adminService.listEvents(req.query));
  }),
  listQuestions: asyncHandler(async (req, res) => {
    sendSuccess(res, await adminService.listQuestions(req.query));
  }),
  exportQuestions: asyncHandler(async (req, res) => {
    const { filename, csv } = await exportService.exportAllQuestions(req.query);
    sendCsv(res, filename, csv);
  }),
  systemStatus: asyncHandler(async (req, res) => {
    sendSuccess(res, await systemStatus.systemStatus());
  }),
  broadcast: asyncHandler(async (req, res) => {
    sendSuccess(res, await notificationService.broadcastSystemNotification(req.user, req.body || {}), 201);
  }),
  listFeedback: asyncHandler(async (req, res) => {
    sendSuccess(res, await feedbackService.listFeedbackForAdmin(req.query));
  }),
  updateFeedback: asyncHandler(async (req, res) => {
    sendSuccess(res, await feedbackService.updateFeedbackByAdmin(req.params.feedbackId, req.body || {}));
  }),
  syncShorts: asyncHandler(async (req, res) => {
    sendSuccess(res, await shortAssetService.syncShortsAvailability());
  }),
};
