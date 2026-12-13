'use strict';

const mongoose = require('mongoose');
const { FRIENDSHIP_STATUSES } = require('../constants/enums');

const { Schema } = mongoose;

const friendshipSchema = new Schema(
  {
    requesterId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    receiverId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    status: { type: String, enum: Object.values(FRIENDSHIP_STATUSES), default: FRIENDSHIP_STATUSES.PENDING },
    // Both user ids sorted and joined, so a pair has exactly one row whoever asked first.
    pairKey: { type: String, required: true, unique: true },
    acceptedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'friendships' },
);

friendshipSchema.index({ requesterId: 1, status: 1 });
friendshipSchema.index({ receiverId: 1, status: 1 });

friendshipSchema.statics.pairKeyFor = (a, b) => [String(a), String(b)].sort().join(':');

module.exports = mongoose.models.Friendship || mongoose.model('Friendship', friendshipSchema);
