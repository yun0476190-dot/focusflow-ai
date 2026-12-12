'use strict';

const mongoose = require('mongoose');
const { QUESTION_STATUSES, QUESTION_SOURCES, ANSWER_SOURCES } = require('../constants/enums');
const { answerRatingSchema } = require('./answerRating.schema');

const { Schema } = mongoose;

const matchSnapshotSchema = new Schema(
  {
    segmentId: { type: String, trim: true, default: null },
    videoId: { type: String, trim: true, default: null },
    videoTitle: { type: String, trim: true, default: null },
    startSec: { type: Number, default: null, min: 0 },
    endSec: { type: Number, default: null, min: 0 },
    score: { type: Number, default: null },
  },
  { _id: false },
);

const questionSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    courseId: { type: Schema.Types.ObjectId, ref: 'Course', required: true, index: true },
    question: { type: String, required: true, trim: true },
    answer: { type: String, trim: true, default: '' },
    status: { type: String, enum: Object.values(QUESTION_STATUSES), default: QUESTION_STATUSES.ANSWERED, index: true },
    source: { type: String, enum: Object.values(QUESTION_SOURCES), default: QUESTION_SOURCES.API, index: true },
    answerSource: { type: String, enum: [...Object.values(ANSWER_SOURCES), null], default: null },
    matchCount: { type: Number, default: 0, min: 0 },
    topSegmentId: { type: String, trim: true, default: null, index: true },
    matches: { type: [matchSnapshotSchema], default: [] },
    runtime: { type: Schema.Types.Mixed, default: {} },
    questionEmbedding: { type: [Number], default: [] },
    sourceUsageLogId: { type: Schema.Types.ObjectId, ref: 'UsageLog' },
    rating: { type: answerRatingSchema, default: null },
    askedAt: { type: Date, default: Date.now, index: true },
  },
  { timestamps: true, collection: 'questions' },
);

// Teacher "回答評價" list: rated answers of one course, newest rating first.
questionSchema.index(
  { courseId: 1, 'rating.ratedAt': -1 },
  { partialFilterExpression: { 'rating.value': { $type: 'string' } } },
);
questionSchema.index({ courseId: 1, askedAt: -1 });
questionSchema.index({ userId: 1, askedAt: -1 });
questionSchema.index({ courseId: 1, status: 1, askedAt: -1 });
questionSchema.index({ courseId: 1, topSegmentId: 1 });
questionSchema.index({ question: 'text', answer: 'text' });
questionSchema.index(
  { sourceUsageLogId: 1 },
  { unique: true, partialFilterExpression: { sourceUsageLogId: { $type: 'objectId' } } },
);

module.exports = mongoose.models.Question || mongoose.model('Question', questionSchema);
