'use strict';

const fs = require('fs');
const path = require('path');
const Video = require('../models/video.model');
const Course = require('../models/course.model');
const VideoSegment = require('../models/videoSegment.model');
const VideoSegmentParent = require('../models/videoSegmentParent.model');
const VideoSegmentVideo = require('../models/videoSegmentVideo.model');
const Clip = require('../models/clip.model');
const Notification = require('../models/notification.model');
const VideoNote = require('../models/videoNote.model');
const Quiz = require('../models/quiz.model');
const { DiscussionThread } = require('../models/discussion.models');
const { VIDEO_SOURCE_TYPES, VIDEO_PROCESSING_STATUSES, ROLES } = require('../constants/enums');
const { AppError, badRequest, conflict, notFound, forbidden } = require('../utils/appError');
const { sendFileWithRange, mimeTypeOf } = require('../utils/rangeStream');
const mediaToken = require('./mediaToken.service');
const { assertObjectId, sameId } = require('../utils/objectId');
const logger = require('../utils/logger');
const { inspectVideoContainer, hashFile } = require('./mediaIntegrity.service');
const { loadCourse, canAccessCourse, canManageCourse, assertCanManageCourse, isStudent } = require('./courseAccess.service');
const { clearCourseFaqs, clearFaqsForVideoCourses, findCourseIdsContainingVideo } = require('./faqCache.service');
const videoProcessing = require('./videoProcessing.service');
const youtubeUpload = require('./youtubeUpload.service');
const videoFiles = require('./videoFileStore.service');
const { decodeOriginalName } = require('../middleware/upload.middleware');

const S = VIDEO_PROCESSING_STATUSES;
const MAX_TITLE_LENGTH = 200;

/* ----------------------------------------------------------------- presentation */

function hasDiskFile(video) {
  return Boolean(video.filePath && fs.existsSync(video.filePath));
}

/** Whether an uploaded video can be played: kept in the database or, for older videos, on disk. */
function hasFile(video) {
  return Boolean(video.fileId) || hasDiskFile(video);
}

/** hasFile, but a database file is looked up: for decisions that must not trust a stale id. */
async function fileIsStored(video) {
  if (video.fileId && (await videoFiles.isStored(video.fileId))) return true;
  return hasDiskFile(video);
}

function playbackOf(video) {
  if (video.youtubeVideoId && !String(video.youtubeVideoId).startsWith('mock_')) {
    return { type: 'youtube', youtubeVideoId: video.youtubeVideoId };
  }
  if (hasFile(video)) return { type: 'local' };
  if (video.sourceType === VIDEO_SOURCE_TYPES.EXTERNAL_URL && video.sourceUrl) return { type: 'external', url: video.sourceUrl };
  return { type: 'none' };
}

function presentVideo(video, { courseId, forStudent = false } = {}) {
  const base = {
    id: String(video._id),
    courseId: String(courseId || video.courseId),
    primaryCourseId: String(video.courseId),
    mounted: Boolean(courseId) && !sameId(courseId, video.courseId),
    title: video.title,
    sourceType: video.sourceType,
    durationSec: video.durationSec ?? null,
    week: video.week ?? null,
    lesson: video.lesson ?? null,
    youtubeVideoId: video.youtubeVideoId && !String(video.youtubeVideoId).startsWith('mock_') ? video.youtubeVideoId : null,
    playback: playbackOf(video),
    processing: { status: video.processing?.status || S.QUEUED },
    createdAt: video.createdAt,
    updatedAt: video.updatedAt,
  };
  if (forStudent) return base;
  return {
    ...base,
    sourceUrl: video.sourceUrl || null,
    fileName: video.fileName || null,
    fileSize: video.fileSize ?? null,
    hasFile: hasFile(video),
    // An uploaded lesson whose file is gone: the teacher can put it back (PUT /videos/:id/file).
    fileMissing: video.sourceType === VIDEO_SOURCE_TYPES.UPLOAD && !hasFile(video),
    hasSubtitle: Boolean(video.subtitleFileId || video.subtitlePath),
    processing: {
      status: video.processing?.status || S.QUEUED,
      errorCode: video.processing?.errorCode || null,
      errorMessage: video.processing?.errorMessage || null,
      queuedAt: video.processing?.queuedAt || null,
      startedAt: video.processing?.startedAt || null,
      completedAt: video.processing?.completedAt || null,
      failedAt: video.processing?.failedAt || null,
      attemptCount: video.processing?.attemptCount || 0,
    },
    youtubeUpload: video.youtubeUpload
      ? {
          status: video.youtubeUpload.status,
          error: video.youtubeUpload.error || null,
          uploadedAt: video.youtubeUpload.uploadedAt || null,
          attemptCount: video.youtubeUpload.attemptCount || 0,
          retrySafe: Boolean(video.youtubeUpload.retrySafe),
          nextRetryAt: video.youtubeUpload.nextRetryAt || null,
        }
      : null,
  };
}

