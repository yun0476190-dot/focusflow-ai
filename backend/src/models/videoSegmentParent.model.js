'use strict';

const mongoose = require('mongoose');
const { env } = require('../config/env');

const { Schema } = mongoose;

const parentSchema = new Schema(
  {
    parentId: { type: String, required: true, trim: true, unique: true },
    videoId: { type: String, required: true, trim: true },
    courseId: { type: Schema.Types.ObjectId, ref: 'Course', required: true },
    hierarchyLevel: { type: Number, required: true, default: 1 },
    documentType: { type: String, required: true, trim: true, default: 'parent_chunk' },
    startSec: { type: Number, required: true, min: 0 },
    endSec: { type: Number, required: true, min: 0 },
    text: { type: String, required: true },
    childChunkIds: {
      type: [String],
      required: true,
      validate: { validator: (value) => Array.isArray(value) && value.length > 0, message: 'childChunkIds 不得為空' },
    },
    childCount: { type: Number, required: true, min: 1 },
    order: { type: Number, required: true, min: 0 },
    embedding: {
      type: [Number],
      required: true,
      validate: {
        validator: (value) => Array.isArray(value) && value.length === env.embedding.dimension && value.every(Number.isFinite),
        message: `embedding 必須恰為 ${env.embedding.dimension} 個有限數值`,
      },
    },
    embeddingProvider: { type: String, trim: true, default: null },
    embeddingModel: { type: String, trim: true, default: null },
    embeddingDimension: { type: Number, required: true },
    embeddingContractVersion: { type: String, trim: true, default: null },
    hierarchyFingerprint: { type: String, trim: true, default: null },
    generationVersion: { type: String, trim: true, default: null },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true, collection: env.collections.segmentParent },
);

parentSchema.index({ courseId: 1, videoId: 1 });
parentSchema.index({ videoId: 1, generationVersion: 1, isActive: 1 });

module.exports = mongoose.models.VideoSegmentParent || mongoose.model('VideoSegmentParent', parentSchema);
