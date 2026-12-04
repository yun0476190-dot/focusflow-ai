'use strict';

const UsageLog = require('../models/usageLog.model');
const logger = require('../utils/logger');

/**
 * Writes a usage event. Logging must never break the user-facing request, so failures are
 * reported and swallowed unless `strict` is set.
 */
async function recordUsage({ userId, courseId = null, event, durationSec = null, metadata = {} }, { strict = false } = {}) {
  try {
    return await UsageLog.create({ userId, courseId, event, durationSec, metadata, timestamp: new Date() });
  } catch (error) {
    if (strict) throw error;
    logger.warn('usage_log_failed', { event, error: error.message });
    return null;
  }
}

module.exports = { recordUsage };