/* ----------------------------------------------------------------- input parsing */

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

/** Accepts watch / youtu.be / embed / shorts / live URLs (and a bare 11-char id). */
function parseYoutubeVideoId(input) {
  const raw = String(input || '').trim();
  if (YOUTUBE_ID.test(raw)) return raw;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(url.protocol)) return null;
  const host = url.hostname.replace(/^www\.|^m\.|^music\./, '');
  let candidate = null;
  if (host === 'youtu.be') candidate = url.pathname.split('/')[1];
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (url.pathname === '/watch') candidate = url.searchParams.get('v');
    else {
      const match = url.pathname.match(/^\/(?:embed|shorts|live|v)\/([^/?#]+)/);
      candidate = match ? match[1] : null;
    }
  }
  return candidate && YOUTUBE_ID.test(candidate) ? candidate : null;
}

function isHttpUrl(input) {
  try {
    const url = new URL(String(input || '').trim());
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function optionalNonNegativeInt(value, field) {
  if (value === undefined || value === null || value === '') return null;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0 || number > 1000) {
    throw badRequest('VALIDATION_ERROR', `${field} 必須是 0 以上的整數`);
  }
  return number;
}

function normalizeTitle(title, fallback) {
  const value = String(title ?? '').trim() || String(fallback || '').trim();
  if (!value) throw badRequest('VALIDATION_ERROR', '請輸入影片標題');
  if (value.length > MAX_TITLE_LENGTH) throw badRequest('VALIDATION_ERROR', `影片標題不可超過 ${MAX_TITLE_LENGTH} 字`);
  return value;
}

function titleFromFileName(originalName) {
  return path.basename(originalName || '', path.extname(originalName || '')).trim() || '未命名影片';
}

async function removeFileQuietly(filePath) {
  if (!filePath) return;
  try {
    await fs.promises.unlink(filePath);
  } catch (error) {
    if (error.code !== 'ENOENT') logger.warn('file_cleanup_failed', { filePath, error: error.message });
  }
}

/* ----------------------------------------------------------------- loading / access */

async function loadVideo(videoId) {
  const id = assertObjectId(videoId, 'videoId');
  const video = await Video.findById(id);
  if (!video || video.deletedAt) throw notFound('VIDEO_NOT_FOUND', '找不到影片');
  return video;
}

/** Courses (primary or mounting) that contain the video. */
async function coursesContainingVideo(video) {
  return Course.find({ deletedAt: null, $or: [{ _id: video.courseId }, { videoIds: video._id }] });
}

/** Read access: any containing course the user may read. Students only see completed videos. */
async function assertCanViewVideo(user, video) {
  if (isStudent(user) && video.processing?.status !== S.COMPLETED) throw notFound('VIDEO_NOT_FOUND', '找不到影片');
  const courses = await coursesContainingVideo(video);
  for (const course of courses) {
    if (await canAccessCourse(user, course)) return course;
  }
  throw forbidden('VIDEO_ACCESS_DENIED', '沒有此影片的觀看權限');
}

/** Management belongs to the primary course: its teacher, or an admin. */
async function assertCanManageVideo(user, video) {
  if (user.role === ROLES.ADMIN) return;
  const primary = await Course.findById(video.courseId).select('teacherId').lean();
  if (!primary || !canManageCourse(user, primary)) throw forbidden('VIDEO_MANAGE_DENIED', '只有影片所屬課程的教師或管理員可以管理此影片');
}

/* ----------------------------------------------------------------- creation */

async function findDuplicate(courseId, criteria) {
  return Video.findOne({ courseId, deletedAt: null, ...criteria }).select('_id title').lean();
}

/**
 * Validates and registers a stored upload. Returns { video } or throws; the stored file is
 * removed on every rejection so a bad upload never leaves junk on disk.
 */
async function assertSubtitleFile(subtitleFile) {
  const head = (await fs.promises.readFile(subtitleFile.path, 'utf8')).slice(0, 4000);
  if (!head.includes('-->')) throw badRequest('INVALID_SUBTITLE_FILE', '字幕檔內容不是有效的 SRT / VTT');
}

async function assertVideoFile(file, originalName) {
  const extension = path.extname(originalName || file.filename || '').toLowerCase();
  const inspection = await inspectVideoContainer(file.path, extension);
  if (!inspection.ok) throw badRequest('INVALID_VIDEO_FILE', inspection.reason);
}

/** Copies an accepted upload, and its subtitle, into the database (they survive a wiped disk). */
async function storeUpload(file, originalName, subtitleFile) {
  const video = await videoFiles.storeVideoFile(file.path, originalName);
  try {
    const subtitle = subtitleFile ? await videoFiles.storeVideoFile(subtitleFile.path, decodeOriginalName(subtitleFile.originalname)) : null;
    return { fileId: video.fileId, subtitleFileId: subtitle ? subtitle.fileId : null };
  } catch (error) {
    await videoFiles.removeVideoFile(video.fileId);
    throw error;
  }
}

async function removeStoredUpload(stored) {
  if (stored) await Promise.all([videoFiles.removeVideoFile(stored.fileId), videoFiles.removeVideoFile(stored.subtitleFileId)]);
}

/**
 * Puts a stored upload on an existing video whose file was lost (the host wiped its disk, or
 * it never had one). Its transcript, outline, quizzes, notes and discussions stay. A video
 * that had failed is processed again, now that its source is back.
 */
async function attachStoredUpload(video, { file, originalName, fileHash, subtitleFile, stored }) {
  const old = { fileId: video.fileId, filePath: video.filePath, subtitleFileId: video.subtitleFileId, subtitlePath: video.subtitlePath };
  video.fileId = stored.fileId;
  video.filePath = file.path;
  video.fileName = originalName;
  video.fileHash = fileHash;
  video.fileSize = file.size;
  if (subtitleFile) {
    video.subtitleFileId = stored.subtitleFileId;
    video.subtitlePath = subtitleFile.path;
  }
  await video.save();
  const leftovers = [videoFiles.removeVideoFile(old.fileId), old.filePath !== file.path ? removeFileQuietly(old.filePath) : null];
  if (subtitleFile) leftovers.push(videoFiles.removeVideoFile(old.subtitleFileId), removeFileQuietly(old.subtitlePath));
  await Promise.all(leftovers);
  if (video.processing?.status === S.FAILED) return requeueForProcessing(video);
  return video;
}

async function registerUploadedFile({ course, user, file, subtitleFile = null, title, week, lesson, schedule = true }) {
  const originalName = decodeOriginalName(file.originalname);
  let stored = null;
  try {
    await assertVideoFile(file, originalName);
    if (subtitleFile) await assertSubtitleFile(subtitleFile);
    const fileHash = await hashFile(file.path);
    const duplicate = await findDuplicate(course._id, { fileHash });
    if (duplicate) {
      // The same file again for a lesson that lost its file: put it back instead of refusing.
      const existing = await Video.findById(duplicate._id);
      if (await fileIsStored(existing)) {
        throw conflict('DUPLICATE_VIDEO', `此課程已有相同影片「${duplicate.title}」`, { existingVideoId: String(duplicate._id) });
      }
      stored = await storeUpload(file, originalName, subtitleFile);
      const restored = await attachStoredUpload(existing, { file, originalName, fileHash, subtitleFile, stored });
      restored.$locals.restored = true;
      return restored;
    }
    stored = await storeUpload(file, originalName, subtitleFile);
    const video = await Video.create({
      courseId: course._id,
      title: normalizeTitle(title, titleFromFileName(originalName)),
      sourceType: VIDEO_SOURCE_TYPES.UPLOAD,
      fileName: originalName,
      fileId: stored.fileId,
      filePath: file.path,
      subtitleFileId: stored.subtitleFileId,
      subtitlePath: subtitleFile ? subtitleFile.path : null,
      fileHash,
      fileSize: file.size,
      week,
      lesson,
      uploadedBy: user._id,
      processing: videoProcessing.createQueuedProcessingState(),
    });
    if (schedule) videoProcessing.scheduleVideoProcessing(video);
    return video;
  } catch (error) {
    await removeStoredUpload(stored);
    await removeFileQuietly(file.path);
    if (subtitleFile) await removeFileQuietly(subtitleFile.path);
    throw error;
  }
}

/**
 * 補上影片檔: a new file for an uploaded video whose file is gone, keeping everything built on
 * it. Usually the same file as before; a re-exported copy is accepted too (sameContent false),
 * and its transcript stays the one made from the original.
 */
async function restoreVideoFile(user, videoId, file, subtitleFile = null) {
  const discardUpload = async () => {
    if (file) await removeFileQuietly(file.path);
    if (subtitleFile) await removeFileQuietly(subtitleFile.path);
  };
  if (!file) {
    await discardUpload();
    throw badRequest('VIDEO_FILE_REQUIRED', '請選擇要上傳的影片檔');
  }
  let stored = null;
  try {
    const video = await loadVideo(videoId);
    await assertCanManageVideo(user, video);
    if (video.sourceType !== VIDEO_SOURCE_TYPES.UPLOAD) throw badRequest('VIDEO_NOT_UPLOADED', '只有上傳的影片可以補上影片檔');
    if (video.processing?.status === S.PROCESSING) throw conflict('VIDEO_PROCESSING_IN_PROGRESS', '影片正在處理中，請等處理結束後再試');
    if (await fileIsStored(video)) throw conflict('VIDEO_FILE_PRESENT', '這支影片的檔案還在，不需要重新上傳');
    const originalName = decodeOriginalName(file.originalname);
    await assertVideoFile(file, originalName);
    if (subtitleFile) await assertSubtitleFile(subtitleFile);
    const fileHash = await hashFile(file.path);
    const duplicate = await Video.findOne({ courseId: video.courseId, deletedAt: null, fileHash, _id: { $ne: video._id } }).select('_id title').lean();
    if (duplicate) {
      throw conflict('DUPLICATE_VIDEO', `此課程已有相同影片「${duplicate.title}」`, { existingVideoId: String(duplicate._id) });
    }
    // null: there was never a file to compare with (e.g. a seeded lesson).
    const sameContent = video.fileHash ? video.fileHash === fileHash : null;
    stored = await storeUpload(file, originalName, subtitleFile);
    const updated = await attachStoredUpload(video, { file, originalName, fileHash, subtitleFile, stored });
    return { ...presentVideo(updated), restored: true, sameContent };
  } catch (error) {
    await removeStoredUpload(stored);
    await discardUpload();
    throw error;
  }
}

async function createUploadedVideo(user, courseId, file, body = {}, subtitleFile = null) {
  if (!file) {
    if (subtitleFile) await removeFileQuietly(subtitleFile.path);
    throw badRequest('VIDEO_FILE_REQUIRED', '請選擇要上傳的影片檔');
  }
  let course;
  try {
    course = await loadCourse(courseId);
    assertCanManageCourse(user, course);
  } catch (error) {
    await removeFileQuietly(file.path);
    if (subtitleFile) await removeFileQuietly(subtitleFile.path);
    throw error;
  }
  const video = await registerUploadedFile({
    course,
    user,
    file,
    subtitleFile,
    title: body.title,
    week: optionalNonNegativeInt(body.week, 'week'),
    lesson: optionalNonNegativeInt(body.lesson, 'lesson'),
  });
  return { ...presentVideo(video), restored: Boolean(video.$locals.restored) };
}

/**
 * A YouTube link (or any direct http(s) media URL) becomes a video the pipeline downloads.
 * With a .srt/.vtt subtitle the pipeline imports it instead and never downloads the media;
 * without one it transcribes with Whisper, or with Gemini on hosts without it (STT_ENGINE).
 */
async function createLinkedVideo(user, courseId, body = {}, subtitleFile = null) {
  const stored = {};
  try {
    const video = await registerLinkedVideo(user, courseId, body, subtitleFile, stored);
    videoProcessing.scheduleVideoProcessing(video);
    return presentVideo(video);
  } catch (error) {
    await videoFiles.removeVideoFile(stored.subtitleFileId);
    if (subtitleFile) await removeFileQuietly(subtitleFile.path);
    throw error;
  }
}

/** `stored` receives the subtitle's database id, for the caller to remove on failure. */
async function registerLinkedVideo(user, courseId, body, subtitleFile, stored) {
  const course = await loadCourse(courseId);
  assertCanManageCourse(user, course);
  const url = String(body.url || body.sourceUrl || '').trim();
  if (!url) throw badRequest('VALIDATION_ERROR', '請輸入影片網址');
  const week = optionalNonNegativeInt(body.week, 'week');
  const lesson = optionalNonNegativeInt(body.lesson, 'lesson');
  const youtubeVideoId = parseYoutubeVideoId(url);
  if (!youtubeVideoId && !isHttpUrl(url)) throw badRequest('INVALID_VIDEO_URL', '請輸入有效的 YouTube 或影片網址');
  if (subtitleFile) await assertSubtitleFile(subtitleFile);
  const canonical = youtubeVideoId ? `https://www.youtube.com/watch?v=${youtubeVideoId}` : url;
  const duplicate = await findDuplicate(course._id, youtubeVideoId ? { youtubeVideoId } : { sourceUrl: url });
  if (duplicate) {
    throw conflict('DUPLICATE_VIDEO', `此課程已有相同影片「${duplicate.title}」`, { existingVideoId: String(duplicate._id) });
  }
  if (subtitleFile) {
    stored.subtitleFileId = (await videoFiles.storeVideoFile(subtitleFile.path, decodeOriginalName(subtitleFile.originalname))).fileId;
  }
  return Video.create({
    courseId: course._id,
    title: normalizeTitle(body.title, youtubeVideoId ? `YouTube 影片 ${youtubeVideoId}` : '外部影片'),
    sourceType: youtubeVideoId ? VIDEO_SOURCE_TYPES.YOUTUBE : VIDEO_SOURCE_TYPES.EXTERNAL_URL,
    sourceUrl: canonical,
    videoUrl: canonical,
    youtubeVideoId: youtubeVideoId || undefined,
    subtitleFileId: stored.subtitleFileId || null,
    subtitlePath: subtitleFile ? subtitleFile.path : null,
    week,
    lesson,
    uploadedBy: user._id,
    processing: videoProcessing.createQueuedProcessingState(),
  });
}

/* ----------------------------------------------------------------- read / update */

async function getVideo(user, videoId) {
  const video = await loadVideo(videoId);
  const course = await assertCanViewVideo(user, video);
  return presentVideo(video, { courseId: course._id, forStudent: isStudent(user) });
}

/** Transcript segments in time order: the "逐字稿" panel and click-to-seek. */
async function getTranscript(user, videoId) {
  const video = await loadVideo(videoId);
  await assertCanViewVideo(user, video);
  const segments = await VideoSegment.find({ videoId: String(video._id) })
    .sort({ startSec: 1 })
    .select({ segmentId: 1, chunkId: 1, startSec: 1, endSec: 1, text: 1, corrections: { $slice: -1 } })
    .limit(5000)
    .lean();
  return {
    videoId: String(video._id),
    title: video.title,
    segments: segments.map((s) => ({
      segmentId: s.segmentId || s.chunkId,
      startSec: s.startSec ?? 0,
      endSec: s.endSec ?? s.startSec ?? 0,
      text: s.text || '',
      // Corrected by the teacher after transcription (逐字稿編輯).
      edited: Boolean(s.corrections?.length),
    })),
  };
}

async function getProcessingStatus(user, videoId) {
  const video = await loadVideo(videoId);
  await assertCanManageVideo(user, video);
  const segmentCount = await VideoSegment.countDocuments({ videoId: String(video._id) });
  return { ...presentVideo(video), segmentCount, pipeline: { queue: require('./videoProcessingQueue.service').snapshot() } };
}

async function retryProcessing(user, videoId) {
  const video = await loadVideo(videoId);
  await assertCanManageVideo(user, video);
  if (video.processing?.status !== S.FAILED) {
    throw conflict('VIDEO_PROCESSING_TRANSITION_INVALID', '只有處理失敗的影片可以重試', { from: video.processing?.status, to: S.QUEUED });
  }
  return presentVideo(await requeueForProcessing(video));
}

/** failed -> queued. A retry replaces the transcript: the old (possibly partial) segments go
 * first, and the outline built from them. */
async function requeueForProcessing(video) {
  await VideoSegment.deleteMany({ videoId: String(video._id) });
  video.outline = null;
  await Video.updateOne({ _id: video._id }, { $set: { outline: null } });
  return videoProcessing.requeueFailedVideo(video);
}

async function retryYoutubeUpload(user, videoId) {
  const video = await loadVideo(videoId);
  await assertCanManageVideo(user, video);
  const updated = await youtubeUpload.retryVideoYouTubeUpload(video);
  return presentVideo(updated);
}

async function updateVideo(user, videoId, body = {}) {
  const video = await loadVideo(videoId);
  await assertCanManageVideo(user, video);
  let titleChanged = false;
  if (body.title !== undefined) {
    const title = normalizeTitle(body.title);
    titleChanged = title !== video.title;
    video.title = title;
  }
  if (body.week !== undefined) video.week = optionalNonNegativeInt(body.week, 'week');
  if (body.lesson !== undefined) video.lesson = optionalNonNegativeInt(body.lesson, 'lesson');
  await video.save();
  // Cached answers carry the video title in their citations.
  if (titleChanged) await clearFaqsForVideoCourses(video);
  return presentVideo(video);
}

/* ----------------------------------------------------------------- mount / unmount */

async function attachVideo(user, courseId, videoId) {
  const course = await loadCourse(courseId);
  assertCanManageCourse(user, course);
  const video = await loadVideo(videoId);
  await assertCanManageVideo(user, video);
  if (sameId(video.courseId, course._id)) throw conflict('VIDEO_ALREADY_IN_COURSE', '影片本來就屬於此課程');
  if ((course.videoIds || []).some((id) => sameId(id, video._id))) throw conflict('VIDEO_ALREADY_IN_COURSE', '影片已掛載於此課程');
  await Course.updateOne({ _id: course._id }, { $addToSet: { videoIds: video._id } });
  await clearCourseFaqs(course._id);
  return presentVideo(video, { courseId: course._id });
}

async function detachVideo(user, courseId, videoId) {
  const course = await loadCourse(courseId);
  assertCanManageCourse(user, course);
  const id = assertObjectId(videoId, 'videoId');
  const video = await Video.findById(id).lean();
  if (video && sameId(video.courseId, course._id)) {
    throw conflict('CANNOT_DETACH_PRIMARY_VIDEO', '這是課程自己的影片，請改用刪除影片');
  }
  const { modifiedCount } = await Course.updateOne({ _id: course._id }, { $pull: { videoIds: id } });
  if (!modifiedCount) throw notFound('VIDEO_NOT_IN_COURSE', '此影片沒有掛載在課程中');
  await clearCourseFaqs(course._id);
  return { courseId: String(course._id), videoId: String(id), detached: true };
}

/* ----------------------------------------------------------------- deletion */

/**
 * Removes a video everywhere. The FAQ cache is invalidated first: if that fails nothing is
 * deleted (503), so a cached answer can never keep citing a video that no longer exists.
 */
async function purgeVideo(video, { privatize = true } = {}) {
  try {
    await clearFaqsForVideoCourses(video);
  } catch (error) {
    logger.error('faq_invalidation_failed', { videoId: String(video._id), error: error.message });
    throw new AppError(503, 'FAQ_INVALIDATION_FAILED', '無法清除問答快取，影片尚未刪除，請稍後再試');
  }
  const key = String(video._id);
  const [segments] = await Promise.all([
    VideoSegment.deleteMany({ videoId: key }),
    VideoSegmentParent.deleteMany({ videoId: key }),
    VideoSegmentVideo.deleteMany({ video_id: key }),
    Clip.deleteMany({ videoId: video._id }),
    Notification.deleteMany({ videoId: video._id }),
    Course.updateMany({ videoIds: video._id }, { $pull: { videoIds: video._id } }),
    VideoNote.deleteMany({ videoId: video._id }),
    // Quizzes and discussions outlive the video; they just stop pointing at it.
    Quiz.updateMany({ videoId: video._id }, { $set: { videoId: null } }),
    Quiz.updateMany(
      { 'questions.videoId': video._id },
      { $set: { 'questions.$[q].videoId': null, 'questions.$[q].startSec': null } },
      { arrayFilters: [{ 'q.videoId': video._id }] },
    ),
    DiscussionThread.updateMany({ videoId: video._id }, { $set: { videoId: null, atSec: null } }),
  ]);
  await Promise.all([
    removeFileQuietly(video.filePath),
    removeFileQuietly(video.audioPath),
    removeFileQuietly(video.subtitlePath),
    videoFiles.removeVideoFile(video.fileId),
    videoFiles.removeVideoFile(video.subtitleFileId),
  ]);
  const youtubePrivatized = privatize ? await youtubeUpload.privatizeVideoOnDelete(video) : false;
  await Video.deleteOne({ _id: video._id });
  return { segmentsDeleted: segments.deletedCount || 0, youtubePrivatized };
}

async function deleteVideo(user, videoId) {
  const video = await loadVideo(videoId);
  await assertCanManageVideo(user, video);
  if (video.processing?.status === S.PROCESSING) {
    throw conflict('VIDEO_PROCESSING_IN_PROGRESS', '影片正在處理中，請等處理結束後再刪除');
  }
  const result = await purgeVideo(video);
  return { id: String(video._id), deleted: true, ...result };
}

/* ----------------------------------------------------------------- media token + streaming */

/**
 * Local files are never served from a public static path. The player asks for a short-lived
 * token bound to (user, video) and streams through an authenticated, Range-capable endpoint.
 */
async function issueMediaToken(user, videoId) {
  const video = await loadVideo(videoId);
  await assertCanViewVideo(user, video);
  if (!hasFile(video)) throw notFound('VIDEO_FILE_NOT_FOUND', '此影片沒有可播放的檔案');
  return mediaToken.issueMediaToken(user, {
    kind: 'video',
    resourceId: String(video._id),
    urlPath: `/api/videos/${video._id}/stream`,
    mimeType: mimeTypeOf(video.fileName || video.filePath),
  });
}

async function streamVideo(req, res) {
  const videoId = assertObjectId(req.params.videoId, 'videoId');
  const viewer = await mediaToken.verifyMediaToken(req.query.token, { kind: 'video', resourceId: String(videoId) });
  const video = await loadVideo(String(videoId));
  await assertCanViewVideo(viewer, video);
  // The disk copy when there is one (no database traffic), else the database copy.
  if (hasDiskFile(video)) return sendFileWithRange(req, res, video.filePath);
  if (video.fileId) {
    try {
      return await videoFiles.sendVideoFile(req, res, video.fileId);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  throw notFound('VIDEO_FILE_NOT_FOUND', '此影片沒有可播放的檔案');
}

module.exports = {
  presentVideo,
  parseYoutubeVideoId,
  loadVideo,
  coursesContainingVideo,
  assertCanViewVideo,
  assertCanManageVideo,
  registerUploadedFile,
  createUploadedVideo,
  restoreVideoFile,
  createLinkedVideo,
  getVideo,
  getTranscript,
  getProcessingStatus,
  retryProcessing,
  retryYoutubeUpload,
  updateVideo,
  attachVideo,
  detachVideo,
  purgeVideo,
  deleteVideo,
  issueMediaToken,
  streamVideo,
  removeFileQuietly,
  findCourseIdsContainingVideo,
};
