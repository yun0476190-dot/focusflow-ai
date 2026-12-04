'use strict';

const mongoose = require('mongoose');
const { SHORT_SCRIPT_STATUSES, SHORT_SCRIPT_FEEDBACK_TYPES } = require('../constants/enums');

const { Schema } = mongoose;

const sourceQuestionSchema = new Schema(
  {
    question: { type: String, required: true, trim: true },
    askCount: { type: Number, default: 0, min: 0 },
    uniqueAskerCount: { type: Number, default: 0, min: 0 },
  },
  { _id: false },
);

const evidenceSchema = new Schema(
  {
    code: { type: String, required: true, trim: true },
    chunkId: { type: String, required: true, trim: true },
    videoId: { type: String, trim: true, default: null },
    videoTitle: { type: String, trim: true, default: null },
    startSec: { type: Number, default: null },
    endSec: { type: Number, default: null },
    rawText: { type: String, default: '' },
    expandedFrom: { type: String, trim: true, default: null },
  },
  { _id: false },
);

const versionSchema = new Schema(
  {
    versionNo: { type: Number, required: true, min: 1 },
    payload: { type: Schema.Types.Mixed, default: null },
    generatedAt: { type: Date, default: null },
    provider: { type: String, trim: true, default: null },
    feedback: { type: String, trim: true, default: null },
    feedbackType: { type: String, enum: [...Object.values(SHORT_SCRIPT_FEEDBACK_TYPES), null], default: null },
    reviewedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    reviewedAt: { type: Date, default: null },
    evidenceFrozenAt: { type: Date, default: null },
    rejectedAsAsset: { type: Boolean, default: false },
  },
  { _id: false },
);

const shortScriptSchema = new Schema(
  {
    courseId: { type: Schema.Types.ObjectId, ref: 'Course', required: true, index: true },
    topic: { type: String, required: true, trim: true },
    topicKey: { type: String, required: true, trim: true },
    sourceQuestions: { type: [sourceQuestionSchema], default: [] },
    selectionReason: { type: Schema.Types.Mixed, default: null },
    evidence: { type: [evidenceSchema], default: [] },
    evidenceFrozenAt: { type: Date, default: null },
    versions: { type: [versionSchema], default: [] },
    status: {
      type: String,
      enum: Object.values(SHORT_SCRIPT_STATUSES),
      default: SHORT_SCRIPT_STATUSES.EVIDENCE_READY,
      index: true,
    },
    visualMetaphor: { type: String, trim: true, default: null },
    dismissReason: { type: String, trim: true, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

shortScriptSchema.index({ courseId: 1, status: 1, createdAt: -1 });
shortScriptSchema.index({ courseId: 1, topicKey: 1 }, { unique: true });

module.exports = mongoose.models.ShortScript || mongoose.model('ShortScript', shortScriptSchema);
