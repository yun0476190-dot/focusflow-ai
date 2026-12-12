'use strict';

const mongoose = require('mongoose');
const { ENROLLMENT_STATUSES } = require('../constants/enums');

const { Schema } = mongoose;

const watchedRangeSchema = new Schema({ start: { type: Number, required: true }, end: { type: Number, required: true } }, { _id: false });

/**
 * One student's state for one video of this course: where to resume, and which stretches
 * were actually played (see utils/watchRanges). Watched = covered seconds >= 80 % of it.
 */
const videoStateSchema = new Schema(
  {
    videoId: { type: Schema.Types.ObjectId, ref: 'Video', required: true },
    positionSec: { type: Number, default: 0, min: 0 },
    durationSec: { type: Number, default: null, min: 0 },
    watchedRanges: { type: [watchedRangeSchema], default: [] },
    coveredSec: { type: Number, default: 0, min: 0 },
    lastReportAt: { type: Date, default: null },
  },
  { _id: false },
);

const enrollmentSchema = new Schema(
  {
    studentId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    courseId: { type: Schema.Types.ObjectId, ref: 'Course', required: true },
    enrolledAt: { type: Date, default: Date.now },
    status: { type: String, enum: Object.values(ENROLLMENT_STATUSES), default: ENROLLMENT_STATUSES.ACTIVE },
    assignedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    revokedAt: { type: Date, default: null },
    revokedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    progress: { type: Number, default: 0, min: 0, max: 100 },
    watchedVideoIds: { type: [Schema.Types.ObjectId], default: [] },
    videoStates: { type: [videoStateSchema], default: [] },
    lineNotify: { type: Boolean, default: false },
  },
  { timestamps: true },
);

enrollmentSchema.index({ studentId: 1, courseId: 1 }, { unique: true });
enrollmentSchema.index({ courseId: 1, status: 1 });

module.exports = mongoose.models.Enrollment || mongoose.model('Enrollment', enrollmentSchema);
