'use strict';

const express = require('express');
const { env } = require('../config/env');
const { ROLES } = require('../constants/enums');
const { authenticate } = require('../middleware/auth.middleware');
const { authorizeRoles } = require('../middleware/role.middleware');
const { verifyLineSignature } = require('../middleware/lineSignature.middleware');
const { requireProcessingSecret } = require('../middleware/internalProcessingAuth.middleware');
const { uploadSingleVideo, uploadOptionalSubtitle, uploadVideoBatch, uploadShortAsset } = require('../middleware/upload.middleware');
const { uploadAvatar, uploadFeedbackAttachments, uploadCsv } = require('../middleware/memoryUpload.middleware');
const { notFound } = require('../utils/appError');

const auth = require('../controllers/auth.controller');
const course = require('../controllers/course.controller');
const video = require('../controllers/video.controller');
const qa = require('../controllers/qa.controller');
const line = require('../controllers/line.controller');
const misc = require('../controllers/misc.controller');
const admin = require('../controllers/admin.controller');
const shorts = require('../controllers/shorts.controller');
const teacherQuestions = require('../controllers/teacherQuestion.controller');
const learning = require('../controllers/learning.controller');
const study = require('../controllers/study.controller');

const { ADMIN, TEACHER, STUDENT } = ROLES;
const staff = authorizeRoles(TEACHER, ADMIN);
const adminOnly = authorizeRoles(ADMIN);
const studentOnly = authorizeRoles(STUDENT);

/** The script workflow is hidden (404) unless SHORT_SCRIPT_AUTOMATION_ENABLED=true. */
function requireShortScripts(req, res, next) {
  if (!env.shortScript.automationEnabled) return next(notFound('NOT_FOUND', `找不到路徑 ${req.method} ${req.path}`));
  return next();
}

const router = express.Router();

/* ---------------------------------------------------------------- public */
router.get('/health', misc.health);
router.get('/config/public', misc.publicConfig);

/* ---------------------------------------------------------------- auth (FR-01..FR-04) */
router.post('/auth/register', auth.register);
router.post('/auth/login', auth.login);
router.post('/auth/admin/login', auth.adminLogin);
router.post('/auth/password-reset/request', auth.requestPasswordReset);
router.post('/auth/password-reset/confirm', auth.confirmPasswordReset);
router.post('/auth/logout', authenticate, auth.logout);
router.post('/auth/logout-all', authenticate, auth.logoutAll);
router.get('/auth/me', authenticate, auth.me);
router.patch('/auth/me', authenticate, auth.updateMe);
router.post('/auth/change-password', authenticate, auth.changePassword);
router.put('/auth/me/avatar', authenticate, uploadAvatar, auth.uploadAvatar);
router.get('/auth/me/avatar', authenticate, auth.getAvatar);

/* ---------------------------------------------------------------- LINE (UC-06) */
router.get('/line/webhook', line.webhookProbe);
router.post('/line/webhook', verifyLineSignature, line.webhook);
router.post('/line/bind-token', authenticate, studentOnly, line.bindToken);
router.get('/line/status', authenticate, studentOnly, line.status);
router.delete('/line/binding', authenticate, studentOnly, line.unbind);
router.put('/line/active-course', authenticate, studentOnly, line.setActiveCourse);
router.post('/line/simulator', authenticate, studentOnly, line.simulate);

/* ---------------------------------------------------------------- Pipeline webhooks */
router.post('/internal/videos/:videoId/processing/start', requireProcessingSecret, video.processingStart);
router.post('/internal/videos/:videoId/processing/complete', requireProcessingSecret, video.processingComplete);
router.post('/internal/videos/:videoId/processing/fail', requireProcessingSecret, video.processingFail);

/* ---------------------------------------------------------------- media streams (token in query) */
router.get('/videos/:videoId/stream', video.stream);
router.get('/shorts/:assetId/stream', shorts.stream);

/* ---------------------------------------------------------------- everything below needs a login */
router.use(authenticate);

