'use strict';
const asyncHandler = require('../utils/asyncHandler');
const { sendSuccess } = require('../utils/apiResponse');
const focus = require('../services/focus.service');

const handle = (name) => asyncHandler(async (req, res) => sendSuccess(res, await focus[name](req.user, req.body)));
module.exports = { overview: handle('overview'), start: handle('start'), finish: handle('finish'), setNag: handle('setNag'), getFocusMode: handle('getFocusMode'), setFocusMode: handle('setFocusMode') };
