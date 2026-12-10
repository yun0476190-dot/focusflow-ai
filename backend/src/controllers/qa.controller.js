'use strict';

const asyncHandler = require('../utils/asyncHandler');
const { sendSuccess } = require('../utils/apiResponse');
const { badRequest } = require('../utils/appError');
const { QUESTION_SOURCES } = require('../constants/enums');
const qa = require('../services/qa.service');
const { getAskQuota } = require('../services/askLimits.service');
const conversationService = require('../services/conversation.service');

module.exports = {
  ask: asyncHandler(async (req, res) => {
    const { courseId, question } = req.body || {};
    if (!courseId) throw badRequest('VALIDATION_ERROR', '請指定課程');
    sendSuccess(res, await qa.askQuestion({ user: req.user, courseId, question, source: QUESTION_SOURCES.API }));
  }),
  quota: asyncHandler(async (req, res) => {
    sendSuccess(res, await getAskQuota(req.user));
  }),
  history: asyncHandler(async (req, res) => {
    sendSuccess(res, await qa.listMyQuestions(req.user, req.query));
  }),

  /* conversations */
  listMessages: asyncHandler(async (req, res) => {
    sendSuccess(res, await conversationService.listMessages(req.user, req.params.conversationId));
  }),
  sendMessage: asyncHandler(async (req, res) => {
    sendSuccess(res, await conversationService.sendMessage(req.user, req.params.conversationId, req.body || {}), 201);
  }),
  retryMessage: asyncHandler(async (req, res) => {
    sendSuccess(res, await conversationService.retryMessage(req.user, req.params.conversationId, req.params.messageId));
  }),
  rateMessage: asyncHandler(async (req, res) => {
    sendSuccess(res, await conversationService.rateMessage(req.user, req.params.conversationId, req.params.messageId, req.body || {}));
  }),
  renameConversation: asyncHandler(async (req, res) => {
    sendSuccess(res, await conversationService.renameConversation(req.user, req.params.conversationId, req.body || {}));
  }),
  deleteConversation: asyncHandler(async (req, res) => {
    sendSuccess(res, await conversationService.deleteConversation(req.user, req.params.conversationId));
  }),
};
