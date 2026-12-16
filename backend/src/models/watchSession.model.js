'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

/**
 * One stretch of real playback of one video: it opens with the first credited report and
 * closes when the player pauses, ends, is left, or another video starts. effectiveSec holds
 * only seconds the server accepted (see services/watchTime.service.js), which is what the
 * friends leaderboard counts. A student has at most one open session (endedAt null).
 */
const watchSessionSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    courseId: { type: Schema.Types.ObjectId, ref: 'Course', required: true },
    videoId: { type: Schema.Types.ObjectId, ref: 'Video', required: true },
    startedAt: { type: Date, required: true },
    lastHeartbeatAt: { type: Date, required: true },
    endedAt: { type: Date, default: null },
    effectiveSec: { type: Number, default: 0, min: 0 },
    // Whether the student had focus mode on: kept for statistics, never changes the credit.
    focusMode: { type: Boolean, default: false },
  },
  { timestamps: true, collection: 'watch_sessions' },
);

watchSessionSchema.index({ userId: 1, endedAt: 1 });
watchSessionSchema.index({ userId: 1, startedAt: -1 });

module.exports = mongoose.models.WatchSession || mongoose.model('WatchSession', watchSessionSchema);
