'use strict';

const asyncHandler = require('../utils/asyncHandler');
const { sendSuccess } = require('../utils/apiResponse');
const { env } = require('../config/env');
const notificationService = require('../services/notification.service');
const statsService = require('../services/stats.service');
const feedbackService = require('../services/feedback.service');
const systemStatus = require('../services/systemStatus.service');
const youtubeUpload = require('../services/youtubeUpload.service');
const shortVoice = require('../services/shortVoice.service');

module.exports = {
  /* notifications */
  listNotifications: asyncHandler(async (req, res) => {
    sendSuccess(res, await notificationService.listNotifications(req.user, req.query));
  }),
  markRead: asyncHandler(async (req, res) => {
    sendSuccess(res, await notificationService.markNotificationRead(req.user, req.params.notificationId));
  }),
  markAllRead: asyncHandler(async (req, res) => {
    sendSuccess(res, await notificationService.markAllNotificationsRead(req.user));
  }),

  /* stats */
  studentStats: asyncHandler(async (req, res) => {
    sendSuccess(res, await statsService.getStudentStats(req.user));
  }),
  teacherStats: asyncHandler(async (req, res) => {
    sendSuccess(res, await statsService.getTeacherStats(req.user, { courseId: req.query.courseId }));
  }),

  /* feedback */
  createFeedback: asyncHandler(async (req, res) => {
    sendSuccess(res, await feedbackService.createFeedback(req.user, req.body || {}, req.files || []), 201);
  }),
  myFeedback: asyncHandler(async (req, res) => {
    sendSuccess(res, await feedbackService.listMyFeedback(req.user));
  }),
  feedbackAttachment: asyncHandler(async (req, res) => {
    const attachment = await feedbackService.getAttachment(req.user, req.params.attachmentId);
    res.setHeader('Content-Type', attachment.mimeType);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('Content-Disposition', 'inline');
    res.send(Buffer.from(attachment.data.buffer || attachment.data));
  }),

  /* system */
  health: (req, res) => {
    const body = systemStatus.health();
    res.status(body.status === 'ok' ? 200 : 503).json({ success: body.status === 'ok', data: body });
  },

  /** Non-secret settings the SPA needs before/after login. */
  publicConfig: (req, res) =>
    sendSuccess(res, {
      lineBotBasicId: env.line.basicId || null,
      lineAddFriendUrl: env.line.addFriendUrl || null,
      shortScriptsEnabled: env.shortScript.automationEnabled,
      youtubeUploadEnabled: youtubeUpload.isYoutubeUploadConfigured(),
      shortVoice: shortVoice.publicStatus(),
      maxQuestionLength: env.qa.maxQuestionLength,
      dailyAskLimit: env.qa.dailyLimit,
      maxVideoSizeMb: env.upload.maxVideoSizeMb,
      maxBatchFiles: env.upload.maxBatchFiles,
      answerProvider: env.answer.provider,
    }),
};
