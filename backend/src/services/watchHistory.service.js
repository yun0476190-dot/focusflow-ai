'use strict';

/**
 * A student's watch history: every video they have played, one row per video (the
 * enrollment's videoStates are already keyed by video, so watching again updates the row),
 * newest first. Built from the same records the player resumes from, so it follows the
 * account to any device.
 */
const Enrollment = require('../models/enrollment.model');
const Course = require('../models/course.model');
const Video = require('../models/video.model');
const WatchSession = require('../models/watchSession.model');
const { COURSE_STATUSES, ENROLLMENT_STATUSES } = require('../constants/enums');
const { presentWatchState } = require('./course.service');

const MAX_ROWS = 500;

function thumbnailOf(video) {
  const id = video.youtubeVideoId;
  return id && !String(id).startsWith('mock_') ? `https://i.ytimg.com/vi/${encodeURIComponent(id)}/mqdefault.jpg` : null;
}

async function watchHistory(user) {
  const enrollments = await Enrollment.find({ studentId: user._id }).lean();
  const entries = [];
  for (const enrollment of enrollments) {
    const watched = new Set((enrollment.watchedVideoIds || []).map(String));
    for (const state of enrollment.videoStates || []) {
      if (!state.lastReportAt) continue;
      entries.push({ enrollment, state, watched });
    }
  }
  entries.sort((a, b) => b.state.lastReportAt - a.state.lastReportAt);
  const top = entries.slice(0, MAX_ROWS);
  const [videos, courses, studied] = await Promise.all([
    Video.find({ _id: { $in: top.map((e) => e.state.videoId) } }).lean(),
    Course.find({ _id: { $in: [...new Set(top.map((e) => String(e.enrollment.courseId)))] } }).select('title status deletedAt').lean(),
    WatchSession.aggregate([
      { $match: { userId: user._id } },
      { $group: { _id: { courseId: '$courseId', videoId: '$videoId' }, sec: { $sum: '$effectiveSec' } } },
    ]),
  ]);
  const videoBy = new Map(videos.map((v) => [String(v._id), v]));
  const courseBy = new Map(courses.map((c) => [String(c._id), c]));
  const studiedBy = new Map(studied.map((r) => [`${r._id.courseId}:${r._id.videoId}`, r.sec]));

  const rows = [];
  for (const { enrollment, state, watched } of top) {
    const video = videoBy.get(String(state.videoId));
    const course = courseBy.get(String(enrollment.courseId));
    if (!video || !course || course.deletedAt) continue;
    const view = presentWatchState(video, state, watched);
    rows.push({
      courseId: String(course._id),
      courseTitle: course.title,
      videoId: String(video._id),
      title: video.title,
      week: video.week ?? null,
      thumbnailUrl: thumbnailOf(video),
      lastWatchedAt: state.lastReportAt,
      positionSec: Math.round(state.positionSec || 0),
      resumeSec: view.resumeSec,
      durationSec: Math.round(Math.max(Number(video.durationSec) || 0, Number(state.durationSec) || 0)) || null,
      watchedPercent: view.watchedPercent,
      completed: view.watched,
      studySec: studiedBy.get(`${course._id}:${video._id}`) || 0,
      // Still playable: enrolled, course published, video not removed.
      available: enrollment.status === ENROLLMENT_STATUSES.ACTIVE && course.status === COURSE_STATUSES.PUBLISHED && !video.deletedAt,
    });
  }
  return { items: rows };
}

module.exports = { watchHistory };
