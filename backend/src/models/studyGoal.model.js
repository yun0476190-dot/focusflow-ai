'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

/** One item of a student's daily study plan ("每日學習目標"). `date` is a Taipei calendar day, 'YYYY-MM-DD'. */
const studyGoalSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    title: { type: String, required: true, trim: true, maxlength: 100 },
    // What to study: a range or topic in the student's own words (e.g. "第 2 講 3NF").
    content: { type: String, trim: true, maxlength: 500, default: '' },
    note: { type: String, trim: true, maxlength: 500, default: '' },
    courseId: { type: Schema.Types.ObjectId, ref: 'Course', default: null },
    videoId: { type: Schema.Types.ObjectId, ref: 'Video', default: null },
    // Optional planned time of day, 'HH:mm'.
    startTime: { type: String, trim: true, match: /^([01]\d|2[0-3]):[0-5]\d$/, default: null },
    isDone: { type: Boolean, default: false },
    doneAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'study_goals' },
);

studyGoalSchema.index({ userId: 1, date: 1, createdAt: 1 });

module.exports = mongoose.models.StudyGoal || mongoose.model('StudyGoal', studyGoalSchema);
