'use strict';

const mongoose = require('mongoose');

/**
 * When a student's watch time was last credited, whatever the video or tab. Every credit must
 * fit in the wall-clock time since then, so two tabs (or two videos) playing at once never
 * earn more than real time. Updated with compare-and-set (see watchTime.service).
 */
const watchClockSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    lastCreditAt: { type: Date, default: null },
  },
  { collection: 'watch_clocks' },
);

module.exports = mongoose.models.WatchClock || mongoose.model('WatchClock', watchClockSchema);
