'use strict';

const mongoose = require('mongoose');

/** Legacy/optional citation cache keyed by segmentId (not an authoritative source). */
const clipSchema = new mongoose.Schema(
  {
    segmentId: { type: String, required: true, trim: true, unique: true },
    courseId: { type: mongoose.Schema.Types.ObjectId, ref: 'Course', default: null },
    clipUrl: { type: String, required: true, trim: true },
    keyPoints: { type: [String], default: [] },
    jumpUrl: { type: String, trim: true, default: null },
    hitCount: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true, collection: 'clips' },
);

module.exports = mongoose.models.Clip || mongoose.model('Clip', clipSchema);
