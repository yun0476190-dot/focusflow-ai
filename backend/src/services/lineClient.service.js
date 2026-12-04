'use strict';

const { env } = require('../config/env');
const logger = require('../utils/logger');

const MAX_TEXT = 4900;
/** Messages "sent" while LINE is not configured (dev/test); tests assert on this. */
const outbox = [];

function isConfigured() {
  return Boolean(env.line.channelAccessToken);
}

function textMessage(text, quickReplyItems = null) {
  const message = { type: 'text', text: String(text).slice(0, MAX_TEXT) };
  if (quickReplyItems && quickReplyItems.length) message.quickReply = { items: quickReplyItems.slice(0, 13) };
  return message;
}

async function callLine(path, body) {
  if (!isConfigured()) {
    outbox.push({ path, body, at: new Date() });
    if (outbox.length > 200) outbox.shift();
    if (!env.isTest) logger.info('line_message_not_sent', { path, reason: 'LINE_CHANNEL_ACCESS_TOKEN 未設定' });
    return { ok: true, simulated: true };
  }
  try {
    const response = await fetch(`${env.line.apiBase}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${env.line.channelAccessToken}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      logger.error('line_api_failed', { path, status: response.status, detail: detail.slice(0, 300) });
      return { ok: false, status: response.status };
    }
    return { ok: true };
  } catch (error) {
    logger.error('line_api_failed', { path, error: error.message });
    return { ok: false, error: error.message };
  }
}

function reply(replyToken, messages) {
  if (!replyToken) return Promise.resolve({ ok: false });
  return callLine('/v2/bot/message/reply', { replyToken, messages: [].concat(messages).slice(0, 5) });
}

function push(to, messages) {
  return callLine('/v2/bot/message/push', { to, messages: [].concat(messages).slice(0, 5) });
}

/** Shows the "typing" animation while the answer is generated (best effort). */
function startLoading(chatId, seconds = 20) {
  return callLine('/v2/bot/chat/loading/start', { chatId, loadingSeconds: seconds });
}

module.exports = { isConfigured, textMessage, reply, push, startLoading, outbox, MAX_TEXT };
