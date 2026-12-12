'use strict';

const { canonicalText, compileSurfaces, findGlossaryMatches, GLOSSARY_GROUPS, CJK_RANGES } = require('./glossary');
const { isStop } = require('./queryCorrection');
const { STOP_CHAR_WORDS } = require('./lexicalIndex');
const { STOPWORDS } = require('./mockEmbedding');

/**
 * Fuzzy question-to-question matching, for teacher-certified answers ("老師認證").
 *
 * A question becomes weighted units: concepts (any synonym of a glossary term, so 外來鍵 =
 * foreign key = fk), course-logistics topics (期中考 = midterm, 範圍 = 考哪些 = 考什麼),
 * question intents (優點, 缺點, 差別 …), numbers (作業 2, 第三講) and the remaining content
 * bigrams. Two questions are compared by the weighted overlap of their units.
 *
 * Serving a teacher's answer to a different question is worse than not serving it (the
 * student then gets the AI or a suggestion), so a match is "confident" only when, on top
 * of a high overlap:
 * - every concept and number of the teacher's question is in the student's (期末考 never
 *   gets the 期中考 answer, 作業 1 never gets 作業 2's, a vague 考試範圍 never gets either);
 * - every intent and number of the student's question is in the teacher's (索引的缺點 never
 *   gets 索引的優點, 期中考範圍和時間 never gets the answer about the 範圍 alone; the
 *   teacher's 索引的優點和缺點 does answer 索引的優點).
 * Less similar questions are still suggested ("老師回答過相似的問題").
 */

const KIND = { CONCEPT: 'concept', INTENT: 'intent', WEAK: 'weak', NUMBER: 'number', TERM: 'term' };

/** key -> [kind, weight]. Glossary concepts are 'concept' with weight 3. */
const UNITS = {
  // What is asked about (items): the teacher's must all be in the student's question.
  mid: [KIND.CONCEPT, 2],
  final: [KIND.CONCEPT, 2],
  exam: [KIND.CONCEPT, 2],
  quiz: [KIND.CONCEPT, 3],
  makeup: [KIND.CONCEPT, 3],
  homework: [KIND.CONCEPT, 3],
  report: [KIND.CONCEPT, 3],
  team: [KIND.CONCEPT, 3],
  attendance: [KIND.CONCEPT, 3],
  leave: [KIND.CONCEPT, 3],
  office: [KIND.CONCEPT, 3],
  materials: [KIND.CONCEPT, 3],
  enroll: [KIND.CONCEPT, 3],
  ta: [KIND.CONCEPT, 3],
  contact: [KIND.CONCEPT, 3],
  cancel: [KIND.CONCEPT, 3],
  // What about it (aspects and intents): must be the same on both sides.
  scope: [KIND.INTENT, 3],
  time: [KIND.INTENT, 3],
  place: [KIND.INTENT, 3],
  format: [KIND.INTENT, 3],
  grading: [KIND.INTENT, 3],
  submit: [KIND.INTENT, 3],
  late: [KIND.INTENT, 3],
  bring: [KIND.INTENT, 3],
  purpose: [KIND.INTENT, 2],
  pros: [KIND.INTENT, 2],
  cons: [KIND.INTENT, 2],
  diff: [KIND.INTENT, 2],
  reason: [KIND.INTENT, 2],
  example: [KIND.INTENT, 2],
  how: [KIND.INTENT, 2],
  // "是什麼" frames almost any question: it adds a little, decides nothing.
  define: [KIND.WEAK, 0.5],
};

