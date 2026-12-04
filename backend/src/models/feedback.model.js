'use strict';

const mongoose = require('mongoose');
const { ROLES, FEEDBACK_CATEGORIES, FEEDBACK_SEVERITIES, FEEDBACK_STATUSES } = require('../constants/enums');

const { Schema } = mongoose;

const attachmentRefSchema = new Schema(
  {
    attachmentId: { type: Schema.Types.ObjectId, ref: 'FeedbackAttachment', required: true },
    mimeType: { type: String, required: true },
    size: { type: Number, required: true },
    originalName: { type: String, trim: true, default: '' },
  },
  { _id: false },
);

const feedbackSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    role: { type: String, required: true, enum: Object.values(ROLES) },
    category: { type: String, required: true, enum: FEEDBACK_CATEGORIES },
    severity: { type: String, required: true, enum: FEEDBACK_SEVERITIES },
    description: { type: String, required: true, trim: true, maxlength: 2000 },
    pageContext: { type: String, trim: true, default: null },
    courseVideoName: { type: String, trim: true, maxlength: 200, default: null },
    attachments: { type: [attachmentRefSchema], default: [] },
    status: { type: String, enum: Object.values(FEEDBACK_STATUSES), default: FEEDBACK_STATUSES.OPEN },
    adminNote: { type: String, trim: true, default: null },
  },
  { timestamps: true, collection: 'feedbacks' },
);

feedbackSchema.index({ status: 1, createdAt: -1 });

module.exports = mongoose.models.Feedback || mongoose.model('Feedback', feedbackSchema);
