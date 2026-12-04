'use strict';

const nodemailer = require('nodemailer');
const { env } = require('../config/env');
const logger = require('../utils/logger');

let transporter = null;
const consoleOutbox = [];

function isMailConfigured() {
  if (env.mail.transport === 'console') return !env.isProduction;
  return Boolean(env.mail.host && env.mail.from);
}

function getTransporter() {
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: env.mail.host,
      port: env.mail.port,
      secure: env.mail.secure,
      auth: env.mail.user ? { user: env.mail.user, pass: env.mail.pass } : undefined,
    });
  }
  return transporter;
}

/**
 * MAIL_TRANSPORT=console (development only) prints the mail to the server log instead of
 * sending it, so password reset can be exercised without SMTP credentials.
 */
async function sendMail({ to, subject, text }) {
  if (env.mail.transport === 'console' && !env.isProduction) {
    consoleOutbox.push({ to, subject, text, at: new Date() });
    if (consoleOutbox.length > 50) consoleOutbox.shift();
    logger.info('mail_console_transport', { to, subject, text });
    return { messageId: `console-${Date.now()}` };
  }
  return getTransporter().sendMail({ from: env.mail.from, to, subject, text });
}

module.exports = { sendMail, isMailConfigured, consoleOutbox };