/** [unit key(s), surfaces]. A surface may stand for several units (期中考 = 期中 + 考試). */
const EXTRA_GROUPS = [
  ['mid', ['期中']],
  ['final', ['期末']],
  [['mid', 'exam'], ['期中考', '期中考試', '期中測驗', '其中考', 'midterm', 'midterms', 'mid-term', 'midterm exam', 'midterm exams']],
  [['final', 'exam'], ['期末考', '期末考試', '期末測驗', 'final exam', 'final exams', 'finals']],
  [['mid', 'exam', 'scope'], ['期中範圍', '期中考範圍']],
  [['final', 'exam', 'scope'], ['期末範圍', '期末考範圍']],
  [['mid', 'report'], ['期中報告', '期中專題']],
  [['final', 'report'], ['期末報告', '期末專題', 'final project', 'final report']],
  [['quiz', 'exam'], ['小考', '隨堂考', '隨堂測驗', '小測驗', 'quiz', 'quizzes']],
  [['makeup', 'exam'], ['補考', '重考', 'makeup exam', 'make-up exam', 'retake']],
  ['exam', ['考試', '測驗', '考卷', 'exam', 'exams', 'test', 'tests']],
  ['homework', ['作業', '功課', 'homework', 'hw', 'assignment', 'assignments']],
  ['report', ['報告', '專題', '小組報告', '上台報告', 'report', 'project', 'presentation']],
  [['exam', 'scope'], ['考試範圍', '考哪些', '考什麼', '考甚麼', '考哪裡', '考到哪', '考哪幾', '考哪', '考些什麼', '要考的']],
  ['scope', ['範圍', '涵蓋', 'scope', 'coverage']],
  [['exam', 'time'], ['考試時間', '考試日期', '哪天考', '何時考', '幾號考', '什麼時候考', '甚麼時候考']],
  ['time', ['時間', '日期', '什麼時候', '甚麼時候', '何時', '幾點', '幾號', '幾月', '哪一天', '哪天', '星期幾', '禮拜幾', '截止', '期限', '截止日', '截止時間', '死線', 'deadline', 'due', 'when', 'date']],
  ['place', ['地點', '教室', '考場', '在哪裡', '在哪', '哪間', '哪裡考', 'where', 'room', 'location']],
  ['submit', ['繳交', '交作業', '上傳', '提交作業', '交件', '怎麼交', '交到哪', '交在哪', '交去哪', '要交到', 'submit', 'submission', 'upload', 'turn in', 'hand in']],
  ['late', ['遲交', '晚交', '補交', '逾期', '延遲繳交', '延期', 'late', 'extension']],
  ['grading', ['成績', '分數', '評分', '配分', '佔分', '占分', '比重', '計分', '扣分', '加分', '佔多少', '占多少', '幾分', '及格', '被當', '當掉', 'grade', 'grades', 'grading', 'score', 'scores', 'points']],
  ['format', ['題型', '考試形式', '考法', '開書', '閉書', 'open book', 'closed book', '選擇題', '申論題', '是非題', '計算題', '上機考', '紙筆', '線上考']],
  ['bring', ['小抄', '大抄', 'cheat sheet', 'a4', '計算機', 'calculator', '可以帶', '能帶', '攜帶', '帶什麼']],
  ['attendance', ['點名', '出席', '出缺席', '缺席', '缺課', '曠課', 'attendance']],
  ['leave', ['請假', '假單', '公假', '病假']],
  ['office', ['office hour', 'office hours', '辦公室時間', '晤談時間', '面談', '約時間']],
  ['materials', ['講義', '投影片', '簡報檔', '教材', '課本', '教科書', '參考書', 'slides', 'slide', 'ppt', 'textbook', 'handout', 'handouts']],
  ['team', ['組員', '組隊', '隊友', '幾人一組', '幾個人一組', '一組幾人', '一組幾個人', 'team', 'teammate', 'teammates']],
  ['enroll', ['加選', '退選', '加退選', '停修', '選課', '擋修', '旁聽', '加簽']],
  ['ta', ['助教', 'teaching assistant']],
  ['contact', ['聯絡', '寄信', '信箱', 'email', 'e-mail', 'mail']],
  ['cancel', ['停課', '補課', '調課', '放假', '颱風假']],
  ['purpose', ['用途', '功能', '作用', '用處', '用來', '幹嘛用', '有什麼用', '有啥用', '做什麼用', '目的', 'purpose', 'used for']],
  ['pros', ['優點', '好處', '優勢', '長處', 'advantage', 'advantages', 'pros', 'benefit', 'benefits']],
  ['cons', ['缺點', '壞處', '劣勢', '短處', '代價', 'disadvantage', 'disadvantages', 'cons', 'drawback', 'drawbacks', 'downside']],
  ['diff', ['差別', '差異', '區別', '不同', '差在哪', '差在', '比較', '分別', 'difference', 'differences', 'compare', 'vs', 'versus']],
  ['reason', ['為什麼', '為甚麼', '為何', '原因', '理由', 'why']],
  ['example', ['例子', '舉例', '範例', '例如', '實例', 'example', 'examples']],
  ['how', ['怎麼做', '如何做', '步驟', '做法', '流程', 'how to', 'steps']],
  ['define', ['是什麼', '什麼是', '是甚麼', '甚麼是', '是啥', '啥是', '的意思', '什麼意思', '意思', '定義', '是指', '指的是', 'what is', 'what are', "what's", 'meaning', 'definition', 'define']],
];

