'use strict';

const asyncHandler = require('../utils/asyncHandler');
const { sendSuccess } = require('../utils/apiResponse');
const { badRequest } = require('../utils/appError');
const courseService = require('../services/course.service');
const enrollmentService = require('../services/enrollment.service');
const videoService = require('../services/video.service');
const batchService = require('../services/videoBatch.service');
const faqCache = require('../services/faqCache.service');
const conversationService = require('../services/conversation.service');
const answerRatings = require('../services/answerRating.service');
const announcements = require('../services/announcement.service');
const exportService = require('../services/export.service');
const { sendCsv } = require('../utils/csv');

module.exports = {
  list: asyncHandler(async (req, res) => {
    sendSuccess(res, await courseService.listCourses(req.user, req.query));
  }),
  create: asyncHandler(async (req, res) => {
    sendSuccess(res, await courseService.createCourse(req.user, req.body || {}), 201);
  }),
  get: asyncHandler(async (req, res) => {
    sendSuccess(res, await courseService.getCourse(req.user, req.params.courseId));
  }),
  update: asyncHandler(async (req, res) => {
    sendSuccess(res, await courseService.updateCourse(req.user, req.params.courseId, req.body || {}));
  }),
  remove: asyncHandler(async (req, res) => {
    sendSuccess(res, await courseService.deleteCourse(req.user, req.params.courseId));
  }),
  sandbox: asyncHandler(async (req, res) => {
    sendSuccess(res, await courseService.getCourseSandbox(req.user, req.params.courseId));
  }),
  checkSandbox: asyncHandler(async (req, res) => {
    sendSuccess(res, await courseService.checkCourseSandbox(req.user, req.params.courseId, req.body || {}));
  }),

  /* videos */
  listVideos: asyncHandler(async (req, res) => {
    sendSuccess(res, await courseService.getCourseVideos(req.user, req.params.courseId));
  }),
  uploadVideo: asyncHandler(async (req, res) => {
    sendSuccess(res, await videoService.createUploadedVideo(req.user, req.params.courseId, req.file, req.body || {}, req.subtitleFile), 201);
  }),
  linkVideo: asyncHandler(async (req, res) => {
    sendSuccess(res, await videoService.createLinkedVideo(req.user, req.params.courseId, req.body || {}, req.subtitleFile), 201);
  }),
  mountableVideos: asyncHandler(async (req, res) => {
    sendSuccess(res, await courseService.listMountableVideos(req.user, req.params.courseId));
  }),
  attachVideo: asyncHandler(async (req, res) => {
    sendSuccess(res, await videoService.attachVideo(req.user, req.params.courseId, req.params.videoId), 201);
  }),
  detachVideo: asyncHandler(async (req, res) => {
    sendSuccess(res, await videoService.detachVideo(req.user, req.params.courseId, req.params.videoId));
  }),
  videoOpened: asyncHandler(async (req, res) => {
    sendSuccess(res, await courseService.markVideoOpened(req.user, req.params.courseId, req.params.videoId));
  }),
  videoProgress: asyncHandler(async (req, res) => {
    sendSuccess(res, await courseService.markVideoWatched(req.user, req.params.courseId, req.params.videoId, req.body || {}));
  }),

  /* batches */
  createBatch: asyncHandler(async (req, res) => {
    sendSuccess(res, await batchService.createBatch(req.user, req.params.courseId, req.files, req.body || {}), 201);
  }),
  listBatches: asyncHandler(async (req, res) => {
    sendSuccess(res, await batchService.listCourseBatches(req.user, req.params.courseId, req.query));
  }),

  /* enrollments */
  listEnrollments: asyncHandler(async (req, res) => {
    sendSuccess(res, await enrollmentService.listEnrollments(req.user, req.params.courseId));
  }),
  assignStudent: asyncHandler(async (req, res) => {
    sendSuccess(res, await enrollmentService.assignStudent(req.user, req.params.courseId, (req.body || {}).email), 201);
  }),
  revokeStudent: asyncHandler(async (req, res) => {
    sendSuccess(res, await enrollmentService.revokeStudent(req.user, req.params.courseId, req.params.studentId));
  }),
  importStudents: asyncHandler(async (req, res) => {
    let csvText = req.body?.csvText;
    if (req.file) csvText = req.file.buffer.toString('utf8');
    const rows = Array.isArray(req.body?.rows) ? req.body.rows : undefined;
    if (!csvText && !rows) throw badRequest('VALIDATION_ERROR', '請上傳 CSV 檔或提供名單資料');
    sendSuccess(res, await enrollmentService.importStudents(req.user, req.params.courseId, { csvText, rows }));
  }),

  /* FAQ cache */
  listCommonQuestions: asyncHandler(async (req, res) => {
    sendSuccess(res, await faqCache.listCommonQuestions(req.user, req.params.courseId, { q: req.query.q }));
  }),
  listFaqs: asyncHandler(async (req, res) => {
    sendSuccess(res, await faqCache.listCourseFaqs(req.user, req.params.courseId));
  }),
  clearFaqs: asyncHandler(async (req, res) => {
    sendSuccess(res, await faqCache.clearCourseFaqsByUser(req.user, req.params.courseId));
  }),
  createFaq: asyncHandler(async (req, res) => {
    sendSuccess(res, await faqCache.createCertifiedFaq(req.user, req.params.courseId, req.body || {}), 201);
  }),
  updateFaq: asyncHandler(async (req, res) => {
    sendSuccess(res, await faqCache.updateCourseFaq(req.user, req.params.courseId, req.params.faqId, req.body || {}));
  }),
  deleteFaq: asyncHandler(async (req, res) => {
    sendSuccess(res, await faqCache.deleteCourseFaq(req.user, req.params.courseId, req.params.faqId));
  }),

  /* answer ratings (👍 / 👎 from students) */
  listRatings: asyncHandler(async (req, res) => {
    sendSuccess(res, await answerRatings.listCourseRatings(req.user, req.params.courseId, req.query));
  }),

  /* announcements */
  listAnnouncements: asyncHandler(async (req, res) => {
    sendSuccess(res, await announcements.listAnnouncements(req.user, req.params.courseId));
  }),
  createAnnouncement: asyncHandler(async (req, res) => {
    sendSuccess(res, await announcements.createAnnouncement(req.user, req.params.courseId, req.body || {}), 201);
  }),
  deleteAnnouncement: asyncHandler(async (req, res) => {
    sendSuccess(res, await announcements.deleteAnnouncement(req.user, req.params.courseId, req.params.announcementId));
  }),

  /* invite code */
  regenerateJoinCode: asyncHandler(async (req, res) => {
    sendSuccess(res, await enrollmentService.regenerateJoinCode(req.user, req.params.courseId));
  }),
  disableJoinCode: asyncHandler(async (req, res) => {
    sendSuccess(res, await enrollmentService.disableJoinCode(req.user, req.params.courseId));
  }),
  join: asyncHandler(async (req, res) => {
    sendSuccess(res, await enrollmentService.joinByCode(req.user, (req.body || {}).code));
  }),

  /* CSV exports */
  exportQuestions: asyncHandler(async (req, res) => {
    const { filename, csv } = await exportService.exportCourseQuestions(req.user, req.params.courseId);
    sendCsv(res, filename, csv);
  }),
  exportStudents: asyncHandler(async (req, res) => {
    const { filename, csv } = await exportService.exportCourseStudents(req.user, req.params.courseId);
    sendCsv(res, filename, csv);
  }),

  /* conversations */
  listConversations: asyncHandler(async (req, res) => {
    sendSuccess(res, await conversationService.listConversations(req.user, req.params.courseId));
  }),
  createConversation: asyncHandler(async (req, res) => {
    sendSuccess(res, await conversationService.createConversation(req.user, req.params.courseId, req.body || {}), 201);
  }),
};
