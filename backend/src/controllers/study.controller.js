'use strict';

const asyncHandler = require('../utils/asyncHandler');
const { sendSuccess } = require('../utils/apiResponse');
const goals = require('../services/studyGoal.service');
const quizzes = require('../services/weeklyQuiz.service');
const friends = require('../services/friend.service');
const watchTime = require('../services/watchTime.service');
const history = require('../services/watchHistory.service');

module.exports = {
  /* daily study goals */
  listGoals: asyncHandler(async (req, res) => sendSuccess(res, await goals.listGoals(req.user, req.query))),
  createGoal: asyncHandler(async (req, res) => sendSuccess(res, await goals.createGoal(req.user, req.body || {}), 201)),
  updateGoal: asyncHandler(async (req, res) => sendSuccess(res, await goals.updateGoal(req.user, req.params.goalId, req.body || {}))),
  deleteGoal: asyncHandler(async (req, res) => sendSuccess(res, await goals.deleteGoal(req.user, req.params.goalId))),
  carryOverGoals: asyncHandler(async (req, res) => sendSuccess(res, await goals.carryOver(req.user, req.body || {}))),

  /* weekly quizzes */
  listQuizzes: asyncHandler(async (req, res) => sendSuccess(res, await quizzes.listQuizzes(req.user))),
  generateQuiz: asyncHandler(async (req, res) => {
    const result = await quizzes.generateQuiz(req.user, req.body || {});
    sendSuccess(res, result, result.created ? 201 : 200);
  }),
  getQuiz: asyncHandler(async (req, res) => sendSuccess(res, await quizzes.getQuiz(req.user, req.params.quizId))),
  submitQuiz: asyncHandler(async (req, res) => sendSuccess(res, await quizzes.submitAttempt(req.user, req.params.quizId, req.body || {}))),

  /* friends */
  myCode: asyncHandler(async (req, res) => sendSuccess(res, await friends.getMyCode(req.user))),
  listFriends: asyncHandler(async (req, res) => sendSuccess(res, await friends.listFriends(req.user))),
  sendRequest: asyncHandler(async (req, res) => sendSuccess(res, await friends.sendRequest(req.user, req.body || {}), 201)),
  acceptRequest: asyncHandler(async (req, res) => sendSuccess(res, await friends.acceptRequest(req.user, req.params.requestId))),
  dropRequest: asyncHandler(async (req, res) => sendSuccess(res, await friends.dropRequest(req.user, req.params.requestId))),
  leaderboard: asyncHandler(async (req, res) => sendSuccess(res, await watchTime.leaderboard(req.user, req.query || {}))),

  /* watch history */
  watchHistory: asyncHandler(async (req, res) => sendSuccess(res, await history.watchHistory(req.user))),
  removeFriend: asyncHandler(async (req, res) => sendSuccess(res, await friends.removeFriend(req.user, req.params.friendshipId))),
};
