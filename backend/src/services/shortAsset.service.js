'use strict';

const path = require('path');
const ShortAsset = require('../models/shortAsset.model');
const ShortScript = require('../models/shortScript.model');
const Course = require('../models/course.model');
const {
  SHORT_ASSET_STATUSES,
  SHORT_ASSET_REVIEW_STATUSES,
  SHORT_ASSET_REVIEW_REASONS,
  SHORT_SCRIPT_STATUSES,
  YOUTUBE_UPLOAD_STATUSES,
  YOUTUBE_AVAILABILITY,
  YOUTUBE_PRIVACY,
  COURSE_STATUSES,
} = require('../constants/enums');
const { AppError, badRequest, conflict, notFound, forbidden } = require('../utils/appError');
const { assertObjectId, sameId } = require('../utils/objectId');
const { truncate } = require('../utils/textEncoding');
const { encodeCursor, decodeCursor, beforeCursorFilter, clampLimit } = require('../utils/cursor');
const { mimeTypeOf } = require('../utils/rangeStream');
const logger = require('../utils/logger');
const { loadCourse, assertCanManageCourse, canManageCourse, canAccessCourse, isStudent, isAdmin, listAccessibleCourseIdsForStudent } = require('./courseAccess.service');
const { inspectVideoContainer } = require('./mediaIntegrity.service');
const { removeFileQuietly } = require('./video.service');
const { notifyShortAssetRejected } = require('./notification.service');
const youtubeUpload = require('./youtubeUpload.service');
const mediaToken = require('./mediaToken.service');
const fileStore = require('./shortFileStore.service');
const { decodeOriginalName } = require('../middleware/upload.middleware');

const A = SHORT_ASSET_STATUSES;
const R = SHORT_ASSET_REVIEW_STATUSES;
const AI_DISCLOSURE_LINE = '本影片由 AI 協助製作，內容依據課程影片整理。';

function isMockYoutubeId(id) {
  return String(id || '').startsWith('mock_');
}

function presentAsset(asset, { forStudent = false } = {}) {
  const realYoutube = asset.youtubeVideoId && !isMockYoutubeId(asset.youtubeVideoId) ? asset.youtubeVideoId : null;
  const base = {
    id: String(asset._id),
    courseId: String(asset.courseId),
    title: asset.title,
    description: asset.description || '',
    status: asset.status,
    youtubeVideoId: realYoutube,
    youtubeUrl: realYoutube ? asset.youtubeUrl : null,
    thumbnail: realYoutube ? asset.thumbnail : null,
    publishedAt: asset.publishedAt,
    // Where the wall plays it: YouTube, or this server's copy ('site', also mock YouTube uploads).
    publishedTo: asset.publishedAt ? (realYoutube ? 'youtube' : 'site') : null,
    playback: realYoutube ? { type: 'youtube', youtubeVideoId: realYoutube } : asset.fileId || asset.filePath ? { type: 'local' } : { type: 'none' },
    courseTitle: asset.courseSnapshot?.title || null,
  };
  if (forStudent) return base;
  return {
    ...base,
    sourceScriptId: asset.sourceScriptId ? String(asset.sourceScriptId) : null,
    sourceVersionNo: asset.sourceVersionNo ?? null,
    fileName: asset.fileName,
    fileSize: asset.fileSize ?? null,
    generationVersion: asset.generationVersion,
    reviewStatus: asset.reviewStatus,
    reviewedGenerationVersion: asset.reviewedGenerationVersion ?? null,
    reviewReasons: asset.reviewReasons || [],
    reviewedAt: asset.reviewedAt,
    reviewHistory: (asset.reviewHistory || []).map((h) => ({
      generationVersion: h.generationVersion,
      status: h.status,
      reviewedAt: h.reviewedAt,
      reasons: h.reasons || [],
    })),
    disclosure: {
      aiDisclosureConfirmed: Boolean(asset.disclosure?.aiDisclosureConfirmed),
      consentConfirmed: Boolean(asset.disclosure?.consentConfirmed),
      confirmedAt: asset.disclosure?.confirmedAt || null,
    },
    youtubeUpload: asset.youtubeUpload?.status ? { status: asset.youtubeUpload.status, error: asset.youtubeUpload.error, uploadedAt: asset.youtubeUpload.uploadedAt } : null,
    youtubeAvailability: asset.youtubeAvailability,
    youtubePrivacyStatus: asset.youtubePrivacyStatus,
    lastCheckedAt: asset.lastCheckedAt,
    archivedAt: asset.archivedAt,
    archiveReason: asset.archiveReason,
    createdAt: asset.createdAt,
    updatedAt: asset.updatedAt,
  };
}

