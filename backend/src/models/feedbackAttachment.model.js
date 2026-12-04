'use strict';

const mongoose = require('mongoose');
const { IMAGE_MIME_TYPES } = require('../constants/enums');

const feedbackAttachmentSchema = new mongoose.Schema(
  {
    feedbackId: { type: mongoose.Schema.Types.ObjectId, ref: 'Feedback', required: true, index: true },
    data: { type: Buffer, required: true },
    mimeType: { type: String, required: true, enum: IMAGE_MIME_TYPES },
    size: { type: Number, required: true, min: 1 },
    originalName: { type: String, trim: true, default: '' },
  },
  { timestamps: true, collection: 'feedbackattachments' },
);

module.exports = mongoose.models.FeedbackAttachment || mongoose.model('FeedbackAttachment', feedbackAttachmentSchema);
