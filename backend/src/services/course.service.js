'use strict';

const logger = require('../utils/logger');
const Course = require('../models/course.model');
const User = require('../models/user.model');
const Video = require('../models/video.model');
const Enrollment = require('../models/enrollment.model');
const Conversation = require('../models/conversation.model');
const Message = require('../models/message.model');
const Faq = require('../models/faq.model');
const VideoBatch = require('../models/videoBatch.model');
const ShortScript = require('../models/shortScript.model');
const ShortAsset = require('../models/shortAsset.model');
const LineBindToken = require('../models/lineBindToken.model');
const { ROLES, COURSE_STATUSES, ENROLLMENT_STATUSES, VIDEO_PROCESSING_STATUSES, USAGE_EVENTS, SHORT_ASSET_STATUSES, CHECK_IN_REASONS } = require('../constants/enums');
const { badRequest, conflict, forbidden, notFound } = require('../utils/appError');
const { assertObjectId, sameId } = require('../utils/objectId');
const {
  isAdmin,
  isTeacher,
  isStudent,
  loadCourse,
  findActiveEnrollment,
  assertCanAccessCourse,
  assertCanManageCourse,
  canManageCourse,
  listAccessibleCourseIdsForStudent,
} = require('./courseAccess.service');
const { purgeCourseAnnouncements } = require('./announcement.service');
const { purgeCourseTeacherQuestions } = require('./teacherQuestion.service');
const { purgeCourseQuizzes } = require('./quiz.service');
const { purgeCourseDiscussions } = require('./discussion.service');
const VideoNote = require('../models/videoNote.model');
const { collectScopedVideos } = require('./bridgeScope.service');
const { clearLineScopeForCourse } = require('./enrollment.service');
const { presentVideo, purgeVideo } = require('./video.service');
const { recordUsage } = require('./usageLog.service');
const focus = require('./focus.service');
const watchTime = require('./watchTime.service');
const { inspectSetup, SANDBOX_LIMITS } = require('./sqlSandbox.service');
const { normalizeRanges, addRanges, coveredSeconds, creditBudget, resumePoint, watchedPercent } = require('../utils/watchRanges');

const MAX_TITLE = 100;
const MAX_DESCRIPTION = 2000;
const WATCHED_RATIO = 0.8;

function presentCourse(course, extras = {}) {
  return {
    id: String(course._id),
    title: course.title,
    description: course.description || '',
    status: course.status,
    teacherId: String(course.teacherId),
    teacher: extras.teacher ? { id: String(extras.teacher._id), name: extras.teacher.name, email: extras.teacher.email } : null,
    videoCount: extras.videoCount ?? null,
    studentCount: extras.studentCount ?? null,
    progress: extras.progress ?? null,
    aiGeneralAnswers: course.aiGeneralAnswers !== false,
    sandbox: { sqlEnabled: Boolean(course.sandbox?.sqlEnabled), pythonEnabled: Boolean(course.sandbox?.pythonEnabled) },
    createdAt: course.createdAt,
    updatedAt: course.updatedAt,
  };
}

function sortVideos(videos) {
  return [...videos].sort((a, b) => {
    const wa = a.week ?? Number.MAX_SAFE_INTEGER;
    const wb = b.week ?? Number.MAX_SAFE_INTEGER;
    if (wa !== wb) return wa - wb;
    const la = a.lesson ?? Number.MAX_SAFE_INTEGER;
    const lb = b.lesson ?? Number.MAX_SAFE_INTEGER;
    if (la !== lb) return la - lb;
    return new Date(a.createdAt) - new Date(b.createdAt);
  });
}