function parseBool(value) {
  return value === true || value === 'true' || value === '1' || value === 1 || value === 'on';
}

async function loadAsset(assetId) {
  const id = assertObjectId(assetId, 'assetId');
  const asset = await ShortAsset.findById(id);
  if (!asset) throw notFound('SHORT_ASSET_NOT_FOUND', '找不到短影片');
  return asset;
}

async function loadManageableAsset(user, assetId) {
  const asset = await loadAsset(assetId);
  if (isAdmin(user)) return asset;
  const course = await Course.findById(asset.courseId).select('teacherId').lean();
  const teacherId = course?.teacherId || asset.courseSnapshot?.teacherId;
  if (!teacherId || !canManageCourse(user, { teacherId })) throw forbidden('SHORT_ASSET_MANAGE_DENIED', '沒有管理此短影片的權限');
  return asset;
}

async function validateShortFile(file) {
  if (!file) throw badRequest('SHORT_ASSET_FILE_REQUIRED', '請選擇短影片檔案');
  const extension = path.extname(decodeOriginalName(file.originalname) || file.filename || '').toLowerCase();
  const inspection = await inspectVideoContainer(file.path, extension);
  if (!inspection.ok) throw badRequest('INVALID_VIDEO_FILE', inspection.reason);
}

/**
 * Uploads a finished short. With scriptId it must come from an approved script of the same
 * course (traceability back to frozen evidence). Disclosure is required up front.
 */
async function createAsset(user, courseId, file, body = {}) {
  let stored = null;
  try {
    const course = await loadCourse(courseId);
    assertCanManageCourse(user, course);
    if (!parseBool(body.aiDisclosureConfirmed) || !parseBool(body.consentConfirmed)) {
      throw badRequest('SHORT_ASSET_DISCLOSURE_REQUIRED', '請確認 AI 生成揭露與肖像/聲音使用同意');
    }
    await validateShortFile(file);
    let script = null;
    if (body.scriptId) {
      script = await ShortScript.findById(assertObjectId(body.scriptId, 'scriptId'));
      if (!script || !sameId(script.courseId, course._id)) throw notFound('SHORT_SCRIPT_NOT_FOUND', '找不到短影片腳本');
      if (script.status !== SHORT_SCRIPT_STATUSES.APPROVED) throw conflict('SHORT_SCRIPT_NOT_APPROVED', '腳本尚未核准，不能上傳成品');
    }
    const latest = script ? script.versions[script.versions.length - 1] : null;
    const title = truncate(String(body.title || latest?.payload?.title || '').trim(), 100);
    if (!title) throw badRequest('VALIDATION_ERROR', '請輸入短影片標題');
    const fileName = decodeOriginalName(file.originalname);
    stored = await fileStore.storeShortFile(file.path, fileName);
    const asset = await ShortAsset.create({
      courseId: course._id,
      sourceScriptId: script ? script._id : null,
      sourceVersionNo: latest ? latest.versionNo : null,
      sourceVideoId: body.sourceVideoId && /^[a-f\d]{24}$/i.test(body.sourceVideoId) ? body.sourceVideoId : null,
      fileId: stored.fileId,
      fileSize: stored.size,
      fileName,
      title,
      description: truncate(String(body.description || '').trim(), 4000),
      disclosure: { aiDisclosureConfirmed: true, consentConfirmed: true, confirmedBy: user._id, confirmedAt: new Date() },
      status: A.DRAFT,
      reviewStatus: R.PENDING,
      generationVersion: 1,
      courseSnapshot: { courseId: course._id, title: course.title, teacherId: course.teacherId, status: course.status },
    });
    stored = null;
    return presentAsset(asset);
  } catch (error) {
    if (stored) await fileStore.removeShortFile(stored.fileId);
    throw error;
  } finally {
    // The upload is now in the database (or was rejected): the disk copy is not kept.
    if (file) await removeFileQuietly(file.path);
  }
}

