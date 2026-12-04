'use strict';

const mongoose = require('mongoose');
const { env } = require('../config/env');

const { Schema } = mongoose;

/**
 * Leaf text segments - the authoritative retrieval source. Written by the AI Pipeline
 * (STT_Whisper/src/mongodb_uploader.py); the backend mostly reads them.
 * videoId is String(videos._id): a cross-type bridge, see manual fig. 8-1-6.
 */
const videoSegmentSchema = new Schema(
  {
    courseId: { type: Schema.Types.ObjectId, ref: 'Course', default: null, index: true },
    segmentId: { type: String, trim: true, default: null, index: true },
    chunkId: { type: String, trim: true, default: null, index: true },
    videoId: { type: String, trim: true, default: null, index: true },
    startSec: { type: Number, default: null, min: 0 },
    endSec: { type: Number, default: null, min: 0 },
    text: { type: String, trim: true, default: null },
    corrections: { type: [Schema.Types.Mixed], default: [] },
    embedding: { type: [Number], default: [] },
    embeddingProvider: { type: String, trim: true, default: null },
    embeddingModel: { type: String, trim: true, default: null },
    embeddingDimension: { type: Number, default: null },
    embeddingTaskType: { type: String, trim: true, default: null },
    embeddingInstructionVersion: { type: String, trim: true, default: null },
    generationVersion: { type: String, trim: true, default: null },
    normalizationVersion: { type: String, trim: true, default: null },
    embeddingContractVersion: { type: String, trim: true, default: null },
    embeddingSchemaVersion: { type: String, trim: true, default: null },
  },
  { timestamps: true, collection: env.collections.segmentText },
);

videoSegmentSchema.index({ courseId: 1, videoId: 1 });
videoSegmentSchema.index({ videoId: 1, startSec: 1 });

module.exports = mongoose.models.VideoSegment || mongoose.model('VideoSegment', videoSegmentSchema);
