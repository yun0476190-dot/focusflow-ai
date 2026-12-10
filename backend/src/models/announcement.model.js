'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

/**
 * A teacher's announcement to the students of one course. Each active student also gets a
 * notification (dedupeKey `announcement:<id>`), so deleting the announcement can take the
 * notifications back.
 */
const announcementSchema = new Schema(
  {
    courseId: { type: Schema.Types.ObjectId, ref: 'Course', required: true },
    authorId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    title: { type: String, required: true, trim: true, maxlength: 120 },
    content: { type: String, required: true, trim: true, maxlength: 2000 },
    urgent: { type: Boolean, default: false },
    recipientCount: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true, collection: 'announcements' },
);

announcementSchema.index({ courseId: 1, createdAt: -1 });

module.exports = mongoose.models.Announcement || mongoose.model('Announcement', announcementSchema);