/** Replacing the file starts a new generation: the previous review no longer applies. */
async function replaceAssetFile(user, assetId, file) {
  let stored = null;
  try {
    const asset = await loadManageableAsset(user, assetId);
    if ([A.PUBLISHED, A.ARCHIVED].includes(asset.status)) throw conflict('SHORT_ASSET_LOCKED', '已發布或封存的短影片不能更換檔案');
    await validateShortFile(file);
    const fileName = decodeOriginalName(file.originalname);
    stored = await fileStore.storeShortFile(file.path, fileName);
    const { fileId: oldFileId, filePath: oldPath } = asset;
    asset.fileId = stored.fileId;
    asset.fileSize = stored.size;
    asset.filePath = null;
    asset.fileName = fileName;
    asset.generationVersion += 1;
    asset.reviewStatus = R.PENDING;
    asset.reviewReasons = [];
    asset.status = A.DRAFT;
    await asset.save();
    stored = null;
    await fileStore.removeShortFile(oldFileId);
    if (oldPath) await removeFileQuietly(oldPath);
    return presentAsset(asset);
  } catch (error) {
    if (stored) await fileStore.removeShortFile(stored.fileId);
    throw error;
  } finally {
    if (file) await removeFileQuietly(file.path);
  }
}

async function listCourseAssets(user, courseId, { status } = {}) {
  const course = await loadCourse(courseId);
  assertCanManageCourse(user, course);
  const filter = { courseId: course._id };
  if (status) filter.status = status;
  const assets = await ShortAsset.find(filter).sort({ updatedAt: -1 }).limit(200);
  return assets.map((a) => presentAsset(a));
}

async function getAsset(user, assetId) {
  return presentAsset(await loadManageableAsset(user, assetId));
}

function validateReasons(rawReasons) {
  const reasons = (Array.isArray(rawReasons) ? rawReasons : []).map((r) => (typeof r === 'string' ? { code: r, note: '' } : r));
  if (!reasons.length) throw badRequest('SHORT_ASSET_REVIEW_REASON_REQUIRED', '退回時請至少選擇一個理由');
  return reasons.map((r) => {
    if (!SHORT_ASSET_REVIEW_REASONS.includes(r.code)) throw badRequest('VALIDATION_ERROR', `不支援的退回理由：${r.code}`);
    const note = String(r.note || '').trim();
    if (note.length > 500) throw badRequest('VALIDATION_ERROR', '理由說明不可超過 500 字');
    if (r.code === 'other' && !note) throw badRequest('VALIDATION_ERROR', '選擇「其他」時請填寫說明');
    return { code: r.code, note };
  });
}

/**
 * Review of one generation. generationVersion must match the current one (STALE otherwise),
 * and a generation can be decided once (CONFLICT): enforced with a compare-and-set.
 */
async function reviewAsset(user, assetId, body = {}) {
  const asset = await loadManageableAsset(user, assetId);
  const decision = body.decision;
  if (!['approve', 'reject'].includes(decision)) throw badRequest('VALIDATION_ERROR', 'decision 必須是 approve 或 reject');
  const generationVersion = Number(body.generationVersion);
  if (!Number.isInteger(generationVersion)) throw badRequest('VALIDATION_ERROR', '缺少 generationVersion');
  if (generationVersion !== asset.generationVersion) {
    throw conflict('SHORT_ASSET_REVIEW_STALE', '短影片已更新為新版本，請重新整理後再審核', { currentGenerationVersion: asset.generationVersion });
  }
  if ([A.PUBLISHED, A.ARCHIVED].includes(asset.status)) throw conflict('SHORT_ASSET_LOCKED', '已發布或封存的短影片不能再審核');
  const reasons = decision === 'reject' ? validateReasons(body.reasons) : [];
  const now = new Date();
  const status = decision === 'approve' ? R.APPROVED : R.REJECTED;
  const updated = await ShortAsset.findOneAndUpdate(
    { _id: asset._id, generationVersion, reviewStatus: R.PENDING },
    {
      $set: {
        reviewStatus: status,
        reviewedBy: user._id,
        reviewedAt: now,
        reviewReasons: reasons,
        reviewedGenerationVersion: generationVersion,
        status: decision === 'approve' ? A.READY : A.DRAFT,
      },
      $push: { reviewHistory: { generationVersion, status, reviewedBy: user._id, reviewedAt: now, reasons } },
    },
    { new: true },
  );
  if (!updated) {
    const current = await loadAsset(asset._id);
    if (current.generationVersion !== generationVersion) {
      throw conflict('SHORT_ASSET_REVIEW_STALE', '短影片已更新為新版本，請重新整理後再審核', { currentGenerationVersion: current.generationVersion });
    }
    throw conflict('SHORT_ASSET_REVIEW_CONFLICT', '此版本已經審核過了', { reviewStatus: current.reviewStatus });
  }
  if (decision === 'reject') {
    const script = updated.sourceScriptId ? await ShortScript.findById(updated.sourceScriptId) : null;
    if (script && reasons.some((r) => r.code === 'contentIncorrect')) {
      const version = script.versions.find((v) => v.versionNo === updated.sourceVersionNo);
      if (version) version.rejectedAsAsset = true;
      if (script.status === SHORT_SCRIPT_STATUSES.APPROVED) script.status = SHORT_SCRIPT_STATUSES.CHANGES_REQUESTED;
      script.markModified('versions');
      await script.save();
    }
    await notifyShortAssetRejected({ script, asset: updated, reasons, reviewer: user }).catch((error) =>
      logger.warn('short_reject_notify_failed', { error: error.message }),
    );
  }
  return presentAsset(updated);
}

