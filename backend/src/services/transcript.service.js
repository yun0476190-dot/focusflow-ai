'use strict';

const VideoSegment = require('../models/videoSegment.model');
const VideoSegmentParent = require('../models/videoSegmentParent.model');
const { VIDEO_PROCESSING_STATUSES } = require('../constants/enums');
const { badRequest, conflict, notFound } = require('../utils/appError');
const logger = require('../utils/logger');
const { embedDocument } = require('./embedding.service');
const { clearFaqsForVideoCourses } = require('./faqCache.service');
const { loadVideo, assertCanManageVideo } = require('./video.service');

const MAX_SEGMENT_TEXT = 2000;
const MAX_FIND_LENGTH = 100;
const MAX_REPLACE_SEGMENTS = 300;
const MAX_CORRECTIONS_KEPT = 20;

function presentSegment(segment) {
  const corrections = segment.corrections || [];
  const last = corrections[corrections.length - 1];
  return {
    segmentId: segment.segmentId || segment.chunkId,
    startSec: segment.startSec ?? 0,
    endSec: segment.endSec ?? segment.startSec ?? 0,
    text: segment.text || '',
    edited: corrections.length > 0,
    editedAt: last?.editedAt || null,
  };
}

function normalizeSegmentText(raw) {
  const text = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!text) throw badRequest('VALIDATION_ERROR', '逐字稿內容不可空白');
  if ([...text].length > MAX_SEGMENT_TEXT) throw badRequest('VALIDATION_ERROR', `每段逐字稿不可超過 ${MAX_SEGMENT_TEXT} 字`);
  return text;
}

/** Fields that make a segment's vector comparable with queries again after its text changed. */
function embeddingFields(vector, contract) {
  return {
    embedding: vector,
    embeddingProvider: contract.provider,
    embeddingModel: contract.model,
    embeddingDimension: contract.dimension,
    embeddingTaskType: 'RETRIEVAL_DOCUMENT',
    embeddingInstructionVersion: contract.instructionVersion,
    normalizationVersion: contract.normalizationVersion,
    embeddingContractVersion: contract.contractVersion,
  };
}

async function loadEditableVideo(user, videoId) {
  const video = await loadVideo(videoId);
  await assertCanManageVideo(user, video);
  if (video.processing?.status !== VIDEO_PROCESSING_STATUSES.COMPLETED) {
    throw conflict('VIDEO_NOT_READY', '影片處理完成後才能修改逐字稿');
  }
  return video;
}

/**
 * Parent passages (hierarchical retrieval) concatenate their children's text; rebuild the
 * ones containing an edited chunk so the two stay in step. Best effort: a parent that cannot
 * be re-embedded only makes the optional first retrieval stage slightly stale.
 */
async function refreshParents(video, chunkIds) {
  const parents = await VideoSegmentParent.find({ videoId: String(video._id), isActive: true, childChunkIds: { $in: chunkIds } });
  for (const parent of parents) {
    try {
      const children = await VideoSegment.find({ chunkId: { $in: parent.childChunkIds } }).select('chunkId text').lean();
      const textOf = new Map(children.map((c) => [c.chunkId, c.text || '']));
      const text = parent.childChunkIds.map((id) => textOf.get(id) || '').join('');
      const { vector, contract } = await embedDocument(text, video.title);
      parent.set({ text, embedding: vector, embeddingProvider: contract.provider, embeddingModel: contract.model, embeddingDimension: contract.dimension });
      await parent.save();
    } catch (error) {
      logger.warn('transcript_parent_refresh_failed', { parentId: parent.parentId, error: error.message });
    }
  }
}

/**
 * Writes new text for segments of one video: re-embeds each (so retrieval finds the corrected
 * wording), keeps a short correction history, then clears the FAQ cache of every course that
 * contains the video so no cached answer keeps quoting the old text. Embedding happens before
 * anything is written, so a provider failure leaves the transcript unchanged.
 */
async function applyEdits(user, video, edits) {
  const prepared = [];
  for (const { segment, text } of edits) {
    const { vector, contract } = await embedDocument(text, video.title);
    prepared.push({ segment, text, fields: embeddingFields(vector, contract) });
  }
  const editedAt = new Date();
  for (const { segment, text, fields } of prepared) {
    const correction = { before: segment.text || '', after: text, editedBy: user._id, editedAt };
    const corrections = [...(segment.corrections || []), correction].slice(-MAX_CORRECTIONS_KEPT);
    await VideoSegment.updateOne({ _id: segment._id }, { $set: { text, corrections, ...fields } });
    segment.text = text;
    segment.corrections = corrections;
  }
  await refreshParents(video, prepared.map((p) => p.segment.chunkId).filter(Boolean));
  const faqCleared = await clearFaqsForVideoCourses(video);
  return { faqCleared, editedAt };
}

async function updateSegment(user, videoId, segmentId, body = {}) {
  const video = await loadEditableVideo(user, videoId);
  const text = normalizeSegmentText(body.text);
  const key = String(segmentId || '').trim();
  const segment = await VideoSegment.findOne({ videoId: String(video._id), $or: [{ segmentId: key }, { chunkId: key }] }).lean();
  if (!segment) throw notFound('SEGMENT_NOT_FOUND', '找不到這段逐字稿');
  if (segment.text === text) return { segment: presentSegment(segment), changed: false, faqCleared: 0 };
  const { faqCleared } = await applyEdits(user, video, [{ segment, text }]);
  return { segment: presentSegment(segment), changed: true, faqCleared };
}

/** Find-and-replace across one video's transcript (fixes a word Whisper keeps mishearing). */
async function replaceInTranscript(user, videoId, body = {}) {
  const video = await loadEditableVideo(user, videoId);
  const find = String(body.find ?? '').trim();
  const replacement = String(body.replace ?? '').trim();
  if (!find) throw badRequest('VALIDATION_ERROR', '請輸入要尋找的文字');
  if (find.length > MAX_FIND_LENGTH || replacement.length > MAX_FIND_LENGTH) {
    throw badRequest('VALIDATION_ERROR', `尋找與取代的文字不可超過 ${MAX_FIND_LENGTH} 字`);
  }
  if (find === replacement) throw badRequest('VALIDATION_ERROR', '取代後的文字與原文相同');
  const segments = await VideoSegment.find({ videoId: String(video._id) }).sort({ startSec: 1 }).lean();
  const edits = [];
  for (const segment of segments) {
    const current = segment.text || '';
    if (!current.includes(find)) continue;
    const next = current.split(find).join(replacement).replace(/\s+/g, ' ').trim();
    if (!next || next === current) continue;
    if ([...next].length > MAX_SEGMENT_TEXT) throw badRequest('VALIDATION_ERROR', `取代後有段落超過 ${MAX_SEGMENT_TEXT} 字`);
    edits.push({ segment, text: next });
  }
  if (edits.length > MAX_REPLACE_SEGMENTS) {
    throw badRequest('VALIDATION_ERROR', `一次最多取代 ${MAX_REPLACE_SEGMENTS} 段，請把尋找的文字寫得更精確`);
  }
  if (!edits.length) return { replaced: 0, segments: [], faqCleared: 0 };
  const { faqCleared } = await applyEdits(user, video, edits);
  return { replaced: edits.length, segments: edits.map((e) => presentSegment(e.segment)), faqCleared };
}

module.exports = { updateSegment, replaceInTranscript, presentSegment, MAX_SEGMENT_TEXT };
