'use strict';

const asyncHandler = require('../utils/asyncHandler');
const { sendSuccess } = require('../utils/apiResponse');
const authService = require('../services/auth.service');
const passwordReset = require('../services/passwordReset.service');
const avatarService = require('../services/avatar.service');

module.exports = {
  register: asyncHandler(async (req, res) => {
    sendSuccess(res, await authService.register(req.body || {}), 201);
  }),

  login: asyncHandler(async (req, res) => {
    const { email, password, role } = req.body || {};
    sendSuccess(res, await authService.login({ email, password, role }));
  }),

  adminLogin: asyncHandler(async (req, res) => {
    const { email, password } = req.body || {};
    sendSuccess(res, await authService.login({ email, password, adminEntry: true }));
  }),

  // Signs out this device only: the client drops its token. /auth/logout-all ends every session.
  logout: (req, res) => sendSuccess(res, { loggedOut: true }),

  logoutAll: asyncHandler(async (req, res) => {
    sendSuccess(res, await authService.logoutEverywhere(req.user._id));
  }),

  me: asyncHandler(async (req, res) => {
    sendSuccess(res, await authService.getMe(req.user._id));
  }),

  updateMe: asyncHandler(async (req, res) => {
    const { name, email, currentPassword } = req.body || {};
    sendSuccess(res, await authService.updateProfile(req.user._id, { name, email, currentPassword }));
  }),

  changePassword: asyncHandler(async (req, res) => {
    const { currentPassword, newPassword } = req.body || {};
    const { token } = await authService.changePassword(req.user._id, { currentPassword, newPassword });
    sendSuccess(res, { changed: true, token });
  }),

  uploadAvatar: asyncHandler(async (req, res) => {
    sendSuccess(res, await avatarService.replaceCurrentUserAvatar(req.user._id, req.file));
  }),

  getAvatar: asyncHandler(async (req, res) => {
    const avatar = await avatarService.getCurrentUserAvatar(req.user._id);
    res.setHeader('Content-Type', avatar.mimeType);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.send(avatar.data);
  }),

  requestPasswordReset: asyncHandler(async (req, res) => {
    sendSuccess(res, await passwordReset.requestPasswordReset((req.body || {}).email));
  }),

  confirmPasswordReset: asyncHandler(async (req, res) => {
    const { email, code, newPassword } = req.body || {};
    sendSuccess(res, await passwordReset.confirmPasswordReset({ email, code, newPassword }));
  }),
};
