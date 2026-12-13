'use strict';

const fs = require('fs');
const path = require('path');
const logger = require('./logger');

const MIME_BY_EXTENSION = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
};

function mimeTypeOf(filePath) {
  return MIME_BY_EXTENSION[path.extname(String(filePath || '')).toLowerCase()] || 'application/octet-stream';
}

/** Parses a single "bytes=a-b" / "bytes=a-" / "bytes=-n" range; null when unsatisfiable. */
function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  if (!match || (match[1] === '' && match[2] === '')) return null;
  let start;
  let end;
  if (match[1] === '') {
    const suffix = Number(match[2]);
    if (!suffix) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
  }
  if (start > end || start >= size) return null;
  return { start, end };
}

/**
 * Answers a media request for `size` bytes with HTTP Range support (206 / 416), for <video>
 * seeking. `open(start, end)` returns a readable over the inclusive byte range [start, end].
 */
function sendWithRange(req, res, { size, contentType, open, source }) {
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', 'private, max-age=0, no-store');
  let start = 0;
  let end = size - 1;
  if (req.headers.range) {
    const range = parseRange(req.headers.range, size);
    if (!range) {
      res.setHeader('Content-Range', `bytes */${size}`);
      res.status(416).end();
      return;
    }
    ({ start, end } = range);
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
  } else {
    res.status(200);
  }
  res.setHeader('Content-Length', String(Math.max(0, end - start + 1)));
  if (req.method === 'HEAD' || size === 0) {
    res.end();
    return;
  }
  const stream = open(start, end);
  stream.on('error', (error) => {
    logger.error('file_stream_failed', { source, error: error.message });
    res.destroy(error);
  });
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

/** Streams a local media file with HTTP Range support. */
async function sendFileWithRange(req, res, filePath) {
  const { size } = await fs.promises.stat(filePath);
  sendWithRange(req, res, {
    size,
    contentType: mimeTypeOf(filePath),
    open: (start, end) => fs.createReadStream(filePath, { start, end }),
    source: filePath,
  });
}

module.exports = { sendWithRange, sendFileWithRange, parseRange, mimeTypeOf };
