'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

const questionSchema = new Schema(
  {
    id: { type: String, required: true },
    statement: { type: String, required: true, trim: true },
    answer: { type: Boolean, required: true },
    explanation: { type: String, trim: true, default: '' },
    // Where the statement comes from: a video, an AI Q&A the student asked, ...
    sourceType: { type: String, enum: ['video', 'qa'], default: 'video' },
    sourceTitle: { type: String, trim: true, default: '' },
    courseId: { type: String, trim: true, default: null },
    videoId: { type: String, trim: true, default: null },
    startSec: { type: Number, default: null, min: 0 },
  },
  { _id: false },
);

const attemptSchema = new Schema(
  {
    // { [questionId]: boolean }
    answers: { type: Schema.Types.Mixed, default: {} },
    score: { type: Number, required: true, min: 0 },
    total: { type: Number, required: true, min: 0 },
    takenAt: { type: Date, default: Date.now },
  },
  { _id: false },
);

/** A student's true/false review quiz for one Taipei week (weekStart = that week's Monday).
 * Not a course quiz: those are written by teachers (quiz.model.js). */
const weeklyQuizSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    weekStart: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    questions: { type: [questionSchema], default: [] },
    attempts: { type: [attemptSchema], default: [] },
    generationCount: { type: Number, default: 1, min: 1 },
    sourceSummary: { type: Schema.Types.Mixed, default: {} },
    model: { type: String, trim: true, default: null },
  },
  { timestamps: true, collection: 'weekly_quizzes' },
);

weeklyQuizSchema.index({ userId: 1, weekStart: 1 }, { unique: true });

module.exports = mongoose.models.WeeklyQuiz || mongoose.model('WeeklyQuiz', weeklyQuizSchema);