/* courses (UC-02, FR-05..FR-08) */
router.get('/courses', course.list);
router.post('/courses', staff, course.create);
router.post('/courses/join', studentOnly, course.join);
router.get('/courses/:courseId', course.get);
router.patch('/courses/:courseId', staff, course.update);
router.delete('/courses/:courseId', staff, course.remove);
router.get('/courses/:courseId/sandbox', course.sandbox);
router.post('/courses/:courseId/sandbox/check', staff, course.checkSandbox);

router.get('/courses/:courseId/videos', course.listVideos);
router.post('/courses/:courseId/videos', staff, uploadSingleVideo, course.uploadVideo);
router.post('/courses/:courseId/videos/link', staff, uploadOptionalSubtitle, course.linkVideo);
router.get('/courses/:courseId/videos/mountable', staff, course.mountableVideos);
router.post('/courses/:courseId/videos/:videoId/attach', staff, course.attachVideo);
router.delete('/courses/:courseId/videos/:videoId/attach', staff, course.detachVideo);
router.post('/courses/:courseId/videos/:videoId/open', course.videoOpened);
router.post('/courses/:courseId/videos/:videoId/progress', course.videoProgress);

router.post('/courses/:courseId/video-batches', staff, uploadVideoBatch, course.createBatch);
router.get('/courses/:courseId/video-batches', staff, course.listBatches);

router.get('/courses/:courseId/enrollments', staff, course.listEnrollments);
router.post('/courses/:courseId/enrollments', staff, course.assignStudent);
router.post('/courses/:courseId/enrollments/import', staff, uploadCsv, course.importStudents);
router.delete('/courses/:courseId/enrollments/:studentId', staff, course.revokeStudent);
router.post('/courses/:courseId/join-code', staff, course.regenerateJoinCode);
router.delete('/courses/:courseId/join-code', staff, course.disableJoinCode);

router.get('/courses/:courseId/common-questions', course.listCommonQuestions);
router.get('/courses/:courseId/faqs', staff, course.listFaqs);
router.post('/courses/:courseId/faqs', staff, course.createFaq);
router.delete('/courses/:courseId/faqs', staff, course.clearFaqs);
router.patch('/courses/:courseId/faqs/:faqId', staff, course.updateFaq);
router.delete('/courses/:courseId/faqs/:faqId', staff, course.deleteFaq);
router.get('/courses/:courseId/teacher-questions', staff, teacherQuestions.listCourse);
router.get('/courses/:courseId/answer-ratings', staff, course.listRatings);

router.get('/courses/:courseId/announcements', course.listAnnouncements);
router.post('/courses/:courseId/announcements', staff, course.createAnnouncement);
router.delete('/courses/:courseId/announcements/:announcementId', staff, course.deleteAnnouncement);

router.get('/courses/:courseId/exports/questions', staff, course.exportQuestions);
router.get('/courses/:courseId/exports/students', staff, course.exportStudents);

router.get('/courses/:courseId/conversations', course.listConversations);
router.post('/courses/:courseId/conversations', course.createConversation);

router.get('/courses/:courseId/short-scripts/topics', staff, requireShortScripts, shorts.topics);
router.get('/courses/:courseId/short-scripts', staff, requireShortScripts, shorts.listScripts);
router.post('/courses/:courseId/short-scripts', staff, requireShortScripts, shorts.createScript);
router.get('/courses/:courseId/shorts', staff, shorts.listAssets);
router.post('/courses/:courseId/shorts', staff, uploadShortAsset, shorts.createAsset);

/* batches & videos (UC-03) */
router.get('/video-batches/:batchId', staff, video.getBatch);
router.post('/video-batches/:batchId/retry', staff, video.retryBatch);

router.get('/videos/:videoId', video.get);
router.patch('/videos/:videoId', staff, video.update);
router.put('/videos/:videoId/file', staff, uploadSingleVideo, video.restoreFile);
router.delete('/videos/:videoId', staff, video.remove);
router.get('/videos/:videoId/transcript', video.transcript);
router.post('/videos/:videoId/transcript/replace', staff, video.replaceInTranscript);
router.patch('/videos/:videoId/transcript/:segmentId', staff, video.updateSegment);
router.get('/videos/:videoId/processing', staff, video.processingStatus);
router.post('/videos/:videoId/processing/retry', staff, video.retryProcessing);
router.post('/videos/:videoId/youtube/retry', staff, video.retryYoutube);
router.post('/videos/:videoId/media-token', video.mediaToken);

