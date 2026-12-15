'use strict';

const asyncHandler = require('../utils/asyncHandler');
const { sendSuccess } = require('../utils/apiResponse');
const videoService = require('../services/video.service');
const batchService = require('../services/videoBatch.service');
const processing = require('../services/videoProcessing.service');
const transcriptService = require('../services/transcript.service');

module.exports = {
  get: asyncHandler(async (req, res) => {
    sendSuccess(res, await videoService.getVideo(req.user, req.params.videoId));
  }),
  update: asyncHandler(async (req, res) => {
    sendSuccess(res, await videoService.updateVideo(req.user, req.params.videoId, req.body || {}));
  }),
  remove: asyncHandler(async (req, res) => {
    sendSuccess(res, await videoService.deleteVideo(req.user, req.params.videoId));
  }),
  transcript: asyncHandler(async (req, res) => {
    sendSuccess(res, await videoService.getTranscript(req.user, req.params.videoId));
  }),
  updateSegment: asyncHandler(async (req, res) => {
    sendSuccess(res, await transcriptService.updateSegment(req.user, req.params.videoId, req.params.segmentId, req.body || {}));
  }),
  replaceInTranscript: asyncHandler(async (req, res) => {
    sendSuccess(res, await transcriptService.replaceInTranscript(req.user, req.params.videoId, req.body || {}));
  }),
  processingStatus: asyncHandler(async (req, res) => {
    sendSuccess(res, await videoService.getProcessingStatus(req.user, req.params.videoId));
  }),
  restoreFile: asyncHandler(async (req, res) => {
    sendSuccess(res, await videoService.restoreVideoFile(req.user, req.params.videoId, req.file, req.subtitleFile));
  }),
  retryProcessing: asyncHandler(async (req, res) => {
    sendSuccess(res, await videoService.retryProcessing(req.user, req.params.videoId));
  }),
  retryYoutube: asyncHandler(async (req, res) => {
    sendSuccess(res, await videoService.retryYoutubeUpload(req.user, req.params.videoId));
  }),
  mediaToken: asyncHandler(async (req, res) => {
    sendSuccess(res, await videoService.issueMediaToken(req.user, req.params.videoId));
  }),
  stream: asyncHandler(async (req, res) => {
    await videoService.streamVideo(req, res);
  }),

  /* batches */
  getBatch: asyncHandler(async (req, res) => {
    sendSuccess(res, await batchService.getBatch(req.user, req.params.batchId));
  }),
  retryBatch: asyncHandler(async (req, res) => {
    sendSuccess(res, await batchService.retryBatch(req.user, req.params.batchId));
  }),

  /* Pipeline -> backend webhooks (X-Processing-Secret) */
  processingStart: asyncHandler(async (req, res) => {
    const video = await processing.startVideoProcessing(req.params.videoId);
    sendSuccess(res, { id: String(video._id), status: video.processing.status });
  }),
  processingComplete: asyncHandler(async (req, res) => {
    const video = await processing.completeVideoProcessing(req.params.videoId, { durationSec: req.body?.durationSec });
    sendSuccess(res, { id: String(video._id), status: video.processing.status });
  }),
  processingFail: asyncHandler(async (req, res) => {
    const { errorCode, errorMessage } = req.body || {};
    const video = await processing.failVideoProcessing(req.params.videoId, { errorCode, errorMessage });
    sendSuccess(res, { id: String(video._id), status: video.processing.status });
  }),
};
