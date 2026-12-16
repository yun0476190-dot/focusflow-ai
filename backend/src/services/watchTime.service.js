'use strict';

/**
 * Effective study time: seconds a student really spent playing a course video.
 *
 * The player reports every 15 s while playing and at once when it pauses, ends, the tab is
 * hidden, or the page is left (lib/watchTracker.js stops its clock in all those cases, so
 * opening the site, logging in or leaving a video paused adds nothing). The server does not
 * take the claimed seconds on trust; a report is credited at most:
 *   - the wall-clock time since this student's previous credit, on any video or tab
 *     (WatchClock), so two tabs or two videos at once never earn more than real time;
 *   - what the media actually advanced (the played ranges), allowing playback down to 0.25x,
 *     so a frozen or never-started player earns nothing;
 *   - MAX_REPORT_SEC, so one report cannot carry a long offline stretch.
 * Credited seconds go to a WatchSession (start/end per stretch of playback) and to the usage
 * log, which the leaderboard and the friends page sum up.
 */
const mongoose = require('mongoose');
const WatchSession = require('../models/watchSession.model');
const WatchClock = require('../models/watchClock.model');
const UsageLog = require('../models/usageLog.model');
const Friendship = require('../models/friendship.model');
const User = require('../models/user.model');
const { USAGE_EVENTS, FRIENDSHIP_STATUSES } = require('../constants/enums');
const { badRequest } = require('../utils/appError');
const { taipeiDateKey, taipeiWeekStartKey, startOfTaipeiDateKey } = require('../utils/time');

const MAX_REPORT_SEC = 300;
const MIN_PLAYBACK_RATE = 0.25;
const CLOCK_TOLERANCE_SEC = 1;
// A session not heard from for this long was left without a final report (crash, lost network).
const SESSION_IDLE_MS = 90 * 1000;
// A pause this short (buffering, a quick seek) continues the same session instead of a new one.
const SESSION_REJOIN_MS = 30 * 1000;

function playedMediaSec(ranges) {
  if (!Array.isArray(ranges)) return 0;
  let total = 0;
  for (const range of ranges) {
    if (!Array.isArray(range) || range.length !== 2) continue;
    const [start, end] = range.map(Number);
    if (Number.isFinite(start) && Number.isFinite(end) && end > start && start >= 0) total += end - start;
  }
  return total;
}

/** Moves the student's clock forward and returns the seconds it allowed (compare-and-set). */
async function takeClockBudget(userId, wanted, now) {
  if (wanted <= 0) return 0;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const clock = await WatchClock.findOne({ userId }).lean();
    const last = clock?.lastCreditAt || null;
    const budget = last ? (now.getTime() - last.getTime()) / 1000 + CLOCK_TOLERANCE_SEC : Infinity;
    const credit = Math.floor(Math.max(0, Math.min(wanted, budget)));
    if (credit <= 0) return 0;
    if (!clock) {
      try {
        await WatchClock.create({ userId, lastCreditAt: now });
        return credit;
      } catch (error) {
        if (error?.code !== 11000) throw error;
        continue; // another report created it first: read again
      }
    }
    const result = await WatchClock.updateOne({ userId, lastCreditAt: last }, { $set: { lastCreditAt: now } });
    if (result.modifiedCount) return credit;
  }
  return 0;
}

async function closeStaleSessions(userId, videoId, now) {
  const open = await WatchSession.find({ userId, endedAt: null });
  for (const session of open) {
    const idle = now.getTime() - session.lastHeartbeatAt.getTime() > SESSION_IDLE_MS;
    if (idle || String(session.videoId) !== String(videoId)) {
      session.endedAt = session.lastHeartbeatAt;
      await session.save();
    }
  }
}

/**
 * Applies one player report. stopped: the player paused, ended or was left, so the session
 * closes after this report. Returns { creditedSec, sessionId }.
 */
