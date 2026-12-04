'use strict';

const Feedback = require('../models/feedback.model');
const FeedbackAttachment = require('../models/feedbackAttachment.model');
const User = require('../models/user.model');
const { FEEDBACK_CATEGORIES, FEEDBACK_SEVERITIES, FEEDBACK_STATUSES, ROLES } = require('../constants/enums');
const { badRequest, notFound } = require('../utils/appError');
const { assertObjectId, sameId } = require('../utils/objectId');
const { detectImageMime } = require('../utils/imageSignature');
const { truncate } = require('../utils/textEncoding');
const { encodeCursor, decodeCursor, beforeCursorFilter, clampLimit } = require('../utils/cursor');

const MAX_DESCRIPTION = 2000;

function presentFeedback(f, user = null) {
  return {
    id: String(f._id),
    userId: String(f.userId),
    user: user ? { id: String(user._id), name: user.name, email: user.email } : null,
    role: f.role,
    category: f.category,
    severity: f.severity,
    description: f.description,
    pageContext: f.pageContext,
    courseVideoName: f.courseVideoName,
    attachments: (f.attachments || []).map((a) => ({
      id: String(a.attachmentId),
      mimeType: a.mimeType,
      size: a.size,
      originalName: a.originalName,
      url: `/api/feedback/attachments/${a.attachmentId}`,
    })),
    status: f.status,
    adminNote: f.adminNote,
    createdAt: f.createdAt,
    updatedAt: f.updatedAt,
  };
}

/** FR: issue reports with up to 3 screenshots, stored in MongoDB (magic-byte checked). */
async function createFeedback(user, body = {}, files = []) {
  if (!FEEDBACK_CATEGORIES.includes(body.category)) throw badRequest('VALIDATION_ERROR', '請選擇問題類別', { field: 'category' });
  if (!FEEDBACK_SEVERITIES.includes(body.severity)) throw badRequest('VALIDATION_ERROR', '請選擇影響程度', { field: 'severity' });
  const description = String(body.description || '').trim();
  if (!description) throw badRequest('VALIDATION_ERROR', '請描述遇到的問題', { field: 'description' });
  if (description.length > MAX_DESCRIPTION) throw badRequest('VALIDATION_ERROR', `問題描述不可超過 ${MAX_DESCRIPTION} 字`, { field: 'description' });
  const images = [];
  for (const file of Array.isArray(files) ? files : []) {
    const mimeType = detectImageMime(file.buffer);
    if (!mimeType) throw badRequest('INVALID_ATTACHMENT_TYPE', '截圖只接受 JPG、PNG、WebP');
    images.push({ file, mimeType });
  }
  const feedback = new Feedback({
    userId: user._id,
    role: user.role,
    category: body.category,
    severity: body.severity,
    description,
    pageContext: body.pageContext ? truncate(String(body.pageContext), 300) : null,
    courseVideoName: body.courseVideoName ? truncate(String(body.courseVideoName).trim(), 200) : null,
  });
  const attachments = [];
  for (const { file, mimeType } of images) {
    const attachment = await FeedbackAttachment.create({
      feedbackId: feedback._id,
      data: file.buffer,
      mimeType,
      size: file.size,
      originalName: truncate(file.originalname || '', 120),
    });
    attachments.push({ attachmentId: attachment._id, mimeType, size: file.size, originalName: attachment.originalName });
  }
  feedback.attachments = attachments;
  try {
    await feedback.save();
  } catch (error) {
    await FeedbackAttachment.deleteMany({ feedbackId: feedback._id });
    throw error;
  }
  return presentFeedback(feedback);
}

async function listMyFeedback(user) {
  const items = await Feedback.find({ userId: user._id }).sort({ createdAt: -1 }).limit(50).lean();
  return items.map((f) => presentFeedback(f));
}

async function getAttachment(user, attachmentId) {
  const id = assertObjectId(attachmentId, 'attachmentId');
  const attachment = await FeedbackAttachment.findById(id).lean();
  if (!attachment) throw notFound('ATTACHMENT_NOT_FOUND', '找不到附件');
  if (user.role !== ROLES.ADMIN) {
    const owner = await Feedback.findOne({ _id: attachment.feedbackId }).select('userId').lean();
    if (!owner || !sameId(owner.userId, user._id)) throw notFound('ATTACHMENT_NOT_FOUND', '找不到附件');
  }
  return attachment;
}

async function listFeedbackForAdmin({ status, category, cursor, limit } = {}) {
  const pageSize = clampLimit(limit, 20, 100);
  const filter = { ...beforeCursorFilter(decodeCursor(cursor, 'VALIDATION_ERROR'), 'createdAt') };
  if (status) filter.status = status;
  if (category) filter.category = category;
  const items = await Feedback.find(filter).sort({ createdAt: -1, _id: -1 }).limit(pageSize + 1).lean();
  const hasMore = items.length > pageSize;
  const page = hasMore ? items.slice(0, pageSize) : items;
  const users = new Map((await User.find({ _id: { $in: page.map((f) => f.userId) } }).select('name email').lean()).map((u) => [String(u._id), u]));
  const last = page[page.length - 1];
  const counts = await Feedback.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]);
  return {
    items: page.map((f) => presentFeedback(f, users.get(String(f.userId)))),
    nextCursor: hasMore && last ? encodeCursor(last.createdAt, last._id) : null,
    counts: Object.fromEntries(Object.values(FEEDBACK_STATUSES).map((s) => [s, counts.find((c) => c._id === s)?.count || 0])),
  };
}

async function updateFeedbackByAdmin(feedbackId, body = {}) {
  const id = assertObjectId(feedbackId, 'feedbackId');
  const feedback = await Feedback.findById(id);
  if (!feedback) throw notFound('FEEDBACK_NOT_FOUND', '找不到回報');
  if (body.status !== undefined) {
    if (!Object.values(FEEDBACK_STATUSES).includes(body.status)) throw badRequest('VALIDATION_ERROR', '狀態不正確');
    feedback.status = body.status;
  }
  if (body.adminNote !== undefined) feedback.adminNote = truncate(String(body.adminNote || '').trim(), 2000) || null;
  await feedback.save();
  return presentFeedback(feedback);
}

module.exports = { createFeedback, listMyFeedback, getAttachment, listFeedbackForAdmin, updateFeedbackByAdmin };