function buildYoutubeDescription(asset, courseTitle) {
  return [asset.description, '', `課程：${courseTitle}`, AI_DISCLOSURE_LINE, '#Shorts'].filter((line) => line !== undefined).join('\n').trim();
}

const PUBLISH_DESTINATIONS = ['site', 'youtube'];

/**
 * Puts the approved generation on the shorts wall. destination 'youtube' (the default when
 * YouTube upload is set up) uploads it, unlisted by default, and the wall embeds YouTube;
 * 'site' (the default otherwise) keeps it on this server and the wall streams the file.
 */
async function publishAsset(user, assetId, body = {}) {
  const asset = await loadManageableAsset(user, assetId);
  const destination = body.destination ?? (youtubeUpload.isYoutubeUploadConfigured() ? 'youtube' : 'site');
  if (!PUBLISH_DESTINATIONS.includes(destination)) throw badRequest('VALIDATION_ERROR', 'destination 只能是 site 或 youtube');
  if (asset.status === A.PUBLISHED) throw conflict('SHORT_ASSET_ALREADY_PUBLISHED', '短影片已發布');
  if (asset.status === A.ARCHIVED) throw conflict('SHORT_ASSET_LOCKED', '已封存的短影片不能發布');
  if (body.generationVersion !== undefined && Number(body.generationVersion) !== asset.generationVersion) {
    throw conflict('SHORT_ASSET_REVIEW_STALE', '短影片已更新為新版本，請重新審核', { currentGenerationVersion: asset.generationVersion });
  }
  if (asset.reviewStatus !== R.APPROVED || asset.reviewedGenerationVersion !== asset.generationVersion) {
    throw conflict('SHORT_ASSET_NOT_APPROVED', '目前版本尚未通過審核，不能發布');
  }
  if (!asset.disclosure?.aiDisclosureConfirmed || !asset.disclosure?.consentConfirmed) {
    throw badRequest('SHORT_ASSET_DISCLOSURE_REQUIRED', '請確認 AI 生成揭露與肖像/聲音使用同意');
  }
  if (destination === 'youtube' && !youtubeUpload.isYoutubeUploadConfigured()) {
    throw new AppError(503, 'YOUTUBE_UPLOAD_NOT_CONFIGURED', 'YouTube 上傳尚未設定，請改為只發布到站內短影片牆');
  }
  if (!(await fileStore.hasShortFile(asset))) {
    throw conflict('SHORT_ASSET_FILE_MISSING', '找不到這支短影片的影片檔，請更換檔案並重新審核後再發布');
  }
  if (destination === 'site') return publishOnSite(asset);
  const claimed = await ShortAsset.findOneAndUpdate(
    { _id: asset._id, status: A.READY, 'youtubeUpload.status': { $ne: YOUTUBE_UPLOAD_STATUSES.UPLOADING } },
    { $set: { 'youtubeUpload.status': YOUTUBE_UPLOAD_STATUSES.UPLOADING, 'youtubeUpload.lastAttemptAt': new Date() }, $inc: { 'youtubeUpload.attemptCount': 1 } },
    { new: true },
  );
  if (!claimed) throw conflict('SHORT_ASSET_PUBLISH_IN_PROGRESS', '短影片正在發布中');
  const course = await Course.findById(asset.courseId).select('title').lean();
  try {
    const privacyStatus = ['public', 'unlisted'].includes(body.privacyStatus) ? body.privacyStatus : 'unlisted';
    const { youtubeVideoId } = await fileStore.withLocalShortFile(claimed, (filePath) =>
      youtubeUpload.uploadFile({
        filePath,
        title: truncate(`${claimed.title} #Shorts`, 100),
        description: buildYoutubeDescription(claimed, course?.title || claimed.courseSnapshot?.title || ''),
        privacyStatus,
        tags: ['FocusFlow', 'Shorts'],
      }),
    );
    const mock = isMockYoutubeId(youtubeVideoId);
    claimed.set({
      youtubeVideoId,
      youtubeUrl: mock ? null : `https://www.youtube.com/shorts/${youtubeVideoId}`,
      thumbnail: mock ? null : `https://i.ytimg.com/vi/${youtubeVideoId}/hqdefault.jpg`,
      publishedAt: new Date(),
      status: A.PUBLISHED,
      youtubeAvailability: mock ? YOUTUBE_AVAILABILITY.PLAYABLE : YOUTUBE_AVAILABILITY.PENDING,
      youtubePrivacyStatus: privacyStatus,
      'youtubeUpload.status': YOUTUBE_UPLOAD_STATUSES.UPLOADED,
      'youtubeUpload.uploadedAt': new Date(),
      'youtubeUpload.error': null,
    });
    await claimed.save();
    return presentAsset(claimed);
  } catch (error) {
    await ShortAsset.updateOne(
      { _id: claimed._id },
      {
        $set: {
          'youtubeUpload.status': YOUTUBE_UPLOAD_STATUSES.FAILED,
          'youtubeUpload.error': truncate(error.message, 300),
          'youtubeUpload.failedAt': new Date(),
          'youtubeUpload.retrySafe': Boolean(error.retrySafe),
        },
      },
    );
    if (error instanceof AppError) throw error;
    throw new AppError(502, 'YOUTUBE_UPLOAD_FAILED', `YouTube 上傳失敗：${error.message}`);
  }
}