/** Adds teacher, video and student counts to a list of courses with three grouped queries. */
async function decorateCourses(courses, { forStudentId = null } = {}) {
  if (!courses.length) return [];
  const ids = courses.map((c) => c._id);
  const [teachers, primaryCounts, studentCounts, enrollments] = await Promise.all([
    User.find({ _id: { $in: courses.map((c) => c.teacherId) } }).select('name email').lean(),
    Video.aggregate([
      { $match: { courseId: { $in: ids }, deletedAt: null, ...(forStudentId ? { 'processing.status': VIDEO_PROCESSING_STATUSES.COMPLETED } : {}) } },
      { $group: { _id: '$courseId', count: { $sum: 1 } } },
    ]),
    Enrollment.aggregate([
      { $match: { courseId: { $in: ids }, status: ENROLLMENT_STATUSES.ACTIVE } },
      { $group: { _id: '$courseId', count: { $sum: 1 } } },
    ]),
    forStudentId ? Enrollment.find({ studentId: forStudentId, courseId: { $in: ids } }).select('courseId progress').lean() : [],
  ]);
  const teacherById = new Map(teachers.map((t) => [String(t._id), t]));
  const videosBy = new Map(primaryCounts.map((r) => [String(r._id), r.count]));
  const studentsBy = new Map(studentCounts.map((r) => [String(r._id), r.count]));
  const progressBy = new Map(enrollments.map((e) => [String(e.courseId), e.progress]));
  return courses.map((course) =>
    presentCourse(course, {
      teacher: teacherById.get(String(course.teacherId)),
      videoCount: (videosBy.get(String(course._id)) || 0) + (forStudentId ? 0 : (course.videoIds || []).length),
      studentCount: forStudentId ? null : studentsBy.get(String(course._id)) || 0,
      progress: forStudentId ? progressBy.get(String(course._id)) ?? 0 : null,
    }),
  );
}

