'use strict';

const { canonicalText, findGlossaryMatches, countOccurrences, CJK_RANGES } = require('./glossary');
const { correctQuery, buildSoundMap, isStop } = require('./queryCorrection');
const { STOPWORDS } = require('./mockEmbedding');

/**
 * Keyword side of hybrid retrieval: BM25 over transcript segments plus "coverage", the
 * idf-weighted share of the question's concepts a segment mentions.
 *
 * Text is indexed as Latin words and CJK bigrams (Chinese has no spaces; bigrams are the
 * usual dictionary-free unit). A question becomes slots: one per glossary concept it names
 * (matched by any synonym) and one per remaining content term. Coverage is what tells a
 * segment that answers the question from one that only shares a common word with it, and a
 * concept the course never mentions (子查詢 in a course without subqueries) keeps it low.
 */

const TOKEN = new RegExp(`[a-z0-9]+|[${CJK_RANGES}]+`, 'g');
const LATIN = /^[a-z0-9]+$/;
const K1 = 1.2;
const B = 0.75;
/** Weight of a CJK bigram the course never uses: often a word boundary (樹適 in 「B+ 樹適合」). */
const UNSEEN_CJK_WEIGHT = 0.7;
/** Question-frame words: they shape the question, not its topic. */
const FRAME_WORDS = new Set([
  '壞處', '好處', '優點', '缺點', '差別', '差異', '區別', '不同', '意思', '定義', '用途', '用法', '作用',
  '例子', '舉例', '方法', '步驟', '原因', '目的', '功能', '特性', '特點', '觀念', '概念', '介紹', '解釋',
  '說明', '比較', '關係', '問題', '知道', '了解', '理解', '明白', '老師', '同學', '一下', '是否', '時候',
  '需要', '應該', '情況', '狀況', '東西', '地方', '提到', '講到', '說到', '影片', '課程', '上課', '這堂',
]);
const FRAME_FACTOR = 0.3;
/**
 * Content words that contain a stopword character (的, 能, 一, 要 ...): without this list
 * the question side would drop them, as it drops 什麼 and 是不是.
 */
const STOP_CHAR_WORDS = new Set([
  '目的', '功能', '效能', '性能', '能力', '可能', '可靠', '重要', '主要', '要求', '一致', '唯一', '一般',
  '統一', '第一', '同一', '單一', '有效', '有序', '會話', '對應', '相對', '絕對', '比對', '過程', '過濾',
  '經過', '超過', '通過', '說明', '問題', '例如', '任何', '行為', '作為', '得到', '取得', '可讀', '可用',
]);
/** "X 是什麼" questions prefer segments that define X ("交易是一組…"). */
const DEFINITION_QUESTION = /(是什麼|什麼是|是甚麼|甚麼是|是啥|啥是|的意思|的定義|是指什麼|what is|what are|define|meaning of)/;
const DEFINITION_CUE = /^\s*(?:就是|即是|是指|指的是|是|指|代表|叫做|稱為|:)/;
const DEFINITION_BOOST = 1.25;

const idfOf = (n, df) => Math.log(1 + (n - df + 0.5) / (df + 0.5));

function segmentKey(segment) {
  return segment.segmentId || segment.chunkId || String(segment._id);
}

/** term -> frequency for canonical text: Latin words, CJK bigrams, lone CJK characters. */
function termFrequencies(text) {
  const tf = new Map();
  let length = 0;
  const add = (term) => {
    tf.set(term, (tf.get(term) || 0) + 1);
    length += 1;
  };
  for (const [token] of text.matchAll(TOKEN)) {
    if (LATIN.test(token) || token.length === 1) add(token);
    else for (let i = 0; i + 1 < token.length; i += 1) add(token.slice(i, i + 2));
  }
  return { tf, length };
}

