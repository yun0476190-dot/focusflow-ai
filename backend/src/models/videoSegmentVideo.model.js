'use strict';

const mongoose = require('mongoose');
const { env } = require('../config/env');

/** Visual clip vectors (Pipeline snake_case contract). Only used as a citation fallback. */
const segmentVideoSchema = new mongoose.Schema(
  {
    video_id: { type: String, trim: true, default: null, index: true },
    clip_id: { type: String, trim: true, default: null, index: true },
    clip_path: { type: String, trim: true, default: null },
    start_sec: { type: Number, default: null, min: 0 },
    end_sec: { type: Number, default: null, min: 0 },
    embedding: { type: [Number], default: [] },
  },
  { timestamps: false, collection: env.collections.segmentVideo },
);

module.exports = mongoose.models.VideoSegmentVideo || mongoose.model('VideoSegmentVideo', segmentVideoSchema);
