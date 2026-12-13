'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

/**
 * A course discussion thread ("討論區"): students and the teacher talk to each other, unlike
 * 問老師 (student -> teacher only). A thread may point at the lecture moment it is about.
 */
const discussionThreadSchema = new Schema(
  {
    courseId: { type: Schema.Types.ObjectId, ref: 'Course', required: true },
    authorId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    title: { type: String, required: true, trim: true, maxlength: 120 },
    body: { type: String, required: true, trim: true, maxlength: 4000 },
    videoId: { type: Schema.Types.ObjectId, ref: 'Video', default: null },
    videoTitle: { type: String, trim: true, default: '' },
    atSec: { type: Number, min: 0, default: null },
    pinned: { type: Boolean, default: false },
    replyCount: { type: Number, default: 0, min: 0 },
    // A reply from the course teacher (or an admin): shown as a badge in the list.
    teacherReplied: { type: Boolean, default: false },
    lastActivityAt: { type: Date, default: Date.now },
  },
  { timestamps: true, collection: 'discussion_threads' },
);

discussionThreadSchema.index({ courseId: 1, pinned: -1, lastActivityAt: -1 });
discussionThreadSchema.index({ authorId: 1, createdAt: -1 });

const discussionReplySchema = new Schema(
  {
    threadId: { type: Schema.Types.ObjectId, ref: 'DiscussionThread', required: true },
    courseId: { type: Schema.Types.ObjectId, ref: 'Course', required: true },
    authorId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    body: { type: String, required: true, trim: true, maxlength: 4000 },
  },
  { timestamps: true, collection: 'discussion_replies' },
);

discussionReplySchema.index({ threadId: 1, createdAt: 1 });
discussionReplySchema.index({ authorId: 1, createdAt: -1 });

module.exports = {
  DiscussionThread: mongoose.models.DiscussionThread || mongoose.model('DiscussionThread', discussionThreadSchema),
  DiscussionReply: mongoose.models.DiscussionReply || mongoose.model('DiscussionReply', discussionReplySchema),
};
