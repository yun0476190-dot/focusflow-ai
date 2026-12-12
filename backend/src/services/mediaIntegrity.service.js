'use strict';

const crypto = require('crypto');
const fs = require('fs');

const MP4_BOX_TYPES = new Set(['ftyp', 'moov', 'mdat', 'free', 'wide', 'skip', 'pnot']);
const EBML_MAGIC = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);

async function readHead(filePath, length = 64) {
  const handle = await fs.promises.open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/**
 * Structural sanity check of an uploaded container: an ISO-BMFF box (MP4/MOV) or an EBML
 * header (MKV, WebM). Rejects renamed text files and truncated junk before they reach the pipeline.
 */
async function inspectVideoContainer(filePath, extension) {
  const head = await readHead(filePath);
  if (head.length < 12) return { ok: false, reason: '檔案過小或內容不完整' };
  const ext = String(extension || '').toLowerCase();
  if (ext === '.mkv' || ext === '.webm') {
    return head.subarray(0, 4).equals(EBML_MAGIC) ? { ok: true, container: 'matroska' } : { ok: false, reason: `不是有效的 ${ext.slice(1).toUpperCase()} 影片` };
  }
  const boxType = head.subarray(4, 8).toString('latin1');
  if (MP4_BOX_TYPES.has(boxType)) return { ok: true, container: 'iso-bmff' };
  return { ok: false, reason: '不是有效的 MP4/MOV 影片' };
}

function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(filePath)
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')));
  });
}

module.exports = { inspectVideoContainer, hashFile };
