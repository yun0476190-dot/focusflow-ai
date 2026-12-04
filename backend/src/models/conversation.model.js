'use strict';

const mongoose = require('mongoose');

const DEFAULT_CONVERSATION_TITLE = '新對話';

const conversationSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    courseId: { type: mongoose.Schema.Types.ObjectId, ref: 'Course', required: true, index: true },
    title: { type: String, trim: true, maxlength: 120, default: DEFAULT_CONVERSATION_TITLE },
  },
  { timestamps: true, collection: 'conversations' },
);

conversationSchema.index({ userId: 1, courseId: 1, updatedAt: -1 });

const Conversation = mongoose.models.Conversation || mongoose.model('Conversation', conversationSchema);
Conversation.DEFAULT_TITLE = DEFAULT_CONVERSATION_TITLE;
// Conversations created before the Chinese default existed still count as "unnamed".
Conversation.UNNAMED_TITLES = new Set([DEFAULT_CONVERSATION_TITLE, 'New conversation']);

module.exports = Conversation;
