'use strict';

const { pinyin } = require('pinyin-pro');
const { KNOWN_BIGRAMS, LATIN_WORDS, CJK_RANGES } = require('./glossary');
const { STOPWORDS } = require('./mockEmbedding');

/**
 * Typo correction against the course's own vocabulary.
 *
 * Chinese: students type with 注音 / pinyin input, so typos are homophones (主見 for 主鍵,
 * 所引 for 索引). A bigram the course never uses is replaced by a same-sounding bigram the
 * course (or the glossary) does use. Readings are compared without tones and with the usual
 * Taiwanese mix-ups folded (zh/z, ch/c, sh/s, -ing/-in, -eng/-en). Simplified characters
 * are corrected the same way (键 -> 鍵).
 * Latin: a word the course and glossary never use is replaced by a known word one edit away
 * (two for long words), e.g. trasaction -> transaction.
 *
 * Only unknown words are touched, so a correctly spelt question is never changed.
 */

const CJK_RUN = new RegExp(`[${CJK_RANGES}]+`, 'g');
const CJK_CHAR = new RegExp(`[${CJK_RANGES}]`);
/** Function words not in the embedding stopword list (which must match the Python copy). */
const EXTRA_STOP = new Set([...'跟之於其此但又若則即啥咧啦嘛呀哇該想']);
const isStop = (char) => STOPWORDS.has(char) || EXTRA_STOP.has(char);

const FUZZY = [
  [/^zh/, 'z'],
  [/^ch/, 'c'],
  [/^sh/, 's'],
  [/ing$/, 'in'],
  [/eng$/, 'en'],
];
const readingCache = new Map();

/** Toneless, fuzzy readings of one character (all of them for 多音字). */
function soundKeys(char) {
  let keys = readingCache.get(char);
  if (keys) return keys;
  let readings = [];
  try {
    readings = pinyin(char, { toneType: 'none', type: 'array', multiple: true });
  } catch {
    readings = [];
  }
  keys = new Set(
    readings
      .filter((reading) => /^[a-zü]+$/.test(reading))
      .map((reading) => FUZZY.reduce((value, [pattern, to]) => value.replace(pattern, to), reading.replace('ü', 'v'))),
  );
  if (readingCache.size > 50_000) readingCache.clear();
  readingCache.set(char, keys);
  return keys;
}

/** reading -> characters of `bigrams` with that reading. */
function buildSoundMap(bigrams) {
  const map = new Map();
  const seen = new Set();
  for (const bigram of bigrams) {
    for (const char of bigram) {
      if (seen.has(char) || !CJK_CHAR.test(char)) continue;
      seen.add(char);
      for (const key of soundKeys(char)) {
        if (!map.has(key)) map.set(key, new Set());
        map.get(key).add(char);
      }
    }
  }
  return map;
}

let glossarySoundMap = null;
function sameSound(char, soundMaps) {
  const result = new Set([char]);
  for (const key of soundKeys(char)) {
    for (const map of soundMaps) for (const other of map.get(key) || []) result.add(other);
  }
  return result;
}

/**
 * Best known same-sounding replacement for an unknown bigram: exactly one character changes
 * (two-character swaps turn ordinary words into unrelated course words), and the word the
 * course uses most wins.
 */
function bestHomophone(a, b, vocabulary) {
  const soundMaps = [vocabulary.soundMap, glossarySoundMap];
  let best = null;
  const consider = (candidate) => {
    const weight = vocabulary.df.get(candidate) || (KNOWN_BIGRAMS.has(candidate) ? 0.5 : 0);
    if (weight && (!best || weight > best.weight)) best = { candidate, weight };
  };
  for (const x of sameSound(a, soundMaps)) if (x !== a) consider(x + b);
  for (const y of sameSound(b, soundMaps)) if (y !== b) consider(a + y);
  return best?.candidate || null;
}

/** Optimal string alignment distance (Damerau-Levenshtein with adjacent swaps). */
function editDistance(a, b, limit) {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  const rows = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j += 1) rows[0][j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    let rowMin = Infinity;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, rows[i - 2][j - 2] + 1);
      rows[i][j] = value;
      rowMin = Math.min(rowMin, value);
    }
    if (rowMin > limit) return limit + 1;
  }
  return rows[a.length][b.length];
}

function correctLatin(text, vocabulary, corrections, locked) {
  return text.replace(/[a-z0-9]+/g, (word, at) => {
    if (locked[at] || word.length < 4 || /\d/.test(word) || STOPWORDS.has(word) || vocabulary.df.has(word) || LATIN_WORDS.has(word)) return word;
    const limit = word.length >= 8 ? 2 : 1;
    let best = null;
    for (const known of [...vocabulary.latinWords, ...LATIN_WORDS]) {
      if (known.length < 4 || /\d/.test(known)) continue;
      const distance = editDistance(word, known, limit);
      if (distance > limit) continue;
      const weight = vocabulary.df.get(known) || 0.5;
      if (!best || distance < best.distance || (distance === best.distance && weight > best.weight)) best = { known, distance, weight };
    }
    if (!best) return word;
    corrections.push({ from: word, to: best.known });
    return best.known;
  });
}

function correctChinese(text, vocabulary, corrections, locked) {
  const out = text.split('');
  for (const match of text.matchAll(CJK_RUN)) {
    const run = match[0];
    for (let i = 0; i + 1 < run.length; i += 1) {
      const a = run[i];
      const b = run[i + 1];
      const bigram = a + b;
      const at = match.index + i;
      if (locked[at] || locked[at + 1]) continue;
      if (isStop(a) || isStop(b) || vocabulary.df.has(bigram) || KNOWN_BIGRAMS.has(bigram)) continue;
      const replacement = bestHomophone(a, b, vocabulary);
      if (!replacement) continue;
      // An earlier correction already changed the first character differently: keep it.
      if ((out[at] !== a && out[at] !== replacement[0]) || (out[at + 1] !== b && out[at + 1] !== replacement[1])) continue;
      out[at] = replacement[0];
      out[at + 1] = replacement[1];
      corrections.push({ from: bigram, to: replacement, at });
    }
  }
  return out.join('');
}

/**
 * vocabulary: { df: Map<term, docFreq>, latinWords: string[], soundMap } from a lexical index.
 * protect(text) -> boolean per character that must stay as typed (already a glossary term).
 * Returns { text, corrections: [{ from, to, at }] } for canonical text.
 */
function correctQuery(text, vocabulary, protect = (value) => new Array(value.length).fill(false)) {
  if (!glossarySoundMap) glossarySoundMap = buildSoundMap(KNOWN_BIGRAMS);
  const corrections = [];
  const latin = correctLatin(text, vocabulary, corrections, protect(text));
  const corrected = correctChinese(latin, vocabulary, corrections, protect(latin));
  return { text: corrected, corrections };
}

module.exports = { correctQuery, buildSoundMap, soundKeys, editDistance, isStop };