async function listCourses(user, { status, q } = {}) {
  const filter = { deletedAt: null };
  if (isAdmin(user)) {
    // all courses
  } else if (isTeacher(user)) {
    filter.teacherId = user._id;
  } else {
    filter._id = { $in: await listAccessibleCourseIdsForStudent(user._id) };
  }
  if (status && !isStudent(user)) {
    if (!Object.values(COURSE_STATUSES).includes(status)) throw badRequest('VALIDATION_ERROR', '課程狀態不正確');
    filter.status = status;
  }
  if (q) filter.title = { $regex: String(q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').slice(0, 50), $options: 'i' };
  const courses = await Course.find(filter).sort({ updatedAt: -1 }).limit(500).lean();
  return decorateCourses(courses, { forStudentId: isStudent(user) ? user._id : null });
}

function validateCourseFields(body, { partial }) {
  const out = {};
  if (!partial || body.title !== undefined) {
    const title = String(body.title ?? '').trim();
    if (!title) throw badRequest('VALIDATION_ERROR', '請輸入課程名稱');
    if (title.length > MAX_TITLE) throw badRequest('VALIDATION_ERROR', `課程名稱不可超過 ${MAX_TITLE} 字`);
    out.title = title;
  }
  if (body.description !== undefined) {
    const description = String(body.description ?? '').trim();
    if (description.length > MAX_DESCRIPTION) throw badRequest('VALIDATION_ERROR', `課程說明不可超過 ${MAX_DESCRIPTION} 字`);
    out.description = description;
  }
  if (body.status !== undefined) {
    if (!Object.values(COURSE_STATUSES).includes(body.status)) throw badRequest('VALIDATION_ERROR', '課程狀態不正確');
    out.status = body.status;
  }
  if (body.aiGeneralAnswers !== undefined) {
    if (typeof body.aiGeneralAnswers !== 'boolean') throw badRequest('VALIDATION_ERROR', 'aiGeneralAnswers 必須是 true 或 false');
    out.aiGeneralAnswers = body.aiGeneralAnswers;
  }
  if (body.sandbox !== undefined) out.sandbox = validateSandbox(body.sandbox);
  return out;
}

/** { sqlEnabled?, pythonEnabled?, sqlSetup? } from a request; only the fields given. */
function validateSandbox(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw badRequest('VALIDATION_ERROR', 'sandbox 必須是物件');
  const out = {};
  for (const key of ['sqlEnabled', 'pythonEnabled']) {
    if (value[key] === undefined) continue;
    if (typeof value[key] !== 'boolean') throw badRequest('VALIDATION_ERROR', `sandbox.${key} 必須是 true 或 false`);
    out[key] = value[key];
  }
  if (value.sqlSetup !== undefined) {
    if (typeof value.sqlSetup !== 'string') throw badRequest('VALIDATION_ERROR', 'sandbox.sqlSetup 必須是文字');
    if (value.sqlSetup.length > SANDBOX_LIMITS.setupLength) throw badRequest('VALIDATION_ERROR', `範例資料庫的 SQL 不可超過 ${SANDBOX_LIMITS.setupLength / 1000}K 字`);
    out.sqlSetup = value.sqlSetup;
  }
  return out;
}

/**
 * Merges a sandbox patch into the stored settings. A new setup script (or turning SQL on) is
 * run once in the sandbox: a script that fails is refused (400 SANDBOX_SETUP_FAILED), and the
 * tables it creates become sqlSchema.
 */
async function mergeSandbox(current, patch) {
  const base = current?.toObject ? current.toObject() : current || {};
  const next = {
    sqlEnabled: Boolean(base.sqlEnabled),
    sqlSetup: base.sqlSetup || '',
    sqlSchema: base.sqlSchema || [],
    pythonEnabled: Boolean(base.pythonEnabled),
    ...patch,
  };
  if (patch.sqlSetup !== undefined || (patch.sqlEnabled && !base.sqlEnabled)) {
    next.sqlSchema = next.sqlSetup.trim() ? (await inspectSetup(next.sqlSetup)).tables : [];
  }
  return next;
}

async function resolveTeacher(teacherId) {
  const id = assertObjectId(teacherId, 'teacherId');
  const teacher = await User.findOne({ _id: id, role: ROLES.TEACHER, isActive: true }).lean();
  if (!teacher) throw badRequest('TEACHER_NOT_FOUND', '找不到可授課的教師帳號');
  return teacher;
}

async function createCourse(user, body = {}) {
  if (!isAdmin(user) && !isTeacher(user)) throw forbidden('FORBIDDEN', '只有教師或管理員可以建立課程');
  const fields = validateCourseFields(body, { partial: false });
  let teacher;
  if (isAdmin(user)) {
    if (!body.teacherId) throw badRequest('VALIDATION_ERROR', '請指定授課教師');
    teacher = await resolveTeacher(body.teacherId);
  } else {
    teacher = { _id: user._id, name: user.name, email: user.email };
  }
  if (fields.sandbox) fields.sandbox = await mergeSandbox(null, fields.sandbox);
  const course = await Course.create({ ...fields, teacherId: teacher._id });
  return presentCourse(course, { teacher, videoCount: 0, studentCount: 0 });
}

async function getCourse(user, courseId) {
  const course = await loadCourse(courseId);
  if (course.deletedAt) throw notFound('COURSE_NOT_FOUND', '找不到課程');
  await assertCanAccessCourse(user, course);
  const [decorated] = await decorateCourses([course.toObject()], { forStudentId: isStudent(user) ? user._id : null });
  // The invite code is the teacher's to share; students never receive it from the API.
  if (canManageCourse(user, course)) decorated.joinCode = course.joinCode || null;
  return decorated;
}

async function updateCourse(user, courseId, body = {}) {
  const course = await loadCourse(courseId);
  assertCanManageCourse(user, course);
  const fields = validateCourseFields(body, { partial: true });
  if (body.teacherId !== undefined && !sameId(body.teacherId, course.teacherId)) {
    if (!isAdmin(user)) throw forbidden('COURSE_MANAGE_DENIED', '只有管理員可以更換授課教師');
    fields.teacherId = (await resolveTeacher(body.teacherId))._id;
  }
  if (fields.sandbox) fields.sandbox = await mergeSandbox(course.sandbox, fields.sandbox);
  const wasPublished = course.status === COURSE_STATUSES.PUBLISHED;
  Object.assign(course, fields);
  await course.save();
  // Students lose access when a course leaves `published`; drop it as their LINE scope too.
  if (wasPublished && course.status !== COURSE_STATUSES.PUBLISHED) await clearLineScopeForCourse(course._id);
  const [decorated] = await decorateCourses([course.toObject()]);
  return decorated;
}

/**
 * Hard-deletes a course and everything that only makes sense inside it. Kept on purpose:
 * questions and usage_logs (audit/statistics history) and published short assets, which are
 * archived with a course snapshot instead of disappearing from YouTube history.
 */
async function deleteCourse(user, courseId) {
  const course = await loadCourse(courseId);
  assertCanManageCourse(user, course);
  const primaryVideos = await Video.find({ courseId: course._id });
  if (primaryVideos.some((v) => v.processing?.status === VIDEO_PROCESSING_STATUSES.PROCESSING)) {
    throw conflict('COURSE_HAS_PROCESSING_VIDEOS', '課程仍有影片在處理中，請等處理結束後再刪除');
  }
  // FAQ first: if the cache cannot be cleared nothing else is touched.
  await Faq.deleteMany({ courseId: course._id });
  let segmentsDeleted = 0;
  for (const video of primaryVideos) {
    const result = await purgeVideo(video);
    segmentsDeleted += result.segmentsDeleted;
  }
  const conversations = await Conversation.find({ courseId: course._id }).select('_id').lean();
  const conversationIds = conversations.map((c) => c._id);
  const now = new Date();
  const [messages, conversationResult, enrollments, batches, scripts, assets] = await Promise.all([
    Message.deleteMany({ conversationId: { $in: conversationIds } }),
    Conversation.deleteMany({ _id: { $in: conversationIds } }),
    Enrollment.deleteMany({ courseId: course._id }),
    VideoBatch.deleteMany({ courseId: course._id }),
    ShortScript.deleteMany({ courseId: course._id }),
    ShortAsset.updateMany(
      { courseId: course._id, status: { $ne: SHORT_ASSET_STATUSES.ARCHIVED } },
      [
        {
          $set: {
            statusBeforeArchive: '$status',
            status: SHORT_ASSET_STATUSES.ARCHIVED,
            archivedAt: now,
            archivedBy: user._id,
            archiveReason: 'course_deleted',
            courseSnapshot: { $literal: { courseId: course._id, title: course.title, teacherId: course.teacherId, status: course.status } },
          },
        },
      ],
    ),
    LineBindToken.deleteMany({ courseId: course._id }),
  ]);
  await clearLineScopeForCourse(course._id);
  const announcementsDeleted = await purgeCourseAnnouncements(course._id);
  const teacherQuestionsDeleted = await purgeCourseTeacherQuestions(course._id);
  const [quizzesDeleted, discussionsDeleted, notes] = await Promise.all([
    purgeCourseQuizzes(course._id),
    purgeCourseDiscussions(course._id),
    VideoNote.deleteMany({ courseId: course._id }),
  ]);
  await Course.deleteOne({ _id: course._id });
  return {
    id: String(course._id),
    deleted: true,
    videosDeleted: primaryVideos.length,
    segmentsDeleted,
    conversationsDeleted: conversationResult.deletedCount,
    messagesDeleted: messages.deletedCount,
    enrollmentsDeleted: enrollments.deletedCount,
    batchesDeleted: batches.deletedCount,
    shortScriptsDeleted: scripts.deletedCount,
    shortAssetsArchived: assets.modifiedCount,
    announcementsDeleted,
    teacherQuestionsDeleted,
    quizzesDeleted,
    discussionsDeleted,
    notesDeleted: notes.deletedCount,
  };
}

/** Duration used for coverage: the longest of the pipeline's and the player's numbers. */
function effectiveDuration(video, state, reported = 0) {
  return Math.max(Number(video.durationSec) || 0, Number(state?.durationSec) || 0, Number(reported) || 0);
}

/** What a student sees of one video's state: watched, how much was played, where to resume. */
function presentWatchState(video, state, watchedIds) {
  const duration = effectiveDuration(video, state);
  return {
    watched: watchedIds.has(String(video._id)),
    watchedPercent: state ? watchedPercent(state.coveredSec || 0, duration) : 0,
    resumeSec: state ? resumePoint(state.positionSec, duration) : null,
  };
}

async function getCourseVideos(user, courseId) {
  const course = await loadCourse(courseId);
  await assertCanAccessCourse(user, course);
  const student = isStudent(user);
  const videos = sortVideos(await collectScopedVideos(course, { onlyCompleted: student }));
  let watched = new Set();
  let states = new Map();
  if (student) {
    const enrollment = await findActiveEnrollment(user._id, course._id).lean();
    watched = new Set((enrollment?.watchedVideoIds || []).map(String));
    states = new Map((enrollment?.videoStates || []).map((s) => [String(s.videoId), s]));
  }
  return videos.map((video) => ({
    ...presentVideo(video, { courseId: course._id, forStudent: student }),
    ...(student ? presentWatchState(video, states.get(String(video._id)), watched) : {}),
  }));
}

async function loadScopedCompletedVideo(course, videoId) {
  const id = assertObjectId(videoId, 'videoId');
  const videos = await collectScopedVideos(course, { onlyCompleted: true });
  const video = videos.find((v) => sameId(v._id, id));
  if (!video) throw notFound('VIDEO_NOT_FOUND', '找不到影片');
  return { video, videos };
}

/** FR: opening a video is a learning event (video_open) for students. */
async function markVideoOpened(user, courseId, videoId) {
  const course = await loadCourse(courseId);
  await assertCanAccessCourse(user, course);
  const { video } = await loadScopedCompletedVideo(course, videoId);
  if (isStudent(user)) {
    await recordUsage({ userId: user._id, courseId: course._id, event: USAGE_EVENTS.VIDEO_OPEN, metadata: { videoId: String(video._id) } });
  }
  return { recorded: isStudent(user) };
}

/**
 * Applies one player report to the enrollment: merges the played stretches (capped by the
 * wall-clock budget since the last report), stores the resume position, and marks the video
 * watched once the played stretches cover 80 % of it. Two reports saving the same enrollment
 * at once make Mongoose raise a VersionError; the loser re-reads and applies again.
 */
async function applyWatchReport({ user, course, video, videos, body }) {
  const scope = new Set(videos.map((v) => String(v._id)));
  for (let attempt = 1; ; attempt += 1) {
    const enrollment = await findActiveEnrollment(user._id, course._id);
    if (!enrollment) throw forbidden('COURSE_ACCESS_DENIED', '沒有此課程的存取權限');
    const now = new Date();
    let state = enrollment.videoStates.find((s) => sameId(s.videoId, video._id));
    if (!state) {
      enrollment.videoStates.push({ videoId: video._id });
      state = enrollment.videoStates[enrollment.videoStates.length - 1];
    }
    const duration = effectiveDuration(video, state, body.durationSec);
    const stored = state.watchedRanges.map((r) => ({ start: r.start, end: r.end }));
    const { ranges } = addRanges(stored, normalizeRanges(body.ranges, duration), creditBudget(state.lastReportAt, now));
    state.watchedRanges = ranges;
    state.coveredSec = coveredSeconds(ranges);
    state.durationSec = duration || null;
    const position = Number(body.positionSec);
    if (Number.isFinite(position) && position >= 0) state.positionSec = Math.round(duration > 0 ? Math.min(position, duration) : position);
    state.lastReportAt = now;

    const alreadyWatched = enrollment.watchedVideoIds.some((id) => sameId(id, video._id));
    const newlyWatched = !alreadyWatched && duration > 0 && state.coveredSec >= duration * WATCHED_RATIO;
    if (newlyWatched) enrollment.watchedVideoIds.push(video._id);
    const watchedInScope = enrollment.watchedVideoIds.filter((id) => scope.has(String(id))).length;
    enrollment.progress = scope.size ? Math.round((watchedInScope / scope.size) * 100) : 0;
    try {
      await enrollment.save();
    } catch (error) {
      if (error?.name === 'VersionError' && attempt < 3) continue;
      throw error;
    }
    if (newlyWatched) await focus.recordLearning(user._id, CHECK_IN_REASONS.VIDEO);
    const watchedIds = new Set(enrollment.watchedVideoIds.map(String));
    return { progress: enrollment.progress, ...presentWatchState(video, state, watchedIds) };
  }
}

/**
 * Records a player report. Body: { watchedSec, positionSec, durationSec, ranges: [[start, end]] }.
 * watchedSec (wall-clock playing time) feeds the usage statistics; `ranges` decide "watched",
 * so jumping to the end, or the old `completed: true`, no longer counts as having watched.
 * Course progress = watched completed videos / all completed videos.
 */
async function markVideoWatched(user, courseId, videoId, body = {}) {
  const course = await loadCourse(courseId);
  await assertCanAccessCourse(user, course);
  const { video, videos } = await loadScopedCompletedVideo(course, videoId);
  if (!isStudent(user)) return { recorded: false, watched: false, progress: null, watchedPercent: null, resumeSec: null };
  const state = await applyWatchReport({ user, course, video, videos, body });
  // Only seconds the server can vouch for count as study time (see watchTime.service). Saved
  // after the progress, and a failure here only costs those seconds: the resume point and
  // 看完 above are already stored.
  let creditedSec = 0;
  try {
    ({ creditedSec } = await watchTime.creditWatch({
      userId: user._id,
      courseId: course._id,
      videoId: video._id,
      watchedSec: body.watchedSec,
      // Clipped to the video's known length, so a stretch past its end earns nothing.
      ranges: normalizeRanges(body.ranges, Number(video.durationSec) || 0).map((r) => [r.start, r.end]),
      stopped: body.stopped === true,
      focusMode: body.focusMode === true,
    }));
  } catch (error) {
    logger.warn('watch_credit_failed', { videoId: String(video._id), error: error.message });
  }
  return { recorded: creditedSec > 0, creditedSec, ...state };
}

/** Teacher/admin: lists videos they may mount into a course (their own courses' primary videos). */
async function listMountableVideos(user, courseId) {
  const course = await loadCourse(courseId);
  assertCanManageCourse(user, course);
  const ownCourses = isAdmin(user)
    ? await Course.find({ deletedAt: null, _id: { $ne: course._id } }).select('_id title').lean()
    : await Course.find({ deletedAt: null, teacherId: user._id, _id: { $ne: course._id } }).select('_id title').lean();
  const titleBy = new Map(ownCourses.map((c) => [String(c._id), c.title]));
  const mounted = new Set((course.videoIds || []).map(String));
  const videos = await Video.find({
    courseId: { $in: ownCourses.map((c) => c._id) },
    deletedAt: null,
    'processing.status': VIDEO_PROCESSING_STATUSES.COMPLETED,
  })
    .sort({ createdAt: -1 })
    .limit(300)
    .lean();
  return videos.map((video) => ({
    id: String(video._id),
    title: video.title,
    courseId: String(video.courseId),
    courseTitle: titleBy.get(String(video.courseId)) || '',
    mounted: mounted.has(String(video._id)),
  }));
}

/** The course's practice settings for its students: what to run code against. */
async function getCourseSandbox(user, courseId) {
  const course = await loadCourse(courseId);
  if (course.deletedAt) throw notFound('COURSE_NOT_FOUND', '找不到課程');
  await assertCanAccessCourse(user, course);
  const sandbox = course.sandbox || {};
  return {
    sqlEnabled: Boolean(sandbox.sqlEnabled),
    pythonEnabled: Boolean(sandbox.pythonEnabled),
    sqlSetup: sandbox.sqlEnabled ? sandbox.sqlSetup || '' : '',
    schema: sandbox.sqlEnabled ? sandbox.sqlSchema || [] : [],
  };
}

/** Runs a candidate setup script for the teacher without saving it: { tables } or 400. */
async function checkCourseSandbox(user, courseId, body = {}) {
  const course = await loadCourse(courseId);
  assertCanManageCourse(user, course);
  if (typeof body.sqlSetup !== 'string') throw badRequest('VALIDATION_ERROR', '請提供範例資料庫的 SQL');
  return inspectSetup(body.sqlSetup);
}

module.exports = {
  presentWatchState,
  presentCourse,
  getCourseSandbox,
  checkCourseSandbox,
  listCourses,
  createCourse,
  getCourse,
  updateCourse,
  deleteCourse,
  getCourseVideos,
  markVideoOpened,
  markVideoWatched,
  listMountableVideos,
  sortVideos,
};