/** Site-only publishing: no upload, the wall streams the stored file. */
async function publishOnSite(asset) {
  const published = await ShortAsset.findOneAndUpdate(
    { _id: asset._id, status: A.READY, generationVersion: asset.generationVersion, 'youtubeUpload.status': { $ne: YOUTUBE_UPLOAD_STATUSES.UPLOADING } },
    { $set: { status: A.PUBLISHED, publishedAt: new Date(), youtubeAvailability: YOUTUBE_AVAILABILITY.PLAYABLE } },
    { new: true },
  );
  if (!published) throw conflict('SHORT_ASSET_PUBLISH_IN_PROGRESS', '短影片狀態已變更，請重新整理後再試');
  return presentAsset(published);
}

async function archiveAsset(user, assetId, body = {}) {
  const asset = await loadManageableAsset(user, assetId);
  if (asset.status === A.ARCHIVED) return presentAsset(asset);
  asset.statusBeforeArchive = asset.status;
  asset.status = A.ARCHIVED;
  asset.archivedAt = new Date();
  asset.archivedBy = user._id;
  asset.archiveReason = truncate(String(body.reason || 'manual').trim(), 200);
  await asset.save();
  if (asset.youtubeVideoId && !isMockYoutubeId(asset.youtubeVideoId)) {
    youtubeUpload.setPrivacy(asset.youtubeVideoId, 'private').catch((error) => logger.warn('short_privatize_failed', { error: error.message }));
  }
  return presentAsset(asset);
}

