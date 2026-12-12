'use strict';

const mongoose = require('mongoose');
const { COURSE_STATUSES } = require('../constants/enums');

/**
 * Code practice for the course: a sample SQLite database students (and the AI's answers) run
 * SQL against, and Python in the browser. sqlSchema is what sqlSetup creates, worked out when
 * the teacher saves it (services/sqlSandbox.service.js) and shown to students and the AI.
 */
const sandboxSchema = new mongoose.Schema(
  {
    sqlEnabled: { type: Boolean, default: false },
    sqlSetup: { type: String, default: '' },
    sqlSchema: { type: [mongoose.Schema.Types.Mixed], default: [] },
    pythonEnabled: { type: Boolean, default: false },
  },
  { _id: false },
);

const courseSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    description: { type: String, trim: true, default: '' },
    teacherId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    videoIds: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Video' }], default: [] },
    status: { type: String, enum: Object.values(COURSE_STATUSES), default: COURSE_STATUSES.DRAFT },
    // Invite code students type to enroll themselves; absent = self-enrollment is off.
    joinCode: {
      type: String,
      trim: true,
      uppercase: true,
      set: (value) => (value === null || value === '' ? undefined : value),
    },
    // Questions the lectures do not cover but that belong to the subject get a general-knowledge
    // answer, labelled as such. Off = only answers grounded in the transcript.
    aiGeneralAnswers: { type: Boolean, default: true },
    sandbox: { type: sandboxSchema, default: () => ({}) },
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

courseSchema.index({ joinCode: 1 }, { unique: true, partialFilterExpression: { joinCode: { $type: 'string' } } });

module.exports = mongoose.models.Course || mongoose.model('Course', courseSchema);
