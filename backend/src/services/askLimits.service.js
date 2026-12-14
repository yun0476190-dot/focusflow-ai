'use strict';

const Question = require('../models/question.model');
const UsageLog = require('../models/usageLog.model');
const { env } = require('../config/env');
const { QUESTION_STATUSES, USAGE_EVENTS, ROLES, ANSWER_SOURCES } = require('../constants/enums');
const { tooMany } = require('../utils/appError');
const { startOfTaipeiDay, startOfTaipeiMonth } = require('../utils/time');

/**
 * Daily limit per student: dailyAskLimitOverride null -> QA_DAILY_LIMIT, -1 -> unlimited,
 * n >= 0 -> n. Teachers and admins are not limited (they test their own courses).
 */
function resolveDailyLimit(user) {
  if (!user || user.role !== ROLES.STUDENT) return -1;
  const override = user.dailyAskLimitOverride;
  if (override === null || override === undefined) return env.qa.dailyLimit;
  return Number(override);
}

/**
 * Questions asked today (Taipei), web and LINE merged. Failed questions do not count, and
 * neither do teacher-certified answers: no model was asked.
 */
function countTodayQuestions(userId, now = new Date()) {
  return Question.countDocuments({
    userId,
    askedAt: { $gte: startOfTaipeiDay(now) },
    status: { $ne: QUESTION_STATUSES.FAILED },
    answerSource: { $ne: ANSWER_SOURCES.TEACHER },
  });
}

function nextResetAt(now = new Date()) {
  return new Date(startOfTaipeiDay(now).getTime() + 24 * 60 * 60 * 1000);
}

async function getAskQuota(user, now = new Date()) {
  const limit = resolveDailyLimit(user);
  const used = await countTodayQuestions(user._id, now);
  const unlimited = limit < 0;
  return {
    limit: unlimited ? null : limit,
    used,
    remaining: unlimited ? null : Math.max(0, limit - used),
    unlimited,
    resetAt: nextResetAt(now).toISOString(),
  };
}

const quotaExhausted = (quota) => !quota.unlimited && quota.used >= quota.limit;

/**
 * Throws DAILY_ASK_LIMIT_REACHED (details: the quota). suggest() may add
 * details.relatedFaqs: teacher answers to similar questions, which stay free.
 */
async function assertWithinDailyLimit(user, suggest = null) {
  const quota = await getAskQuota(user);
  if (quotaExhausted(quota)) {
    const relatedFaqs = suggest ? await suggest() : [];
    throw tooMany(
      'DAILY_ASK_LIMIT_REACHED',
      `今天的 AI 提問次數已用完（每日 ${quota.limit} 次），明天再來問吧！老師認證的常見問題不扣次數，可以到課程頁的「常見問題」查；急著問的話，也可以用「問老師」直接問老師。`,
      relatedFaqs.length ? { ...quota, relatedFaqs } : quota,
    );
  }
  return quota;
}

async function sumMonthlyTokens(match) {
  const [row] = await UsageLog.aggregate([
    { $match: { event: { $in: [USAGE_EVENTS.ASK, USAGE_EVENTS.WEEKLY_QUIZ_GENERATE] }, timestamp: { $gte: startOfTaipeiMonth() }, ...match } },
    { $group: { _id: null, total: { $sum: { $ifNull: ['$metadata.totalTokens', 0] } } } },
  ]);
  return row ? row.total : 0;
}

/**
 * Monthly token budget (FR cost control). Checked before any paid model call; 0 disables a
 * limit. Only model-generated answers consume tokens, cache hits and template answers are free.
 */
async function assertWithinTokenBudget(user) {
  const globalLimit = env.qa.monthlyTokenLimitGlobal;
  const userLimit = env.qa.monthlyTokenLimitPerUser;
  if (globalLimit > 0) {
    const used = await sumMonthlyTokens({});
    if (used >= globalLimit) {
      throw tooMany('MONTHLY_TOKEN_QUOTA_EXCEEDED', '本月 AI 問答額度已用完，請聯繫管理員', { used, limit: globalLimit });
    }
  }
  if (userLimit > 0 && user.role === ROLES.STUDENT) {
    const used = await sumMonthlyTokens({ userId: user._id });
    if (used >= userLimit) {
      throw tooMany('USER_MONTHLY_TOKEN_QUOTA_EXCEEDED', '你本月的 AI 問答額度已用完', { used, limit: userLimit });
    }
  }
}

async function monthlyTokenSummary() {
  return {
    used: await sumMonthlyTokens({}),
    limit: env.qa.monthlyTokenLimitGlobal,
    perUserLimit: env.qa.monthlyTokenLimitPerUser,
    since: startOfTaipeiMonth().toISOString(),
  };
}

module.exports = {
  resolveDailyLimit,
  countTodayQuestions,
  getAskQuota,
  quotaExhausted,
  assertWithinDailyLimit,
  assertWithinTokenBudget,
  monthlyTokenSummary,
  nextResetAt,
};
