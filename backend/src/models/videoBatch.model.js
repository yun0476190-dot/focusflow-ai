'use strict';

const mongoose = require('mongoose');
const { VIDEO_BATCH_STATUSES, VIDEO_BATCH_ITEM_UPLOAD_STATUSES } = require('../constants/enums');

const { Schema } = mongoose;

const itemSchema = new Schema(
  {
    itemId: { type: String, required: true, trim: true },
    originalName: { type: String, required: true, trim: true },
    title: { type: String, required: true, trim: true },
    videoId: { type: Schema.Types.ObjectId, ref: 'Video', default: null },
    uploadStatus: { type: String, enum: Object.values(VIDEO_BATCH_ITEM_UPLOAD_STATUSES), required: true },
    errorCode: { type: String, trim: true, default: null },
    errorMessage: { type: String, trim: true, default: null },
  },
  { _id: false },
);

const videoBatchSchema = new Schema(
  {
    batchId: { type: String, required: true, trim: true, unique: true },
    courseId: { type: Schema.Types.ObjectId, ref: 'Course', required: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    status: { type: String, enum: Object.values(VIDEO_BATCH_STATUSES), default: VIDEO_BATCH_STATUSES.CREATING },
    processingMode: { type: String, enum: ['single_adapter', 'pipeline_batch'], default: 'single_adapter' },
    items: { type: [itemSchema], default: [] },
  },
  { timestamps: true, collection: 'videobatches' },
);

videoBatchSchema.index({ courseId: 1, createdAt: -1 });
videoBatchSchema.index({ createdBy: 1, createdAt: -1 });

module.exports = mongoose.models.VideoBatch || mongoose.model('VideoBatch', videoBatchSchema);