async function unarchiveAsset(user, assetId) {
  const asset = await loadManageableAsset(user, assetId);
  if (asset.status !== A.ARCHIVED) throw conflict('SHORT_ASSET_NOT_ARCHIVED', '此短影片沒有被封存');
  const course = await Course.findById(asset.courseId).select('_id').lean();
  if (!course) throw conflict('SHORT_ASSET_COURSE_DELETED', '原課程已刪除，無法還原');
  asset.status = asset.statusBeforeArchive || A.DRAFT;
  asset.statusBeforeArchive = null;
  asset.archivedAt = null;
  asset.archivedBy = null;
  asset.archiveReason = null;
  await asset.save();
  if (asset.status === A.PUBLISHED && asset.youtubeVideoId && !isMockYoutubeId(asset.youtubeVideoId)) {
    youtubeUpload.setPrivacy(asset.youtubeVideoId, asset.youtubePrivacyStatus === 'public' ? 'public' : 'unlisted').catch(() => {});
  }
  return presentAsset(asset);
}

/* ------------------------------------------------------------------ shorts wall (students) */

async function listShortsWall(user, { courseId, cursor, limit } = {}) {
  let courseIds;
  if (courseId) {
    const course = await loadCourse(courseId);
    if (!(await canAccessCourse(user, course))) throw forbidden('COURSE_ACCESS_DENIED', '沒有此課程的存取權限');
    courseIds = [course._id];
  } else if (isStudent(user)) {
    courseIds = await listAccessibleCourseIdsForStudent(user._id);
  } else {
    const filter = isAdmin(user) ? {} : { teacherId: user._id };
    courseIds = (await Course.find(filter).select('_id').lean()).map((c) => c._id);
  }
  const pageSize = clampLimit(limit, 12, 30);
  const baseFilter = { courseId: { $in: courseIds }, status: A.PUBLISHED, youtubeAvailability: { $ne: YOUTUBE_AVAILABILITY.UNAVAILABLE } };
  // Shorts without a playable file (e.g. an old one whose disk copy was wiped) are left out,
  // so a page is filled from further back instead of showing a player with nothing to play.
  const docs = [];
  let scanFrom = decodeCursor(cursor, 'VALIDATION_ERROR');
  let exhausted = false;
  for (let round = 0; round < 5 && docs.length <= pageSize && !exhausted; round += 1) {
    const batch = await ShortAsset.find({ ...baseFilter, ...beforeCursorFilter(scanFrom, 'publishedAt') })
      .sort({ publishedAt: -1, _id: -1 })
      .limit(pageSize + 1)
      .lean();
    const withFile = await fileStore.assetIdsWithFile(batch);
    docs.push(...batch.filter((doc) => presentAsset(doc).playback.type === 'youtube' || withFile.has(String(doc._id))));
    exhausted = batch.length <= pageSize;
    if (batch.length) scanFrom = { date: batch[batch.length - 1].publishedAt, id: batch[batch.length - 1]._id };
  }
  const hasMore = docs.length > pageSize;
  const page = hasMore ? docs.slice(0, pageSize) : docs;
  const titles = new Map((await Course.find({ _id: { $in: page.map((d) => d.courseId) } }).select('title').lean()).map((c) => [String(c._id), c.title]));
  const last = page[page.length - 1];
  let nextCursor = null;
  if (hasMore) nextCursor = encodeCursor(last.publishedAt, last._id);
  // Stopped scanning early: carry on from the last short looked at.
  else if (!exhausted && scanFrom) nextCursor = encodeCursor(scanFrom.date, scanFrom.id);
  return {
    items: page.map((doc) => ({ ...presentAsset(doc, { forStudent: true }), courseTitle: titles.get(String(doc.courseId)) || null })),
    nextCursor,
  };
}

/** Students may play published shorts of their courses; managers may preview any state. */
async function assertCanViewAsset(user, asset) {
  const course = await Course.findById(asset.courseId);
  if (course && canManageCourse(user, course)) return;
  if (isAdmin(user)) return;
  if (asset.status === A.PUBLISHED && course && (await canAccessCourse(user, course))) return;
  throw notFound('SHORT_ASSET_NOT_FOUND', '找不到短影片');
}

const FILE_GONE_MESSAGE = '找不到這支短影片的影片檔，無法播放。老師可以封存它，再重新上傳一次。';

async function issueAssetMediaToken(user, assetId) {
  const asset = await loadAsset(assetId);
  await assertCanViewAsset(user, asset);
  if (!(await fileStore.hasShortFile(asset))) throw notFound('VIDEO_FILE_NOT_FOUND', FILE_GONE_MESSAGE);
  return mediaToken.issueMediaToken(user, {
    kind: 'short',
    resourceId: String(asset._id),
    urlPath: `/api/shorts/${asset._id}/stream`,
    mimeType: mimeTypeOf(asset.fileName || asset.filePath),
  });
}

