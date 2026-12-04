'use strict';

const Avatar = require('../models/avatar.model');
const User = require('../models/user.model');
const { badRequest, notFound } = require('../utils/appError');
const { detectImageMime } = require('../utils/imageSignature');

/** Stores the avatar after checking the *actual* bytes match the declared type. */
async function replaceCurrentUserAvatar(userId, file) {
  if (!file || !file.buffer || !file.buffer.length) throw badRequest('VALIDATION_ERROR', '請選擇頭貼圖片');
  const actualMime = detectImageMime(file.buffer);
  if (!actualMime || actualMime !== file.mimetype) {
    throw badRequest('INVALID_AVATAR_FILE', '圖片內容與格式不符，請改用 JPEG、PNG 或 WebP');
  }
  const updatedAt = new Date();
  await Avatar.findOneAndUpdate(
    { userId },
    { $set: { data: file.buffer, mimeType: actualMime, size: file.buffer.length } },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
  await User.updateOne({ _id: userId }, { $set: { avatar: { mimeType: actualMime, updatedAt } } });
  return { mimeType: actualMime, updatedAt };
}

async function getCurrentUserAvatar(userId) {
  const avatar = await Avatar.findOne({ userId }).lean();
  if (!avatar) throw notFound('AVATAR_NOT_FOUND', '尚未設定頭貼');
  return { data: Buffer.from(avatar.data.buffer || avatar.data), mimeType: avatar.mimeType, updatedAt: avatar.updatedAt };
}

module.exports = { replaceCurrentUserAvatar, getCurrentUserAvatar };
