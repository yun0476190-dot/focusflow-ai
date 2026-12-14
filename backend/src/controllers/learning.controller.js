'use strict';

/** Quizzes, notes, lecture outlines and the discussion board. */
const asyncHandler = require('../utils/asyncHandler');
const { sendSuccess } = require('../utils/apiResponse');
const quizzes = require('../services/quiz.service');
const notes = require('../services/note.service');
const outlines = require('../services/videoOutline.service');
const discussions = require('../services/discussion.service');

const handle = (fn, status = 200) => asyncHandler(async (req, res) => sendSuccess(res, await fn(req), status));

module.exports = {
  /* quizzes */
  listQuizzes: handle((req) => quizzes.listQuizzes(req.user, req.params.courseId)),
  listMyQuizzes: handle((req) => quizzes.listMyQuizzes(req.user)),
  createQuiz: handle((req) => quizzes.createQuiz(req.user, req.params.courseId, req.body || {}), 201),
  generateQuiz: handle((req) => quizzes.generateQuiz(req.user, req.params.courseId, req.body || {}), 201),
  getQuiz: handle((req) => quizzes.getQuiz(req.user, req.params.quizId)),
  updateQuiz: handle((req) => quizzes.updateQuiz(req.user, req.params.quizId, req.body || {})),
  deleteQuiz: handle((req) => quizzes.deleteQuiz(req.user, req.params.quizId)),
  publishQuiz: handle((req) => quizzes.publishQuiz(req.user, req.params.quizId)),
  closeQuiz: handle((req) => quizzes.closeQuiz(req.user, req.params.quizId)),
  submitQuiz: handle((req) => quizzes.submitAttempt(req.user, req.params.quizId, req.body || {}), 201),
  quizResults: handle((req) => quizzes.quizResults(req.user, req.params.quizId)),

  /* notes */
  listNotes: handle((req) => notes.listNotes(req.user, req.params.courseId, req.query)),
  createNote: handle((req) => notes.createNote(req.user, req.params.courseId, req.body || {}), 201),
  updateNote: handle((req) => notes.updateNote(req.user, req.params.noteId, req.body || {})),
  deleteNote: handle((req) => notes.deleteNote(req.user, req.params.noteId)),

  /* lecture outline */
  getOutline: handle((req) => outlines.getOutline(req.user, req.params.videoId)),
  updateOutline: handle((req) => outlines.updateOutline(req.user, req.params.videoId, req.body || {})),
  regenerateOutline: handle((req) => outlines.regenerateOutline(req.user, req.params.videoId)),

  /* discussion board */
  listThreads: handle((req) => discussions.listThreads(req.user, req.params.courseId, req.query)),
  createThread: handle((req) => discussions.createThread(req.user, req.params.courseId, req.body || {}), 201),
  getThread: handle((req) => discussions.getThread(req.user, req.params.threadId)),
  deleteThread: handle((req) => discussions.deleteThread(req.user, req.params.threadId)),
  pinThread: handle((req) => discussions.pinThread(req.user, req.params.threadId, req.body || {})),
  createReply: handle((req) => discussions.createReply(req.user, req.params.threadId, req.body || {}), 201),
  deleteReply: handle((req) => discussions.deleteReply(req.user, req.params.threadId, req.params.replyId)),
};
