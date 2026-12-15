'use strict';

const mongoose = require('mongoose');
const { VIDEO_SOURCE_TYPES, VIDEO_PROCESSING_STATUSES, YOUTUBE_UPLOAD_STATUSES, OUTLINE_SOURCES } = require('../constants/enums');

const { Schema } = mongoose;

const processingSchema = new Schema(
  {
    status: { type: String, enum: Object.values(VIDEO_PROCESSING_STATUSES), required: true },
    errorMessage: { type: String, trim: true, default: null },
    errorCode: { type: String, trim: true, default: null },
    queuedAt: { type: Date, default: null },
    startedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    failedAt: { type: Date, default: null },
    attemptCount: { type: Number, default: 0, min: 0 },
  },
  { _id: false },
);

const youtubeUploadSchema = new Schema(
  {
    status: { type: String, enum: Object.values(YOUTUBE_UPLOAD_STATUSES), required: true },
    error: { type: String, trim: true, default: null },
    uploadedAt: { type: Date, default: null },
    attemptCount: { type: Number, default: 0, min: 0 },
    lastAttemptAt: { type: Date, default: null },
    failedAt: { type: Date, default: null },
    retrySafe: { type: Boolean, default: false },
    nextRetryAt: { type: Date, default: null },
    localCleanupAt: { type: Date, default: null },
    localCleanupError: { type: String, trim: true, default: null },
  },
  { _id: false },
);

const outlineSchema = new Schema(
  {
    summary: { type: [{ type: String, trim: true, maxlength: 300 }], default: [] },
    chapters: {
      type: [new Schema({ startSec: { type: Number, required: true, min: 0 }, title: { type: String, required: true, trim: true, maxlength: 80 } }, { _id: false })],
      default: [],
    },
    source: { type: String, enum: Object.values(OUTLINE_SOURCES), required: true },
    generatedAt: { type: Date, default: null },
  },
  { _id: false },
);

const videoSchema = new Schema(
  {
    courseId: { type: Schema.Types.ObjectId, ref: 'Course', required: true, index: true },
    title: { type: String, required: true, trim: true },
    sourceType: { type: String, enum: Object.values(VIDEO_SOURCE_TYPES), default: VIDEO_SOURCE_TYPES.UPLOAD },
    sourceUrl: { type: String, trim: true, default: null },
    // Only Pipeline metadata records carry videoId; app-owned videos omit it (sparse unique).
    videoId: { type: String, trim: true, unique: true, sparse: true },
    fileName: { type: String, trim: true, default: null },
    // The uploaded file in GridFS (bucket videoFiles): survives the host wiping its disk.
    fileId: { type: Schema.Types.ObjectId, default: null },
    // Disk copy: the pipeline reads it; rebuilt from fileId when the disk was wiped.
    filePath: { type: String, trim: true, default: null },
    audioPath: { type: String, trim: true, default: null },
    // Optional teacher-provided subtitles (.srt/.vtt): used as the transcript instead of STT.
    subtitleFileId: { type: Schema.Types.ObjectId, default: null },
    subtitlePath: { type: String, trim: true, default: null },
    durationSec: { type: Number, default: null, min: 0 },
    week: { type: Number, default: null, min: 0 },
    lesson: { type: Number, default: null, min: 0 },
    videoSource: { type: String, trim: true, default: null },
    videoUrl: { type: String, trim: true, default: null },
    youtubeVideoId: { type: String, trim: true, default: null },
    fileHash: { type: String, trim: true, default: null },
    fileSize: { type: Number, default: null, min: 0 },
    uploadedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    processing: { type: processingSchema, required: true },
    youtubeUpload: { type: youtubeUploadSchema, default: null },
    // Chapters and key points shown next to the player (videoOutline.service). null = not built yet.
    outline: { type: outlineSchema, default: null },
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

videoSchema.index({ courseId: 1, fileHash: 1 });

videoSchema.statics.isAppOwnedRecord = function isAppOwnedRecord(doc) {
  return Boolean(doc && doc.courseId && doc.uploadedBy && doc.title && doc.processing && doc.processing.status);
};

videoSchema.statics.isPipelineMetadataRecord = function isPipelineMetadataRecord(doc) {
  if (!doc) return false;
  const hasExternalId = Boolean(doc.videoId || doc.video_id);
  return hasExternalId && !videoSchema.statics.isAppOwnedRecord(doc);
};

module.exports = mongoose.models.Video || mongoose.model('Video', videoSchema);
