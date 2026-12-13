'use strict';

const mongoose = require('mongoose');
const { QUIZ_STATUSES } = require('../constants/enums');

const { Schema } = mongoose;

/** One multiple-choice question; videoId + startSec point at where the lecture explains it. */
const quizQuestionSchema = new Schema({
  prompt: { type: String, required: true, trim: true, maxlength: 500 },
  options: { type: [{ type: String, trim: true, maxlength: 200 }], required: true },
  answerIndex: { type: Number, required: true, min: 0 },
  explanation: { type: String, trim: true, default: '', maxlength: 1000 },
  videoId: { type: Schema.Types.ObjectId, ref: 'Video', default: null },
  startSec: { type: Number, min: 0, default: null },
});

/**
 * A course quiz. Drafted by hand or by AI from one lecture's transcript (source 'ai'), edited
 * by the teacher, then published: students see the questions without answers until they
 * submit. Once anyone has answered, the questions are frozen so scores stay comparable.
 */
const quizSchema = new Schema(
  {
    courseId: { type: Schema.Types.ObjectId, ref: 'Course', required: true },
    // The lecture the quiz is about (null: the whole course).
    videoId: { type: Schema.Types.ObjectId, ref: 'Video', default: null },
    title: { type: String, required: true, trim: true, maxlength: 120 },
    status: { type: String, enum: Object.values(QUIZ_STATUSES), default: QUIZ_STATUSES.DRAFT },
    questions: { type: [quizQuestionSchema], default: [] },
    source: { type: String, enum: ['ai', 'manual'], default: 'manual' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    publishedAt: { type: Date, default: null },
    closedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'quizzes' },
);

quizSchema.index({ courseId: 1, status: 1, createdAt: -1 });
quizSchema.index({ videoId: 1 });

module.exports = mongoose.models.Quiz || mongoose.model('Quiz', quizSchema);
