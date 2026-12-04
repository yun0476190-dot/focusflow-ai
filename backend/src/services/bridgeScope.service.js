'use strict';

const mongoose = require('mongoose');
const Video = require('../models/video.model');
const VideoSegment = require('../models/videoSegment.model');
const { VIDEO_PROCESSING_STATUSES } = require('../constants/enums');

/**
 * Resolves the videos that belong to a course: primary (videos.courseId), mounted
 * (courses.videoIds) and legacy Pipeline metadata whose string id appears in videoIds.
 * See manual fig. 8-1-6 - the only valid bridge to segments is String(videos._id).
 */
async function collectScopedVideos(course, { onlyCompleted = false } = {}) {
  const mounted = (course.videoIds || []).map(String);
  const mountedObjectIds = mounted.filter((id) => /^[a-f\d]{24}$/i.test(id)).map((id) => new mongoose.Types.ObjectId(id));
  const filter = {
    deletedAt: null,
    $or: [
      { courseId: course._id },
      { _id: { $in: mountedObjectIds } },
      { videoId: { $in: mounted } },
    ],
  };
  if (onlyCompleted) filter['processing.status'] = VIDEO_PROCESSING_STATUSES.COMPLETED;
  return Video.find(filter).lean();
}

async function buildCourseSegmentScope(course) {
  const videos = await collectScopedVideos(course);
  const allowedVideoIds = videos.map((video) => String(video._id));
  const videosById = new Map(videos.map((video) => [String(video._id), video]));
  return { videos, allowedVideoIds, videosById };
}

function buildSegmentLookupQuery(allowedVideoIds) {
  return { videoId: { $in: allowedVideoIds } };
}

async function countScopedSegments(allowedVideoIds) {
  if (!allowedVideoIds.length) return 0;
  return VideoSegment.countDocuments(buildSegmentLookupQuery(allowedVideoIds));
}

module.exports = { collectScopedVideos, buildCourseSegmentScope, buildSegmentLookupQuery, countScopedSegments };