/** segments: lean VideoSegment docs (text, videoId, startSec, ...). */
function buildLexicalIndex(segments) {
  const docs = [];
  const df = new Map();
  const postings = new Map();
  let totalLength = 0;
  const keys = new Set();
  for (const segment of segments) {
    if (!segment.text || keys.has(segmentKey(segment))) continue;
    keys.add(segmentKey(segment));
    const text = canonicalText(segment.text);
    const { tf, length } = termFrequencies(text);
    const doc = { key: segmentKey(segment), segment, videoId: String(segment.videoId), startSec: segment.startSec ?? 0, text, tf, length };
    const position = docs.push(doc) - 1;
    totalLength += length;
    for (const [term, count] of tf) {
      df.set(term, (df.get(term) || 0) + 1);
      if (!postings.has(term)) postings.set(term, []);
      postings.get(term).push([position, count]);
    }
  }
  const byVideo = new Map();
  for (const doc of docs) {
    if (!byVideo.has(doc.videoId)) byVideo.set(doc.videoId, []);
    byVideo.get(doc.videoId).push(doc);
  }
  for (const list of byVideo.values()) list.sort((a, b) => a.startSec - b.startSec);
  const index = {
    docs,
    df,
    postings,
    byVideo,
    byKey: new Map(docs.map((doc) => [doc.key, doc])),
    n: docs.length,
    avgLength: docs.length ? totalLength / docs.length : 1,
    latinWords: [...df.keys()].filter((term) => LATIN.test(term) && term.length >= 4),
    phrases: new Map(),
    _soundMap: null,
  };
  Object.defineProperty(index, 'soundMap', {
    get() {
      if (!index._soundMap) index._soundMap = buildSoundMap([...df.keys()].filter((term) => term.length === 2 && !LATIN.test(term)));
      return index._soundMap;
    },
  });
  return index;
}

function bm25(index, idf, tf, length) {
  return (idf * tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * length) / index.avgLength));
}

/** Documents containing a glossary surface, with counts (cached per index). */
function phrasePostings(index, surface) {
  let entry = index.phrases.get(surface);
  if (entry) return entry;
  const list = [];
  index.docs.forEach((doc, position) => {
    const count = countOccurrences(doc.text, surface);
    if (count) list.push([position, count]);
  });
  entry = { list, idf: idfOf(index.n, list.length) };
  index.phrases.set(surface, entry);
  return entry;
}

/** Characters of canonical text that belong to a glossary term (never "corrected"). */
function glossaryMask(text) {
  const mask = new Array(text.length).fill(false);
  for (const match of findGlossaryMatches(text)) for (let i = match.start; i < match.end; i += 1) mask[i] = true;
  return mask;
}

