'use strict';

const mongoose = require('mongoose');
const {
  SHORT_ASSET_STATUSES,
  SHORT_ASSET_REVIEW_STATUSES,
  SHORT_ASSET_REVIEW_REASONS,
  YOUTUBE_UPLOAD_STATUSES,
  YOUTUBE_AVAILABILITY,
  YOUTUBE_PRIVACY,
  COURSE_STATUSES,
} = require('../constants/enums');

const { Schema } = mongoose;

const reasonSchema = new Schema(
  {
    code: { type: String, required: true, enum: SHORT_ASSET_REVIEW_REASONS },
    note: { type: String, trim: true, maxlength: 500, default: '' },
  },
  { _id: false },
);

const reviewHistorySchema = new Schema(
  {
    generationVersion: { type: Number, required: true },
    status: { type: String, required: true, enum: ['approved', 'rejected'] },
    reviewedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    reviewedAt: { type: Date, required: true },
    reasons: { type: [reasonSchema], default: [] },
  },
  { _id: false },
);

const shortAssetSchema = new Schema(
  {
    courseId: { type: Schema.Types.ObjectId, ref: 'Course', required: true },
    sourceVideoId: { type: Schema.Types.ObjectId, ref: 'Video', default: null },
    jobId: { type: String, trim: true, default: null },
    sourceScriptId: { type: Schema.Types.ObjectId, ref: 'ShortScript', default: null, index: true },
    sourceVersionNo: { type: Number, default: null, min: 1 },
    // The video lives in GridFS (bucket shortFiles, see shortFileStore.service). filePath is
    // only set on older assets whose file was kept on the host's disk.
    fileId: { type: Schema.Types.ObjectId, default: null },
    fileSize: { type: Number, default: null, min: 0 },
    filePath: { type: String, trim: true, default: null },
    fileName: { type: String, trim: true, default: null },
    disclosure: {
      aiDisclosureConfirmed: { type: Boolean, default: false },
      consentConfirmed: { type: Boolean, default: false },
      confirmedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
      confirmedAt: { type: Date, default: null },
    },
    youtubeUpload: {
      status: { type: String, enum: [...Object.values(YOUTUBE_UPLOAD_STATUSES), null], default: null },
      error: { type: String, trim: true, default: null },
      attemptCount: { type: Number, default: 0, min: 0 },
      lastAttemptAt: { type: Date, default: null },
      uploadedAt: { type: Date, default: null },
      failedAt: { type: Date, default: null },
      retrySafe: { type: Boolean, default: false },
    },
    title: { type: String, required: true, trim: true },
    description: { type: String, trim: true, default: '' },
    status: { type: String, enum: Object.values(SHORT_ASSET_STATUSES), default: SHORT_ASSET_STATUSES.DRAFT },
    reviewStatus: {
      type: String,
      enum: Object.values(SHORT_ASSET_REVIEW_STATUSES),
      default: SHORT_ASSET_REVIEW_STATUSES.PENDING,
    },
    reviewedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    reviewedAt: { type: Date, default: null },
    reviewReasons: { type: [reasonSchema], default: [] },
    generationVersion: { type: Number, default: 1, min: 1 },
    reviewedGenerationVersion: { type: Number, default: null, min: 1 },
    reviewHistory: { type: [reviewHistorySchema], default: [] },
    youtubeVideoId: { type: String, trim: true },
    youtubeUrl: { type: String, trim: true, default: null },
    thumbnail: { type: String, trim: true, default: null },
    publishedAt: { type: Date, default: null },
    archivedAt: { type: Date, default: null },
    archivedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    archiveReason: { type: String, trim: true, default: null },
    statusBeforeArchive: { type: String, enum: [...Object.values(SHORT_ASSET_STATUSES), null], default: null },
    courseSnapshot: {
      type: new Schema(
        {
          courseId: { type: Schema.Types.ObjectId, required: true },
          title: { type: String, required: true },
          teacherId: { type: Schema.Types.ObjectId, required: true },
          status: { type: String, required: true, enum: Object.values(COURSE_STATUSES) },
        },
        { _id: false },
      ),
      default: null,
    },
    youtubeAvailability: {
      type: String,
      enum: Object.values(YOUTUBE_AVAILABILITY),
      default: YOUTUBE_AVAILABILITY.PENDING,
    },
    youtubePrivacyStatus: { type: String, enum: Object.values(YOUTUBE_PRIVACY), default: YOUTUBE_PRIVACY.UNKNOWN },
    lastCheckedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

shortAssetSchema.index({ courseId: 1, status: 1, youtubeAvailability: 1, publishedAt: -1, _id: -1 });
shortAssetSchema.index({ youtubeVideoId: 1 }, { unique: true, sparse: true });

module.exports = mongoose.models.ShortAsset || mongoose.model('ShortAsset', shortAssetSchema);
