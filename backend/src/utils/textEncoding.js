'use strict';

/**
 * Heuristic detection of mojibake (e.g. Big5/UTF-8 mix-ups) so the API can ask the user to
 * re-type instead of spending a model call on garbage.
 */
function looksLikeBrokenEncoding(text) {
  const value = String(text || '');
  if (!value) return false;
  if (value.includes('�')) return true;
  // Latin-1 supplement runs such as "Ã¥Â" are typical for UTF-8 bytes decoded as Latin-1.
  const latinRun = value.match(/[À-ÿ][\u0080-¿]/g);
  return Boolean(latinRun && latinRun.length >= 2);
}

function normalizeQuestion(text) {
  return String(text || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s　]+/g, '')
    .replace(/[?？!！。．.，,、；;：:「」『』"'`~～()（）[\]【】]/g, '');
}

function truncate(text, max = 120) {
  const value = String(text || '');
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

module.exports = { looksLikeBrokenEncoding, normalizeQuestion, truncate };