async function streamAsset(req, res) {
  const id = assertObjectId(req.params.assetId, 'assetId');
  const viewer = await mediaToken.verifyMediaToken(req.query.token, { kind: 'short', resourceId: String(id) });
  const asset = await loadAsset(String(id));
  await assertCanViewAsset(viewer, asset);
  if (!asset.fileId && !asset.filePath) throw notFound('VIDEO_FILE_NOT_FOUND', FILE_GONE_MESSAGE);
  try {
    await fileStore.sendShortFile(req, res, asset);
  } catch (error) {
    if (error.code === 'ENOENT') throw notFound('VIDEO_FILE_NOT_FOUND', FILE_GONE_MESSAGE);
    throw error;
  }
}

/* ------------------------------------------------------------------ YouTube availability sync */

/**
 * Refreshes availability/privacy of published shorts from the YouTube Data API, so removed or
 * privated videos drop off the wall instead of showing a broken player.
 */
async function syncShortsAvailability({ limit = 200 } = {}) {
  const assets = await ShortAsset.find({ status: A.PUBLISHED, youtubeVideoId: { $exists: true, $ne: null } })
    .sort({ lastCheckedAt: 1 })
    .limit(limit);
  const real = assets.filter((a) => !isMockYoutubeId(a.youtubeVideoId));
  if (!real.length) return { checked: 0, playable: 0, unavailable: 0 };
  const statuses = new Map();
  for (let i = 0; i < real.length; i += 50) {
    const chunk = await youtubeUpload.fetchVideoStatuses(real.slice(i, i + 50).map((a) => a.youtubeVideoId));
    chunk.forEach((value, key) => statuses.set(key, value));
  }
  let playable = 0;
  let unavailable = 0;
  const now = new Date();
  for (const asset of real) {
    const status = statuses.get(asset.youtubeVideoId);
    let availability;
    let privacy = YOUTUBE_PRIVACY.UNKNOWN;
    if (!status) availability = YOUTUBE_AVAILABILITY.UNAVAILABLE;
    else {
      privacy = Object.values(YOUTUBE_PRIVACY).includes(status.privacyStatus) ? status.privacyStatus : YOUTUBE_PRIVACY.UNKNOWN;
      if (privacy === YOUTUBE_PRIVACY.PRIVATE || ['rejected', 'deleted', 'failed'].includes(status.uploadStatus) || !status.embeddable) {
        availability = YOUTUBE_AVAILABILITY.UNAVAILABLE;
      } else if (status.uploadStatus === 'processed') availability = YOUTUBE_AVAILABILITY.PLAYABLE;
      else availability = YOUTUBE_AVAILABILITY.PENDING;
    }
    if (availability === YOUTUBE_AVAILABILITY.PLAYABLE) playable += 1;
    if (availability === YOUTUBE_AVAILABILITY.UNAVAILABLE) unavailable += 1;
    await ShortAsset.updateOne({ _id: asset._id }, { $set: { youtubeAvailability: availability, youtubePrivacyStatus: privacy, lastCheckedAt: now } });
  }
  return { checked: real.length, playable, unavailable };
}

let syncTimer = null;
function startShortsSyncLoop(intervalMinutes) {
  if (syncTimer || !intervalMinutes) return;
  syncTimer = setInterval(() => {
    syncShortsAvailability().catch((error) => logger.warn('shorts_sync_failed', { error: error.message }));
  }, intervalMinutes * 60_000);
  syncTimer.unref();
}

function stopShortsSyncLoop() {
  if (syncTimer) clearInterval(syncTimer);
  syncTimer = null;
}

module.exports = {
  presentAsset,
  createAsset,
  replaceAssetFile,
  listCourseAssets,
  getAsset,
  reviewAsset,
  publishAsset,
  archiveAsset,
  unarchiveAsset,
  listShortsWall,
  issueAssetMediaToken,
  streamAsset,
  syncShortsAvailability,
  startShortsSyncLoop,
  stopShortsSyncLoop,
  COURSE_STATUSES,
};