/* QA & conversations (UC-04, UC-05) */
router.post('/qa/ask', qa.ask);
router.get('/qa/quota', qa.quota);
router.get('/qa/history', qa.history);
router.get('/conversations/:conversationId/messages', qa.listMessages);
router.post('/conversations/:conversationId/messages', qa.sendMessage);
router.post('/conversations/:conversationId/messages/:messageId/retry', qa.retryMessage);
router.put('/conversations/:conversationId/messages/:messageId/rating', qa.rateMessage);
router.patch('/conversations/:conversationId', qa.renameConversation);
router.delete('/conversations/:conversationId', qa.deleteConversation);

/* "問老師": students forward a question, the teacher replies */
router.post('/teacher-questions', teacherQuestions.create);
router.get('/teacher-questions/mine', teacherQuestions.mine);
router.post('/teacher-questions/:teacherQuestionId/answer', staff, teacherQuestions.answer);
router.post('/teacher-questions/:teacherQuestionId/close', staff, teacherQuestions.close);

/* quizzes: teachers write and publish, students answer */
router.get('/courses/:courseId/quizzes', learning.listQuizzes);
router.post('/courses/:courseId/quizzes', staff, learning.createQuiz);
router.post('/courses/:courseId/quizzes/generate', staff, learning.generateQuiz);
router.get('/quizzes', studentOnly, learning.listMyQuizzes);
router.get('/quizzes/:quizId', learning.getQuiz);
router.patch('/quizzes/:quizId', staff, learning.updateQuiz);
router.delete('/quizzes/:quizId', staff, learning.deleteQuiz);
router.post('/quizzes/:quizId/publish', staff, learning.publishQuiz);
router.post('/quizzes/:quizId/close', staff, learning.closeQuiz);
router.post('/quizzes/:quizId/attempts', learning.submitQuiz);
router.get('/quizzes/:quizId/results', staff, learning.quizResults);

/* notes at lecture moments (private to their author) */
router.get('/courses/:courseId/notes', learning.listNotes);
router.post('/courses/:courseId/notes', learning.createNote);
router.patch('/notes/:noteId', learning.updateNote);
router.delete('/notes/:noteId', learning.deleteNote);

/* lecture chapters and key points */
router.get('/videos/:videoId/outline', learning.getOutline);
router.put('/videos/:videoId/outline', staff, learning.updateOutline);
router.post('/videos/:videoId/outline/regenerate', staff, learning.regenerateOutline);

/* discussion board */
router.get('/courses/:courseId/discussions', learning.listThreads);
router.post('/courses/:courseId/discussions', learning.createThread);
router.get('/discussions/:threadId', learning.getThread);
router.delete('/discussions/:threadId', learning.deleteThread);
router.put('/discussions/:threadId/pin', staff, learning.pinThread);
router.post('/discussions/:threadId/replies', learning.createReply);
router.delete('/discussions/:threadId/replies/:replyId', learning.deleteReply);

/* focus timer / check-in */
const focus = require('../controllers/focus.controller');
router.get('/focus', studentOnly, focus.overview);
router.post('/focus/start', studentOnly, focus.start);
router.post('/focus/finish', studentOnly, focus.finish);
router.put('/focus/nag', studentOnly, focus.setNag);
router.get('/focus/mode', studentOnly, focus.getFocusMode);
router.put('/focus/mode', studentOnly, focus.setFocusMode);

/* study planner, weekly quizzes and friends (students only) */
router.get('/study-goals', studentOnly, study.listGoals);
router.post('/study-goals', studentOnly, study.createGoal);
router.post('/study-goals/carry-over', studentOnly, study.carryOverGoals);
router.patch('/study-goals/:goalId', studentOnly, study.updateGoal);
router.delete('/study-goals/:goalId', studentOnly, study.deleteGoal);

