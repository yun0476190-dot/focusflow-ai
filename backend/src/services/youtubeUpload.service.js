'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Video = require('../models/video.model');
const { env } = require('../config/env');
const { VIDEO_SOURCE_TYPES, YOUTUBE_UPLOAD_STATUSES } = require('../constants/enums');
const { AppError, conflict } = require('../utils/appError');
const logger = require('../utils/logger');

const OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const UPLOAD_URL = 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status';
const VIDEOS_URL = 'https://www.googleapis.com/youtube/v3/videos';

let cachedToken = null;

function mode() {
  return env.youtube.uploadMode;
}

function isLiveConfigured() {
  return mode() === 'live' && Boolean(env.youtube.clientId && env.youtube.clientSecret && env.youtube.refreshToken);
}

/** True when uploads can actually happen (live with credentials, or the dev-only mock). */
function isYoutubeUploadConfigured() {
  return isLiveConfigured() || (mode() === 'mock' && !env.isProduction);
}

class YouTubeUploadError extends Error {
  constructor(message, { retrySafe, status } = {}) {
    super(message);
    this.retrySafe = Boolean(retrySafe);
    this.status = status;
  }
}

async function getAccessToken() {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) return cachedToken.value;
  const response = await fetch(OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.youtube.clientId,
      client_secret: env.youtube.clientSecret,
      refresh_token: env.youtube.refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  if (!response.ok) {
    throw new YouTubeUploadError(`OAuth token refresh failed (${response.status})`, { retrySafe: true, status: response.status });
  }
  const body = await response.json();
  cachedToken = { value: body.access_token, expiresAt: Date.now() + (body.expires_in || 3600) * 1000 };
  return cachedToken.value;
}

/**
 * Resumable upload. Errors before the PUT starts are retry-safe; once bytes may have reached
 * YouTube the error is NOT retry-safe (a retry could create a duplicate video).
 */
