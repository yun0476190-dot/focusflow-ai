'use strict';

const asyncHandler = require('../utils/asyncHandler');
const { sendSuccess } = require('../utils/apiResponse');
const teacherQuestions = require('../services/teacherQuestion.service');

module.exports = {
  create: asyncHandler(async (req, res) => {
    sendSuccess(res, await teacherQuestions.askTeacher(req.user, req.body || {}), 201);
  }),
  mine: asyncHandler(async (req, res) => {
    sendSuccess(res, await teacherQuestions.listMine(req.user, req.query));
  }),
  listCourse: asyncHandler(async (req, res) => {
    sendSuccess(res, await teacherQuestions.listCourse(req.user, req.params.courseId, req.query));
  }),
  answer: asyncHandler(async (req, res) => {
    sendSuccess(res, await teacherQuestions.answer(req.user, req.params.teacherQuestionId, req.body || {}));
  }),
  close: asyncHandler(async (req, res) => {
    sendSuccess(res, await teacherQuestions.close(req.user, req.params.teacherQuestionId));
  }),
};
