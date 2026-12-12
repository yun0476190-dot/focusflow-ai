'use strict';

const TABLE_SEPARATOR = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

function stripInline(text) {
  return text
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1（$2）')
    .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, '$1')
    .replace(/(?<![A-Za-z0-9*\\])\*(?=[^\s*])([^*\n]*?[^\s*\\])\*(?![A-Za-z0-9*])/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1');
}

/**
 * AI answers are written in Markdown for the web; LINE shows plain text, where **bold**,
 * `code` and # headings would appear as raw symbols. Keeps the words and line structure,
 * turns bullets into "•" and table rows into "a｜b".
 */
function markdownToPlainText(markdown) {
  const out = [];
  let inFence = false;
  for (const line of String(markdown || '').replace(/\r\n?/g, '\n').split('\n')) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      out.push(line);
      continue;
    }
    if (TABLE_SEPARATOR.test(line) && line.includes('-') && line.includes('|')) continue;
    let text = line;
    const heading = text.match(/^\s*#{1,6}\s+(.*)$/);
    if (heading) text = heading[1];
    text = text.replace(/^(\s*)>\s?/, '$1');
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(text)) text = '';
    text = text.replace(/^(\s*)[-*+]\s+/, '$1• ');
    if (/^\s*\|.*\|\s*$/.test(text)) {
      text = text
        .trim()
        .replace(/^\||\|$/g, '')
        .split('|')
        .map((cell) => cell.trim())
        .join('｜');
    }
    out.push(stripInline(text));
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

module.exports = { markdownToPlainText };
