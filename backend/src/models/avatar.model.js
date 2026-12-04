'use strict';

const mongoose = require('mongoose');
const { IMAGE_MIME_TYPES } = require('../constants/enums');

const avatarSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    data: { type: Buffer, required: true },
    mimeType: { type: String, required: true, enum: IMAGE_MIME_TYPES },
    size: { type: Number, required: true, min: 1 },
  },
  { timestamps: true, collection: 'avatars' },
);

module.exports = mongoose.models.Avatar || mongoose.model('Avatar', avatarSchema);