const GROUPS = [
  ...GLOSSARY_GROUPS.map((group) => ({ ...group, keys: [`g${group.id}`] })),
  ...EXTRA_GROUPS.map(([keys, surfaces]) => ({ keys: [].concat(keys), surfaces: [...new Set(surfaces.map(canonicalText))] })),
];
for (const group of GROUPS) {
  for (const key of group.keys) if (!key.startsWith('g') && !UNITS[key]) throw new Error(`questionMatch: unknown unit ${key}`);
}
const SURFACES = compileSurfaces(GROUPS);

const TOKEN = new RegExp(`[a-z0-9]+|[${CJK_RANGES}]+`, 'g');
const LATIN = /^[a-z0-9]+$/;
/** hw2, lab3, week 5: the number is its own unit (3nf stays a glossary term). */
const LETTER_NUMBER = /\b(hw|lab|quiz|ch|week|lec|lecture|exam|test|project|chapter|unit)(\d)/g;
/** A Chinese numeral that numbers something: 第三講, 作業二 (報告一組 is a count, not 報告 1). */
const NUMBERED = /(?:第|作業|報告|小考|hw|lab|quiz)\s*([零一二兩三四五六七八九十]{1,3})(?![零一二兩三四五六七八九十組個人次份題頁分點])/g;
/** Characters that carry no topic in a question to a teacher (on top of the stopwords). */
const MATCH_STOP = new Set([...'以第想嘛啦呀囉喔哦欸嗨佔占']);
/** Question frame that says nothing about the topic. */
const FILLER = new Set(['老師', '同學', '請教', '想問', '一下', '知道', '了解', '問題', '謝謝', '感謝', '這堂', '課程', '上課', '這門', '門課', '這次', '大家', '有人', '學期', '多少']);
const CHINESE_DIGITS = { 零: 0, 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

/** 一 … 九十九 -> number (null otherwise). */
function chineseNumber(text) {
  if (/^[零一二兩三四五六七八九]$/.test(text)) return CHINESE_DIGITS[text];
  const match = /^([一二兩三四五六七八九])?十([一二三四五六七八九])?$/.exec(text);
  if (!match) return null;
  return (match[1] ? CHINESE_DIGITS[match[1]] : 1) * 10 + (match[2] ? CHINESE_DIGITS[match[2]] : 0);
}

const stopChar = (char) => isStop(char) || MATCH_STOP.has(char);

function unitSpec(key) {
  if (key.startsWith('g')) return [KIND.CONCEPT, 3];
  return UNITS[key];
}

/**
 * Map<key, { kind, weight }> for a question. Glossary terms are found first (第三正規化 and
 * 3NF are terms, not numbers), then numbers, then content bigrams of what is left.
 */
function questionUnits(text) {
  const prepared = canonicalText(text).replace(LETTER_NUMBER, '$1 $2');
  const units = new Map();
  const add = (key, kind, weight) => {
    if (!units.has(key)) units.set(key, { kind, weight });
  };
  const covered = new Array(prepared.length).fill(false);
  const cover = (from, to) => {
    for (let i = from; i < to; i += 1) covered[i] = true;
  };
  const free = (from, to) => {
    for (let i = from; i < to; i += 1) if (covered[i]) return false;
    return true;
  };
  for (const match of findGlossaryMatches(prepared, SURFACES)) {
    cover(match.start, match.end);
    for (const key of match.group.keys) {
      const [kind, weight] = unitSpec(key);
      add(key, kind, weight);
    }
  }
  for (const match of prepared.matchAll(NUMBERED)) {
    const at = match.index + match[0].length - match[1].length;
    const value = chineseNumber(match[1]);
    if (value === null || !free(at, at + match[1].length)) continue;
    add(`n:${value}`, KIND.NUMBER, 2);
    cover(at, at + match[1].length);
  }
  for (const match of prepared.matchAll(/\d+/g)) {
    if (!free(match.index, match.index + match[0].length)) continue;
    add(`n:${Number(match[0])}`, KIND.NUMBER, 2);
    cover(match.index, match.index + match[0].length);
  }
  for (const match of prepared.matchAll(TOKEN)) {
    const token = match[0];
    const start = match.index;
    if (LATIN.test(token)) {
      // Digits are numbers by now: the letters left over are the word (4nf -> 4 + nf).
      for (const part of token.matchAll(/[a-z]+/g)) {
        const from = start + part.index;
        if (part[0].length > 1 && !STOPWORDS.has(part[0]) && free(from, from + part[0].length)) add(`t:${part[0]}`, KIND.TERM, 1);
      }
      continue;
    }
    if (token.length === 1) {
      if (free(start, start + 1) && !stopChar(token)) add(`t:${token}`, KIND.TERM, 1);
      continue;
    }
    for (let i = 0; i + 1 < token.length; i += 1) {
      const a = token[i];
      const b = token[i + 1];
      if (!free(start + i, start + i + 2)) continue;
      if ((stopChar(a) || stopChar(b)) && !STOP_CHAR_WORDS.has(a + b)) continue;
      if (FILLER.has(a + b)) continue;
      add(`t:${a}${b}`, KIND.TERM, 1);
    }
  }
  return units;
}

/** Overlap needed for the teacher's answer to be served without asking the AI. */
const CONFIDENT_BACK = 0.7;
const CONFIDENT_FORWARD = 0.6;
/** Overlap for "老師回答過相似的問題". */
const RELATED_SCORE = 0.4;
const RELATED_SHARED = 2;

/** Kinds the student's question may only have when the teacher's has them too, and back. */
const STUDENT_NEEDS = new Set([KIND.INTENT, KIND.NUMBER]);
const TEACHER_NEEDS = new Set([KIND.CONCEPT, KIND.NUMBER]);

/**
 * student, teacher: questionUnits(). Returns { score, shared, confident }: score is the
 * weighted Dice overlap (1 = same units), confident applies the rules in the header.
 */
function compareUnits(student, teacher) {
  let shared = 0;
  let studentWeight = 0;
  let teacherWeight = 0;
  let confident = true;
  for (const [key, unit] of student) {
    studentWeight += unit.weight;
    if (STUDENT_NEEDS.has(unit.kind) && !teacher.has(key)) confident = false;
  }
  for (const [key, unit] of teacher) {
    teacherWeight += unit.weight;
    const other = student.get(key);
    if (other) shared += Math.min(other.weight, unit.weight);
    else if (TEACHER_NEEDS.has(unit.kind)) confident = false;
  }
  if (!shared) return { score: 0, shared: 0, confident: false };
  const back = shared / teacherWeight;
  const forward = shared / studentWeight;
  const score = (2 * back * forward) / (back + forward);
  confident = confident && back >= CONFIDENT_BACK && forward >= CONFIDENT_FORWARD;
  return { score: Number(score.toFixed(4)), shared, confident };
}

function compareQuestions(studentText, teacherText) {
  return compareUnits(questionUnits(studentText), questionUnits(teacherText));
}

module.exports = {
  questionUnits,
  compareUnits,
  compareQuestions,
  chineseNumber,
  RELATED_SCORE,
  RELATED_SHARED,
  KIND,
};
