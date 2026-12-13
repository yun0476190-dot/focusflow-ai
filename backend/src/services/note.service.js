'use strict';

/**
 * Private notes at lecture moments ("筆記"). Anyone who can open the course can keep notes
 * (a teacher previewing the study page too); each note belongs to its author only.
 */
const VideoNote = require('../models/videoNote.model');
const Video = require('../models/video.model');
const { badRequest, notFound, tooMany } = require('../utils/appError');
const { assertObjectId, sameId } = require('../utils/objectId');
const { loadCourse, loadAccessibleCourse, loadCourseVideo, assertCanAccessCourse } = require('./courseAccess.service');

const MAX_TEXT = 1000;
const MAX_PER_VIDEO = 300;

function present(note, videoTitle = null) {
  return {
    id: String(note._id),
    courseId: String(note.courseId),
    videoId: String(note.videoId),
    videoTitle,
    atSec: note.atSec,
    text: note.text || '',
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
  };
}

function readText(value) {
  const text = String(value ?? '').trim();
  if (text.length > MAX_TEXT) throw badRequest('VALIDATION_ERROR', `筆記不可超過 ${MAX_TEXT} 字`);
  return text;
}

function readTime(value) {
  const atSec = Number(value);
  if (!Number.isFinite(atSec) || atSec < 0) throw badRequest('VALIDATION_ERROR', 'atSec 必須是 0 以上的秒數');
  return Math.round(atSec * 10) / 10;
}

/** The user's notes in one course (optionally one video), in lecture and time order. */
async function listNotes(user, courseId, { videoId } = {}) {
  const course = await loadAccessibleCourse(user, courseId);
  const filter = { userId: user._id, courseId: course._id };
  if (videoId) filter.videoId = assertObjectId(String(videoId), 'videoId');
  const notes = await VideoNote.find(filter).sort({ videoId: 1, atSec: 1, createdAt: 1 }).limit(2000).lean();
  const videos = await Video.find({ _id: { $in: [...new Set(notes.map((n) => String(n.videoId)))] } }).select('title').lean();
  const titles = new Map(videos.map((v) => [String(v._id), v.title]));
  return notes.map((n) => present(n, titles.get(String(n.videoId)) || null));
}

async function createNote(user, courseId, body = {}) {
  const course = await loadAccessibleCourse(user, courseId);
  if (!body.videoId) throw badRequest('VALIDATION_ERROR', '請指定影片');
  const video = await loadCourseVideo(course, body.videoId);
  const count = await VideoNote.countDocuments({ userId: user._id, videoId: video._id });
  if (count >= MAX_PER_VIDEO) throw tooMany('NOTE_LIMIT_REACHED', `每支影片最多 ${MAX_PER_VIDEO} 則筆記`);
  const note = await VideoNote.create({ userId: user._id, courseId: course._id, videoId: video._id, atSec: readTime(body.atSec), text: readText(body.text) });
  return present(note, video.title);
}

async function loadOwnNote(user, noteId) {
  const note = await VideoNote.findById(assertObjectId(String(noteId), 'noteId'));
  if (!note || !sameId(note.userId, user._id)) throw notFound('NOTE_NOT_FOUND', '找不到筆記');
  // Losing access to the course (enrollment revoked) also closes its notes.
  await assertCanAccessCourse(user, await loadCourse(note.courseId));
  return note;
}

async function updateNote(user, noteId, body = {}) {
  const note = await loadOwnNote(user, noteId);
  if (body.text !== undefined) note.text = readText(body.text);
  if (body.atSec !== undefined) note.atSec = readTime(body.atSec);
  await note.save();
  const video = await Video.findById(note.videoId).select('title').lean();
  return present(note, video?.title || null);
}

async function deleteNote(user, noteId) {
  const note = await loadOwnNote(user, noteId);
  await VideoNote.deleteOne({ _id: note._id });
  return { id: String(note._id), deleted: true };
}

module.exports = { listNotes, createNote, updateNote, deleteNote };
