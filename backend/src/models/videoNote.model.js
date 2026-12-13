'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

/**
 * A private note at a moment of a lecture ("筆記"). Empty text is a bookmark. Only the author
 * reads it; deleting the video or the course deletes it.
 */
const videoNoteSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    courseId: { type: Schema.Types.ObjectId, ref: 'Course', required: true },
    videoId: { type: Schema.Types.ObjectId, ref: 'Video', required: true },
    atSec: { type: Number, required: true, min: 0 },
    text: { type: String, trim: true, default: '', maxlength: 1000 },
  },
  { timestamps: true, collection: 'video_notes' },
);

videoNoteSchema.index({ userId: 1, courseId: 1, videoId: 1, atSec: 1 });
videoNoteSchema.index({ videoId: 1 });

module.exports = mongoose.models.VideoNote || mongoose.model('VideoNote', videoNoteSchema);
