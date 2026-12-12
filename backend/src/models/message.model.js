'use strict';

const mongoose = require('mongoose');
const { answerRatingSchema } = require('./answerRating.schema');

const { Schema } = mongoose;

const sourceSchema = new Schema(
  {
    videoId: { type: String, trim: true, default: null },
    chunkId: { type: String, trim: true, default: null },
    segmentId: { type: String, trim: true, default: null },
    parentIds: { type: [String], default: [] },
    startSec: { type: Number, default: null, min: 0 },
    endSec: { type: Number, default: null, min: 0 },
    videoTitle: { type: String, trim: true, default: null },
    transcript: { type: String, trim: true, default: '' },
    score: { type: Number, default: null },
    youtubeVideoId: { type: String, trim: true, default: null },
    jumpUrl: { type: String, trim: true, default: null },
  },
  { _id: false },
);

const messageSchema = new Schema(
  {
    conversationId: { type: Schema.Types.ObjectId, ref: 'Conversation', required: true, index: true },
    role: { type: String, enum: ['user', 'assistant'], required: true },
    content: { type: String, required: true, trim: true },
    status: { type: String, enum: ['pending', 'completed', 'failed'], default: 'completed', index: true },
    replyToMessageId: { type: Schema.Types.ObjectId, ref: 'Message', default: null, index: true },
    errorCode: { type: String, trim: true, default: null },
    answerStatus: { type: String, trim: true, default: null },
    answerSource: { type: String, trim: true, default: null },
    sources: { type: [sourceSchema], default: [] },
    standaloneQuestion: { type: String, trim: true, default: null },
    runtime: { type: Schema.Types.Mixed, default: {} },
    rating: { type: answerRatingSchema, default: null },
  },
  { timestamps: true, collection: 'messages' },
);

messageSchema.index({ conversationId: 1, createdAt: 1 });
messageSchema.index({ conversationId: 1, replyToMessageId: 1 });

module.exports = mongoose.models.Message || mongoose.model('Message', messageSchema);
