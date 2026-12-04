'use strict';

const mongoose = require('mongoose');
const { ENROLLMENT_STATUSES } = require('../constants/enums');

const { Schema } = mongoose;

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
    lineNotify: { type: Boolean, default: false },
  },
  { timestamps: true },
);

enrollmentSchema.index({ studentId: 1, courseId: 1 }, { unique: true });
enrollmentSchema.index({ courseId: 1, status: 1 });

module.exports = mongoose.models.Enrollment || mongoose.model('Enrollment', enrollmentSchema);