async function creditWatch({ userId, courseId, videoId, watchedSec, ranges, stopped = false, focusMode = false, now = new Date() }) {
  const claimed = Math.max(0, Math.min(Number(watchedSec) || 0, MAX_REPORT_SEC));
  const mediaCap = playedMediaSec(ranges) / MIN_PLAYBACK_RATE + CLOCK_TOLERANCE_SEC;
  const credited = await takeClockBudget(userId, Math.min(claimed, mediaCap), now);

  // Starting another video ends the previous one's session first.
  await closeStaleSessions(userId, videoId, now);
  let session = await WatchSession.findOne({ userId, videoId, endedAt: null });
  if (!session && credited > 0) {
    session = await WatchSession.findOne({ userId, videoId, endedAt: { $gte: new Date(now.getTime() - SESSION_REJOIN_MS) } }).sort({ endedAt: -1 });
    if (session) session.endedAt = null;
  }
  if (credited > 0) {
    if (session) {
      session.effectiveSec += credited;
      session.lastHeartbeatAt = now;
      if (focusMode) session.focusMode = true;
    } else {
      session = new WatchSession({
        userId,
        courseId,
        videoId,
        startedAt: new Date(now.getTime() - credited * 1000),
        lastHeartbeatAt: now,
        effectiveSec: credited,
        focusMode: Boolean(focusMode),
      });
    }
    await UsageLog.create({
      userId,
      courseId,
      event: USAGE_EVENTS.WATCH,
      durationSec: credited,
      metadata: { videoId: String(videoId), sessionId: String(session._id), claimedSec: Math.round(claimed) },
      timestamp: now,
    });
  }
  if (session && stopped) session.endedAt = now;
  if (session && (credited > 0 || stopped)) await session.save();
  return { creditedSec: credited, sessionId: session ? String(session._id) : null };
}

/* ------------------------------------------------------------------ leaderboard */

const PERIODS = ['day', 'week', 'all'];

function periodStart(period, now = new Date()) {
  if (period === 'day') return startOfTaipeiDateKey(taipeiDateKey(now));
  if (period === 'week') return startOfTaipeiDateKey(taipeiWeekStartKey(now));
  return null;
}

/** Seconds of effective study per user id since `since` (null: all time). */
async function studySecondsByUser(userIds, since) {
  const match = { userId: { $in: userIds.map((id) => new mongoose.Types.ObjectId(String(id))) }, event: USAGE_EVENTS.WATCH };
  if (since) match.timestamp = { $gte: since };
  const rows = await UsageLog.aggregate([{ $match: match }, { $group: { _id: '$userId', sec: { $sum: '$durationSec' } } }]);
  return new Map(rows.map((r) => [String(r._id), Math.round(r.sec || 0)]));
}

/**
 * The student and their accepted friends, ranked by effective study time for the period
 * ('day' / 'week' from Taipei midnight / Monday, or 'all'). Equal times share a rank.
 */
async function leaderboard(user, { period = 'week' } = {}) {
  if (!PERIODS.includes(period)) throw badRequest('VALIDATION_ERROR', 'period 必須是 day、week 或 all', { field: 'period' });
  const links = await Friendship.find({ status: FRIENDSHIP_STATUSES.ACCEPTED, $or: [{ requesterId: user._id }, { receiverId: user._id }] }).lean();
  const friendIds = links.map((l) => (String(l.requesterId) === String(user._id) ? l.receiverId : l.requesterId));
  const people = await User.find({ _id: { $in: [user._id, ...friendIds] }, isActive: { $ne: false } }).select('name').lean();
  const seconds = await studySecondsByUser(people.map((p) => p._id), periodStart(period));
  const rows = people
    .map((p) => ({ userId: String(p._id), name: p.name, seconds: seconds.get(String(p._id)) || 0, isMe: String(p._id) === String(user._id) }))
    .sort((a, b) => b.seconds - a.seconds || Number(b.isMe) - Number(a.isMe) || a.name.localeCompare(b.name, 'zh-Hant'));
  let rank = 0;
  rows.forEach((row, index) => {
    if (index === 0 || row.seconds !== rows[index - 1].seconds) rank = index + 1;
    row.rank = rank;
  });
  const me = rows.find((r) => r.isMe) || null;
  return { period, since: periodStart(period), rows, me, friendCount: friendIds.length };
}

module.exports = { creditWatch, leaderboard, studySecondsByUser, playedMediaSec, MAX_REPORT_SEC, SESSION_IDLE_MS };
