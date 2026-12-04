'use strict';

const mongoose = require('mongoose');
const { COURSE_STATUSES } = require('../constants/enums');

const courseSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    description: { type: String, trim: true, default: '' },
    teacherId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    videoIds: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Video' }], default: [] },
    status: { type: String, enum: Object.values(COURSE_STATUSES), default: COURSE_STATUSES.DRAFT },
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

module.exports = mongoose.models.Course || mongoose.model('Course', courseSchema);
