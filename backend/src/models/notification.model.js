'use strict';

const mongoose = require('mongoose');
const { NOTIFICATION_SOURCES } = require('../constants/enums');

const { Schema } = mongoose;

const notificationSchema = new Schema(
  {
    recipientId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    source: { type: String, enum: Object.values(NOTIFICATION_SOURCES), required: true },
    title: { type: String, required: true, trim: true, maxlength: 120 },
    content: { type: String, required: true, trim: true, maxlength: 2000 },
    urgent: { type: Boolean, required: true, default: false },
    readAt: { type: Date, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    courseIds: { type: [{ type: Schema.Types.ObjectId, ref: 'Course' }], default: [] },
    videoId: { type: Schema.Types.ObjectId, ref: 'Video', default: null },
    scriptId: { type: Schema.Types.ObjectId, ref: 'ShortScript', default: null },
    // In-app path the bell opens (a discussion thread, a quiz); wins over videoId / source routing.
    link: { type: String, trim: true, maxlength: 300, default: null },
    // null is stored as "absent" so the partial unique index only covers real keys.
    dedupeKey: {
      type: String,
      trim: true,
      set: (value) => (value === null || value === '' ? undefined : value),
    },
  },
  { timestamps: true },
);

notificationSchema.index({ recipientId: 1, createdAt: -1, _id: -1 });
notificationSchema.index({ recipientId: 1, readAt: 1, createdAt: -1, _id: -1 });
notificationSchema.index(
  { recipientId: 1, dedupeKey: 1 },
  { unique: true, partialFilterExpression: { dedupeKey: { $type: 'string' } } },
);

module.exports = mongoose.models.Notification || mongoose.model('Notification', notificationSchema);
