'use strict';

const asyncHandler = require('../utils/asyncHandler');
const { sendSuccess } = require('../utils/apiResponse');
const scriptService = require('../services/shortScript.service');
const assetService = require('../services/shortAsset.service');
const voiceService = require('../services/shortVoice.service');

module.exports = {
  /* scripts (SHORT_SCRIPT_AUTOMATION_ENABLED) */
  topics: asyncHandler(async (req, res) => {
    sendSuccess(res, await scriptService.suggestTopics(req.user, req.params.courseId, req.query));
  }),
  listScripts: asyncHandler(async (req, res) => {
    sendSuccess(res, await scriptService.listScripts(req.user, req.params.courseId, req.query));
  }),
  createScript: asyncHandler(async (req, res) => {
    sendSuccess(res, await scriptService.createScript(req.user, req.params.courseId, req.body || {}), 201);
  }),
  getScript: asyncHandler(async (req, res) => {
    sendSuccess(res, await scriptService.getScript(req.user, req.params.scriptId));
  }),
  generate: asyncHandler(async (req, res) => {
    sendSuccess(res, await scriptService.generateVersion(req.user, req.params.scriptId, req.body || {}));
  }),
  reviewScript: asyncHandler(async (req, res) => {
    sendSuccess(res, await scriptService.reviewScript(req.user, req.params.scriptId, req.body || {}));
  }),
  dismiss: asyncHandler(async (req, res) => {
    sendSuccess(res, await scriptService.dismissScript(req.user, req.params.scriptId, req.body || {}));
  }),
  restore: asyncHandler(async (req, res) => {
    sendSuccess(res, await scriptService.restoreScript(req.user, req.params.scriptId));
  }),
  voiceover: asyncHandler(async (req, res) => {
    sendSuccess(res, await voiceService.synthesizeBeat(req.user, req.params.scriptId, req.body || {}));
  }),

  /* assets */
  listAssets: asyncHandler(async (req, res) => {
    sendSuccess(res, await assetService.listCourseAssets(req.user, req.params.courseId, req.query));
  }),
  createAsset: asyncHandler(async (req, res) => {
    sendSuccess(res, await assetService.createAsset(req.user, req.params.courseId, req.file, req.body || {}), 201);
  }),
  getAsset: asyncHandler(async (req, res) => {
    sendSuccess(res, await assetService.getAsset(req.user, req.params.assetId));
  }),
  replaceFile: asyncHandler(async (req, res) => {
    sendSuccess(res, await assetService.replaceAssetFile(req.user, req.params.assetId, req.file));
  }),
  reviewAsset: asyncHandler(async (req, res) => {
    sendSuccess(res, await assetService.reviewAsset(req.user, req.params.assetId, req.body || {}));
  }),
  publish: asyncHandler(async (req, res) => {
    sendSuccess(res, await assetService.publishAsset(req.user, req.params.assetId, req.body || {}));
  }),
  archive: asyncHandler(async (req, res) => {
    sendSuccess(res, await assetService.archiveAsset(req.user, req.params.assetId, req.body || {}));
  }),
  unarchive: asyncHandler(async (req, res) => {
    sendSuccess(res, await assetService.unarchiveAsset(req.user, req.params.assetId));
  }),
  mediaToken: asyncHandler(async (req, res) => {
    sendSuccess(res, await assetService.issueAssetMediaToken(req.user, req.params.assetId));
  }),
  stream: asyncHandler(async (req, res) => {
    await assetService.streamAsset(req, res);
  }),
  wall: asyncHandler(async (req, res) => {
    sendSuccess(res, await assetService.listShortsWall(req.user, req.query));
  }),
};
