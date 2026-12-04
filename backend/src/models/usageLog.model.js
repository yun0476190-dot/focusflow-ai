'use strict';

const mongoose = require('mongoose');
const { USAGE_EVENTS } = require('../constants/enums');

// Intentionally no TTL: usage logs are audit history and survive video/course deletion.
const usageLogSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    courseId: { type: mongoose.Schema.Types.ObjectId, ref: 'Course', default: null, index: true },
    event: { type: String, enum: Object.values(USAGE_EVENTS), required: true },
    durationSec: { type: Number, default: null, min: 0 },
    metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
    timestamp: { type: Date, default: Date.now, index: true },
  },
  { timestamps: true, collection: 'usage_logs' },
);

usageLogSchema.index({ event: 1, timestamp: -1 });

module.exports = mongoose.models.UsageLog || mongoose.model('UsageLog', usageLogSchema);