async function uploadFile({ filePath, title, description = '', privacyStatus = env.youtube.defaultPrivacy, tags = [] }) {
  if (mode() === 'mock') {
    if (env.isProduction) throw new YouTubeUploadError('mock mode is not allowed in production', { retrySafe: false });
    if (!fs.existsSync(filePath)) throw new YouTubeUploadError('local file missing', { retrySafe: false });
    return { youtubeVideoId: `mock_${crypto.randomBytes(5).toString('hex')}`, privacyStatus };
  }
  if (!isLiveConfigured()) throw new YouTubeUploadError('YouTube upload is not configured', { retrySafe: true });
  const stat = await fs.promises.stat(filePath).catch(() => null);
  if (!stat) throw new YouTubeUploadError('local file missing', { retrySafe: false });

  const accessToken = await getAccessToken();
  const init = await fetch(UPLOAD_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': 'video/*',
      'X-Upload-Content-Length': String(stat.size),
    },
    body: JSON.stringify({
      snippet: { title: String(title).slice(0, 100), description: String(description).slice(0, 5000), tags, categoryId: '27' },
      status: { privacyStatus, selfDeclaredMadeForKids: false, embeddable: true },
    }),
  });
  if (!init.ok) {
    throw new YouTubeUploadError(`upload session init failed (${init.status})`, { retrySafe: true, status: init.status });
  }
  const sessionUrl = init.headers.get('location');
  if (!sessionUrl) throw new YouTubeUploadError('upload session url missing', { retrySafe: true });

  let response;
  try {
    response = await fetch(sessionUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'video/*', 'Content-Length': String(stat.size) },
      body: fs.createReadStream(filePath),
      duplex: 'half',
    });
  } catch (error) {
    throw new YouTubeUploadError(`upload transfer failed: ${error.message}`, { retrySafe: false });
  }
  if (!response.ok) {
    throw new YouTubeUploadError(`upload transfer failed (${response.status})`, { retrySafe: false, status: response.status });
  }
  const body = await response.json();
  return { youtubeVideoId: body.id, privacyStatus: body.status?.privacyStatus || privacyStatus };
}

async function setPrivacy(youtubeVideoId, privacyStatus) {
  if (!youtubeVideoId) return;
  if (String(youtubeVideoId).startsWith('mock_')) return;
  if (!isLiveConfigured()) throw new Error('YouTube API not configured');
  const accessToken = await getAccessToken();
  const response = await fetch(`${VIDEOS_URL}?part=status`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: youtubeVideoId, status: { privacyStatus } }),
  });
  if (!response.ok) throw new Error(`privacy update failed (${response.status})`);
}

/** Returns Map(id -> { privacyStatus, uploadStatus, embeddable }) for up to 50 ids. */
async function fetchVideoStatuses(ids) {
  const result = new Map();
  const live = ids.filter((id) => id && !String(id).startsWith('mock_'));
  ids.filter((id) => String(id).startsWith('mock_')).forEach((id) => result.set(id, { privacyStatus: 'unlisted', uploadStatus: 'processed', embeddable: true }));
  if (!live.length) return result;
  const params = new URLSearchParams({ part: 'status', id: live.slice(0, 50).join(',') });
  const headers = {};
  if (isLiveConfigured()) headers.Authorization = `Bearer ${await getAccessToken()}`;
  else if (env.youtube.apiKey) params.set('key', env.youtube.apiKey);
  else throw new Error('YouTube API not configured');
  const response = await fetch(`${VIDEOS_URL}?${params}`, { headers });
  if (!response.ok) throw new Error(`status lookup failed (${response.status})`);
  const body = await response.json();
  for (const item of body.items || []) {
    result.set(item.id, {
      privacyStatus: item.status?.privacyStatus,
      uploadStatus: item.status?.uploadStatus,
      embeddable: item.status?.embeddable !== false,
    });
  }
  return result;
}

function shouldAutoUpload(video) {
  return (
    isYoutubeUploadConfigured() &&
    video.sourceType === VIDEO_SOURCE_TYPES.UPLOAD &&
    !video.youtubeVideoId &&
    (!video.youtubeUpload || video.youtubeUpload.status !== YOUTUBE_UPLOAD_STATUSES.UPLOADED)
  );
}

function backoffMs(attempt) {
  return Math.min(60 * 60_000, 2 ** Math.max(0, attempt - 1) * 5 * 60_000);
}

/**
 * Claims the video with a compare-and-set so two triggers never upload it twice, then
 * uploads and records the outcome on video.youtubeUpload.
 */
async function claimForUpload(videoId) {
  const now = new Date();
  const base = { _id: videoId, sourceType: VIDEO_SOURCE_TYPES.UPLOAD, youtubeVideoId: null };
  // First attempt: the sub-document is null, so it must be set as a whole (dotted $set on a
  // null parent is rejected by MongoDB).
  const first = await Video.findOneAndUpdate(
    { ...base, youtubeUpload: null },
    {
      $set: {
        youtubeUpload: { status: YOUTUBE_UPLOAD_STATUSES.UPLOADING, lastAttemptAt: now, attemptCount: 1, retrySafe: false },
      },
    },
    { new: true },
  );
  if (first) return first;
  return Video.findOneAndUpdate(
    { ...base, 'youtubeUpload.status': YOUTUBE_UPLOAD_STATUSES.FAILED, 'youtubeUpload.retrySafe': true },
    {
      $set: {
        'youtubeUpload.status': YOUTUBE_UPLOAD_STATUSES.UPLOADING,
        'youtubeUpload.lastAttemptAt': now,
        'youtubeUpload.error': null,
        'youtubeUpload.nextRetryAt': null,
      },
      $inc: { 'youtubeUpload.attemptCount': 1 },
    },
    { new: true },
  );
}

async function autoUploadVideoToYouTube(videoId) {
  const claimed = await claimForUpload(videoId);
  if (!claimed) return null;
  // The disk copy may be gone (the host wiped its disk): upload a temporary copy of the
  // database file instead.
  let tempPath = null;
  try {
    let filePath = claimed.filePath;
    if (!(filePath && fs.existsSync(filePath)) && claimed.fileId) {
      tempPath = path.join(env.upload.dir, 'tmp', `youtube-${claimed._id}${path.extname(claimed.fileName || '') || '.mp4'}`);
      filePath = await require('./videoFileStore.service').downloadVideoFile(claimed.fileId, tempPath);
    }
    const { youtubeVideoId } = await uploadFile({
      filePath,
      title: claimed.title,
      description: 'FocusFlow 課程影片（不公開）',
    });
    const update = {
      youtubeVideoId,
      videoUrl: youtubeVideoId.startsWith('mock_') ? null : `https://www.youtube.com/watch?v=${youtubeVideoId}`,
      'youtubeUpload.status': YOUTUBE_UPLOAD_STATUSES.UPLOADED,
      'youtubeUpload.uploadedAt': new Date(),
      'youtubeUpload.retrySafe': false,
    };
    if (env.youtube.localCleanupEnabled && claimed.filePath) {
      try {
        await fs.promises.unlink(claimed.filePath);
        update['youtubeUpload.localCleanupAt'] = new Date();
      } catch (error) {
        update['youtubeUpload.localCleanupError'] = error.message;
      }
    }
    return Video.findByIdAndUpdate(claimed._id, { $set: update }, { new: true });
  } catch (error) {
    const attempt = claimed.youtubeUpload.attemptCount;
    const retrySafe = Boolean(error.retrySafe) && attempt < env.youtube.maxAttempts;
    logger.warn('youtube_upload_failed', { videoId: String(claimed._id), attempt, retrySafe, error: error.message });
    return Video.findByIdAndUpdate(
      claimed._id,
      {
        $set: {
          'youtubeUpload.status': YOUTUBE_UPLOAD_STATUSES.FAILED,
          'youtubeUpload.error': String(error.message).slice(0, 300),
          'youtubeUpload.failedAt': new Date(),
          'youtubeUpload.retrySafe': retrySafe,
          'youtubeUpload.nextRetryAt': retrySafe ? new Date(Date.now() + backoffMs(attempt)) : null,
        },
      },
      { new: true },
    );
  } finally {
    if (tempPath) await fs.promises.unlink(tempPath).catch(() => {});
  }
}

function scheduleAutoUpload(videoId) {
  setImmediate(() => {
    autoUploadVideoToYouTube(videoId).catch((error) => logger.error('youtube_auto_upload_crashed', { error: error.message }));
  });
}

/** Manual retry with the exact precondition codes from the manual (fig. 7-4-9). */
async function retryVideoYouTubeUpload(video) {
  if (video.youtubeVideoId || video.youtubeUpload?.status === YOUTUBE_UPLOAD_STATUSES.UPLOADED) {
    throw conflict('YOUTUBE_UPLOAD_ALREADY_COMPLETED', '此影片已上傳 YouTube');
  }
  if (!isYoutubeUploadConfigured() || video.sourceType !== VIDEO_SOURCE_TYPES.UPLOAD || video.youtubeUpload?.status !== YOUTUBE_UPLOAD_STATUSES.FAILED) {
    throw conflict('YOUTUBE_UPLOAD_RETRY_NOT_ALLOWED', '目前無法重新上傳 YouTube');
  }
  if (!video.youtubeUpload.retrySafe) {
    if ((video.youtubeUpload.attemptCount || 0) >= env.youtube.maxAttempts) {
      throw conflict('YOUTUBE_UPLOAD_RETRY_LIMIT_REACHED', '已達重試上限，請先到 YouTube Studio 確認');
    }
    throw conflict('YOUTUBE_UPLOAD_RETRY_UNSAFE', '上次上傳可能已送出影片，請先到 YouTube Studio 確認避免重複');
  }
  const result = await autoUploadVideoToYouTube(video._id);
  if (!result) throw conflict('YOUTUBE_UPLOAD_RETRY_NOT_ALLOWED', '目前無法重新上傳 YouTube');
  return result;
}

/** Best-effort: deleted videos uploaded by the system become private so old links stop working. */
async function privatizeVideoOnDelete(video) {
  if (!video.youtubeVideoId || video.youtubeUpload?.status !== YOUTUBE_UPLOAD_STATUSES.UPLOADED) return false;
  try {
    await setPrivacy(video.youtubeVideoId, 'private');
    return true;
  } catch (error) {
    logger.error('youtube_privatize_failed', { youtubeVideoId: video.youtubeVideoId, error: error.message });
    return false;
  }
}

/** Boot recovery (YOUTUBE_UPLOAD_RECOVERY_ENABLED): isolates stale uploads, retries safe ones. */
async function recoverInterruptedUploads() {
  if (!env.youtube.recoveryEnabled || !isYoutubeUploadConfigured()) return { isolated: 0, retried: 0 };
  const staleBefore = new Date(Date.now() - env.youtube.staleUploadMinutes * 60_000);
  const isolated = await Video.updateMany(
    { 'youtubeUpload.status': YOUTUBE_UPLOAD_STATUSES.UPLOADING, 'youtubeUpload.lastAttemptAt': { $lt: staleBefore } },
    {
      $set: {
        'youtubeUpload.status': YOUTUBE_UPLOAD_STATUSES.FAILED,
        'youtubeUpload.retrySafe': false,
        'youtubeUpload.error': '上傳逾時中斷，遠端可能已成功，請到 YouTube Studio 確認',
        'youtubeUpload.failedAt': new Date(),
      },
    },
  );
  const due = await Video.find({
    'youtubeUpload.status': YOUTUBE_UPLOAD_STATUSES.FAILED,
    'youtubeUpload.retrySafe': true,
    'youtubeUpload.nextRetryAt': { $lte: new Date() },
  })
    .select('_id')
    .lean();
  due.forEach((v) => scheduleAutoUpload(v._id));
  return { isolated: isolated.modifiedCount, retried: due.length };
}

function snapshot() {
  return {
    mode: mode(),
    enabled: isYoutubeUploadConfigured(),
    credentialsConfigured: Boolean(env.youtube.clientId && env.youtube.clientSecret && env.youtube.refreshToken),
    recoveryEnabled: env.youtube.recoveryEnabled,
    localCleanupEnabled: env.youtube.localCleanupEnabled,
  };
}

module.exports = {
  isYoutubeUploadConfigured,
  uploadFile,
  setPrivacy,
  fetchVideoStatuses,
  shouldAutoUpload,
  scheduleAutoUpload,
  autoUploadVideoToYouTube,
  retryVideoYouTubeUpload,
  privatizeVideoOnDelete,
  recoverInterruptedUploads,
  snapshot,
  YouTubeUploadError,
  AppError,
};