/** Corrections for display: the whole glossary term when the fix landed inside one (外來見 -> 外來鍵). */
function describeCorrections(original, corrected, corrections, matches) {
  const pairs = [];
  const seen = new Set();
  for (const correction of corrections) {
    let from = correction.from;
    let to = correction.to;
    if (correction.at !== undefined) {
      const span = matches.find((m) => m.start <= correction.at && correction.at < m.end);
      if (span && original.length === corrected.length) {
        from = original.slice(span.start, span.end);
        to = corrected.slice(span.start, span.end);
      }
    }
    const key = `${from}>${to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pairs.push({ from, to });
  }
  return pairs;
}

/**
 * Turns a question into weighted slots. strip: pieces (lecture references) to leave out.
 * Returns { slots, corrections, expansions, searchText, changed, definitional }.
 */
function planQuery(question, index, { strip = [] } = {}) {
  let text = canonicalText(question);
  for (const piece of strip) {
    const value = canonicalText(piece);
    if (value) text = text.split(value).join(' ');
  }
  const { text: corrected, corrections } = correctQuery(text, index, glossaryMask);
  const matches = findGlossaryMatches(corrected);
  const covered = new Array(corrected.length).fill(false);
  for (const match of matches) for (let i = match.start; i < match.end; i += 1) covered[i] = true;

  const cap = idfOf(index.n, 0);
  const slots = [];
  const expansions = [];
  const groupsSeen = new Set();
  for (const match of matches) {
    if (groupsSeen.has(match.group.id)) continue;
    groupsSeen.add(match.group.id);
    const known = match.group.surfaces.map((surface) => phrasePostings(index, surface)).filter((entry) => entry.list.length);
    slots.push({
      kind: 'concept',
      label: match.surface,
      surfaces: match.group.surfaces,
      weight: known.length ? Math.max(...known.map((entry) => entry.idf)) : cap,
    });
    if (match.surface !== match.group.preferred && !corrected.includes(match.group.preferred)) expansions.push(match.group.preferred);
  }

  const termsSeen = new Set();
  const addTerm = (term) => {
    if (termsSeen.has(term)) return;
    termsSeen.add(term);
    const df = index.df.get(term) || 0;
    let weight;
    if (df) weight = idfOf(index.n, df);
    else weight = LATIN.test(term) ? cap : UNSEEN_CJK_WEIGHT;
    if (FRAME_WORDS.has(term)) weight *= FRAME_FACTOR;
    slots.push({ kind: 'term', label: term, term, weight });
  };
  for (const match of corrected.matchAll(TOKEN)) {
    const token = match[0];
    const start = match.index;
    const free = (from, to) => {
      for (let i = from; i < to; i += 1) if (covered[i]) return false;
      return true;
    };
    if (LATIN.test(token)) {
      if (!STOPWORDS.has(token) && free(start, start + token.length)) addTerm(token);
      continue;
    }
    if (token.length === 1) {
      if (!isStop(token) && free(start, start + 1)) addTerm(token);
      continue;
    }
    for (let i = 0; i + 1 < token.length; i += 1) {
      const a = token[i];
      const b = token[i + 1];
      if (!free(start + i, start + i + 2)) continue;
      if ((isStop(a) || isStop(b)) && !STOP_CHAR_WORDS.has(a + b)) continue;
      addTerm(a + b);
    }
  }

  const searchText = [corrected, ...expansions].join(' ').trim();
  return {
    slots,
    corrections: describeCorrections(text, corrected, corrections, matches),
    expansions,
    searchText,
    changed: corrections.length > 0 || expansions.length > 0,
    definitional: DEFINITION_QUESTION.test(canonicalText(question)),
  };
}

function definesAt(text, surface) {
  for (let at = text.indexOf(surface); at !== -1; at = text.indexOf(surface, at + 1)) {
    if (DEFINITION_CUE.test(text.slice(at + surface.length, at + surface.length + 4))) return true;
  }
  return false;
}

/**
 * Scores every document that matches at least one slot:
 * Map<key, { lexical, coverage, matched }>. lexical is BM25 (best synonym per concept).
 */
function scoreQuery(index, plan) {
  const totalWeight = plan.slots.reduce((sum, slot) => sum + slot.weight, 0);
  const results = new Map();
  if (!totalWeight) return results;
  const entryFor = (position) => {
    const key = index.docs[position].key;
    let entry = results.get(key);
    if (!entry) {
      entry = { lexical: 0, covered: 0, matched: 0, defines: false, position };
      results.set(key, entry);
    }
    return entry;
  };
  for (const slot of plan.slots) {
    const best = new Map();
    const consider = (position, score, surface) => {
      const previous = best.get(position);
      if (!previous || score > previous.score) best.set(position, { score, surface });
    };
    if (slot.kind === 'concept') {
      for (const surface of slot.surfaces) {
        const { list, idf } = phrasePostings(index, surface);
        for (const [position, tf] of list) consider(position, bm25(index, idf, tf, index.docs[position].length), surface);
      }
    } else {
      const list = index.postings.get(slot.term) || [];
      const idf = idfOf(index.n, list.length);
      for (const [position, tf] of list) consider(position, bm25(index, idf, tf, index.docs[position].length), slot.term);
    }
    for (const [position, { score, surface }] of best) {
      const entry = entryFor(position);
      entry.lexical += score * (FRAME_WORDS.has(slot.label) ? FRAME_FACTOR : 1);
      entry.covered += slot.weight;
      entry.matched += 1;
      if (plan.definitional && !entry.defines && definesAt(index.docs[position].text, surface)) entry.defines = true;
    }
  }
  const scored = new Map();
  for (const [key, entry] of results) {
    scored.set(key, {
      lexical: entry.defines ? entry.lexical * DEFINITION_BOOST : entry.lexical,
      coverage: Math.min(1, entry.covered / totalWeight),
      matched: entry.matched,
    });
  }
  return scored;
}

module.exports = {
  buildLexicalIndex,
  planQuery,
  scoreQuery,
  segmentKey,
  termFrequencies,
  UNSEEN_CJK_WEIGHT,
  STOP_CHAR_WORDS,
};
