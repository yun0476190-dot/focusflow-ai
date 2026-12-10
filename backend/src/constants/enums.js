'use strict';

const ROLES = Object.freeze({ ADMIN: 'admin', TEACHER: 'teacher', STUDENT: 'student' });

const COURSE_STATUSES = Object.freeze({ DRAFT: 'draft', PUBLISHED: 'published', ARCHIVED: 'archived' });

const ENROLLMENT_STATUSES = Object.freeze({ ACTIVE: 'active', REVOKED: 'revoked' });

const VIDEO_SOURCE_TYPES = Object.freeze({ UPLOAD: 'upload', EXTERNAL_URL: 'external_url', YOUTUBE: 'youtube' });

const VIDEO_PROCESSING_STATUSES = Object.freeze({
  QUEUED: 'queued',
  PROCESSING: 'processing',
  COMPLETED: 'completed',
  FAILED: 'failed',
});

const VIDEO_BATCH_STATUSES = Object.freeze({
  CREATING: 'creating',
  PROCESSING: 'processing',
  COMPLETED: 'completed',
  PARTIAL: 'partial',
  FAILED: 'failed',
});

const VIDEO_BATCH_ITEM_UPLOAD_STATUSES = Object.freeze({ UPLOADED: 'uploaded', DUPLICATE: 'duplicate', FAILED: 'failed' });

const YOUTUBE_UPLOAD_STATUSES = Object.freeze({ UPLOADING: 'uploading', UPLOADED: 'uploaded', FAILED: 'failed' });

const QUESTION_STATUSES = Object.freeze({ ANSWERED: 'answered', NO_MATCH: 'no_match', FAILED: 'failed' });

const QUESTION_SOURCES = Object.freeze({ API: 'api', LINE: 'line', DEBUG: 'debug' });

const USAGE_EVENTS = Object.freeze({
  LOGIN: 'login',
  WATCH: 'watch',
  VIDEO_OPEN: 'video_open',
  ASK: 'ask',
  CLIP_VIEW: 'clip_view',
  SHORT_SCRIPT_GENERATE: 'short_script_generate',
});

const NOTIFICATION_SOURCES = Object.freeze({
  VIDEO_COMPLETED: 'video_completed',
  SYSTEM_MAINTENANCE: 'system_maintenance',
  SHORT_ASSET_REJECTED: 'short_asset_rejected',
  COURSE_ANNOUNCEMENT: 'course_announcement',
});

/** Student verdict on one AI answer (👍 / 👎). */
const ANSWER_RATINGS = Object.freeze({ UP: 'up', DOWN: 'down' });

const SHORT_SCRIPT_STATUSES = Object.freeze({
  EVIDENCE_READY: 'evidence_ready',
  GENERATED: 'generated',
  CHANGES_REQUESTED: 'changes_requested',
  APPROVED: 'approved',
  DISMISSED: 'dismissed',
});

const SHORT_SCRIPT_FEEDBACK_TYPES = Object.freeze({ RETRIEVAL: 'retrieval', NARRATIVE: 'narrative' });

const SHORT_ASSET_STATUSES = Object.freeze({ DRAFT: 'draft', READY: 'ready', PUBLISHED: 'published', ARCHIVED: 'archived' });

const SHORT_ASSET_REVIEW_STATUSES = Object.freeze({ PENDING: 'pending', APPROVED: 'approved', REJECTED: 'rejected' });

const SHORT_ASSET_REVIEW_REASONS = Object.freeze([
  'contentIncorrect',
  'audioIssue',
  'visualQuality',
  'subtitleIssue',
  'incomplete',
  'other',
]);

const YOUTUBE_AVAILABILITY = Object.freeze({ PENDING: 'pending', PLAYABLE: 'playable', UNAVAILABLE: 'unavailable', UNKNOWN: 'unknown' });

const YOUTUBE_PRIVACY = Object.freeze({ PUBLIC: 'public', UNLISTED: 'unlisted', PRIVATE: 'private', UNKNOWN: 'unknown' });

const FEEDBACK_CATEGORIES = Object.freeze([
  'login_account',
  'course_video',
  'ai_qa',
  'line_bot',
  'shorts',
  'ui_operation',
  'other',
]);

const FEEDBACK_SEVERITIES = Object.freeze(['blocking', 'partial', 'minor']);

const FEEDBACK_STATUSES = Object.freeze({ OPEN: 'open', IN_PROGRESS: 'in_progress', RESOLVED: 'resolved', CLOSED: 'closed' });

const LINE_CONVERSATION_STATES = Object.freeze({ IDLE: 'idle', AWAITING_COURSE_SELECTION: 'awaiting_course_selection' });

const IMAGE_MIME_TYPES = Object.freeze(['image/jpeg', 'image/png', 'image/webp']);

module.exports = {
  ROLES,
  COURSE_STATUSES,
  ENROLLMENT_STATUSES,
  VIDEO_SOURCE_TYPES,
  VIDEO_PROCESSING_STATUSES,
  VIDEO_BATCH_STATUSES,
  VIDEO_BATCH_ITEM_UPLOAD_STATUSES,
  YOUTUBE_UPLOAD_STATUSES,
  QUESTION_STATUSES,
  QUESTION_SOURCES,
  USAGE_EVENTS,
  NOTIFICATION_SOURCES,
  ANSWER_RATINGS,
  SHORT_SCRIPT_STATUSES,
  SHORT_SCRIPT_FEEDBACK_TYPES,
  SHORT_ASSET_STATUSES,
  SHORT_ASSET_REVIEW_STATUSES,
  SHORT_ASSET_REVIEW_REASONS,
  YOUTUBE_AVAILABILITY,
  YOUTUBE_PRIVACY,
  FEEDBACK_CATEGORIES,
  FEEDBACK_SEVERITIES,
  FEEDBACK_STATUSES,
  LINE_CONVERSATION_STATES,
  IMAGE_MIME_TYPES,
};