router.get('/weekly-quizzes', studentOnly, study.listQuizzes);
router.post('/weekly-quizzes/generate', studentOnly, study.generateQuiz);
router.get('/weekly-quizzes/:quizId', studentOnly, study.getQuiz);
router.post('/weekly-quizzes/:quizId/attempts', studentOnly, study.submitQuiz);

router.get('/friends/code', studentOnly, study.myCode);
router.get('/friends', studentOnly, study.listFriends);
router.get('/friends/leaderboard', studentOnly, study.leaderboard);
router.get('/watch-history', studentOnly, study.watchHistory);
router.post('/friends/requests', studentOnly, study.sendRequest);
router.post('/friends/requests/:requestId/accept', studentOnly, study.acceptRequest);
router.delete('/friends/requests/:requestId', studentOnly, study.dropRequest);
router.delete('/friends/:friendshipId', studentOnly, study.removeFriend);

/* notifications */
router.get('/notifications', misc.listNotifications);
router.post('/notifications/read-all', misc.markAllRead);
router.post('/notifications/:notificationId/read', misc.markRead);

/* stats (UC-07) */
router.get('/stats/student', studentOnly, misc.studentStats);
router.get('/stats/teacher', staff, misc.teacherStats);

/* short scripts & short assets (UC-08, UC-09) */
router.get('/short-scripts/:scriptId', staff, requireShortScripts, shorts.getScript);
router.post('/short-scripts/:scriptId/generate', staff, requireShortScripts, shorts.generate);
router.post('/short-scripts/:scriptId/review', staff, requireShortScripts, shorts.reviewScript);
router.post('/short-scripts/:scriptId/dismiss', staff, requireShortScripts, shorts.dismiss);
router.post('/short-scripts/:scriptId/restore', staff, requireShortScripts, shorts.restore);
router.post('/short-scripts/:scriptId/voiceover', staff, requireShortScripts, shorts.voiceover);

router.get('/shorts/wall', shorts.wall);
router.get('/youtube/shorts', shorts.wall);
router.get('/shorts/:assetId', staff, shorts.getAsset);
router.put('/shorts/:assetId/file', staff, uploadShortAsset, shorts.replaceFile);
router.post('/shorts/:assetId/review', staff, shorts.reviewAsset);
router.post('/shorts/:assetId/publish', staff, shorts.publish);
router.post('/shorts/:assetId/archive', staff, shorts.archive);
router.post('/shorts/:assetId/unarchive', staff, shorts.unarchive);
router.post('/shorts/:assetId/media-token', shorts.mediaToken);

/* feedback */
router.post('/feedback', uploadFeedbackAttachments, misc.createFeedback);
router.get('/feedback/mine', misc.myFeedback);
router.get('/feedback/attachments/:attachmentId', misc.feedbackAttachment);

/* admin console (FR-20..FR-23) */
router.get('/admin/stats', adminOnly, admin.stats);
router.get('/admin/users', adminOnly, admin.listUsers);
router.post('/admin/users', adminOnly, admin.createUser);
router.patch('/admin/users/:userId', adminOnly, admin.updateUser);
router.get('/admin/videos', adminOnly, admin.listVideos);
router.get('/admin/events', adminOnly, admin.listEvents);
router.get('/admin/questions', adminOnly, admin.listQuestions);
router.get('/admin/questions/export', adminOnly, admin.exportQuestions);
router.get('/admin/system-status', adminOnly, admin.systemStatus);
router.post('/admin/notifications', adminOnly, admin.broadcast);
router.get('/admin/feedback', adminOnly, admin.listFeedback);
router.patch('/admin/feedback/:feedbackId', adminOnly, admin.updateFeedback);
router.post('/admin/shorts/sync', adminOnly, admin.syncShorts);

/** [{ method, path }] of every registered route, for the OpenAPI coverage test. */
function listRoutes() {
  return router.stack
    .filter((layer) => layer.route)
    .flatMap((layer) => Object.keys(layer.route.methods).map((method) => ({ method: method.toUpperCase(), path: `/api${layer.route.path}` })));
}

module.exports = { router, listRoutes };
