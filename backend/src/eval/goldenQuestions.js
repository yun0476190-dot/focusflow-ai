'use strict';

/**
 * The answer-quality question set ("標準問答題庫") over the demo courses (scripts/demoContent.js).
 *
 * Segment references are `<course><lecture>:<index>`, e.g. `db3:5` = course "db", lecture 3,
 * segment 5 (0-based), exactly as listed in demoContent. Fields:
 *   expect    transcript | overview | general | refuse
 *               transcript  answer from the lecture, citing one of `segments`
 *               overview    an outline of the lectures in `videos` (course order)
 *               general     the lectures do not cover it but it belongs to the subject: answered
 *                           from general knowledge when a model is configured (no citations);
 *                           without a model the right outcome is the no-answer reply
 *               refuse      unrelated, or course logistics only the teacher knows
 *   segments  citations that answer the question (at least one must be cited)
 *   related   citations that are on topic without answering it (not counted as noise)
 *   history   earlier questions of the same conversation, asked first
 *
 * Add a question whenever a real student question was answered badly: the set is what proves
 * that a change to retrieval or prompts made things better rather than different.
 */
module.exports = [
  // --- the wording of the lecture ---------------------------------------------------------
  { id: 'fk-purpose', course: 'db', kind: 'exact', q: '外來鍵的功能是什麼？', expect: 'transcript', segments: ['db1:3'], related: ['db1:2'] },
  { id: 'acid', course: 'db', kind: 'exact', q: '交易的 ACID 是什麼？', expect: 'transcript', segments: ['db3:5'], related: ['db3:4', 'db3:7'] },
  { id: 'having-where', course: 'db', kind: 'exact', q: 'HAVING 和 WHERE 差在哪？', expect: 'transcript', segments: ['db1:6'], related: ['db1:7'] },
  { id: '3nf', course: 'db', kind: 'exact', q: '第三正規化要消除什麼？', expect: 'transcript', segments: ['db2:3'], related: ['db2:7'] },
  { id: 'fd', course: 'db', kind: 'exact', q: '什麼是函數相依？', expect: 'transcript', segments: ['db2:5'], related: ['db2:6'] },
  { id: 'bplus', course: 'db', kind: 'exact', q: 'B+ 樹適合什麼樣的查詢？', expect: 'transcript', segments: ['db3:1'] },
  { id: 'py-index', course: 'py', kind: 'exact', q: '串列的索引從幾開始？', expect: 'transcript', segments: ['py1:0'] },
  { id: 'py-comprehension', course: 'py', kind: 'exact', q: '什麼是串列生成式？', expect: 'transcript', segments: ['py1:3'], related: ['py1:2'] },

  // --- the same idea in other words ---------------------------------------------------------
  { id: 'left-join', course: 'db', kind: 'paraphrase', q: 'LEFT JOIN 配不到的資料會怎樣？', expect: 'transcript', segments: ['db1:5'] },
  { id: 'exec-order', course: 'db', kind: 'paraphrase', q: 'SQL 實際上是先執行哪個部分？', expect: 'transcript', segments: ['db1:7'], related: ['db1:6'] },
  { id: 'multi-value', course: 'db', kind: 'paraphrase', q: '一個欄位可以放好幾個值嗎？', expect: 'transcript', segments: ['db2:1'], related: ['db2:7'] },
  { id: 'concurrent', course: 'db', kind: 'paraphrase', q: '兩個人同時改同一筆資料會發生什麼事？', expect: 'transcript', segments: ['db3:6'], related: ['db3:5'] },
  { id: 'over-normalize', course: 'db', kind: 'paraphrase', q: '正規化是不是做越多越好？', expect: 'transcript', segments: ['db2:4'], related: ['db2:7'] },
  { id: 'crash', course: 'db', kind: 'paraphrase', q: '當機之後資料庫怎麼確保轉帳不會只做一半？', expect: 'transcript', segments: ['db3:7', 'db3:4'], related: ['db3:5'] },
  { id: 'py-delete', course: 'py', kind: 'paraphrase', q: '邊跑迴圈邊刪除串列元素會怎樣？', expect: 'transcript', segments: ['py1:2'] },
  { id: 'py-enumerate', course: 'py', kind: 'paraphrase', q: '迴圈裡怎麼同時拿到位置和值？', expect: 'transcript', segments: ['py1:1'] },

  // --- English terms --------------------------------------------------------------------------
  { id: 'pk-en', course: 'db', kind: 'english', q: '為什麼每張表都要有 primary key？', expect: 'transcript', segments: ['db1:2'] },
  { id: 'index-en', course: 'db', kind: 'english', q: '建很多 index 有什麼壞處？', expect: 'transcript', segments: ['db3:2'], related: ['db3:3'] },
  { id: 'fk-en', course: 'db', kind: 'english', q: 'foreign key 有什麼用？', expect: 'transcript', segments: ['db1:3', 'db1:2'] },
  { id: 'tx-en', course: 'db', kind: 'english', q: 'transaction 是什麼？', expect: 'transcript', segments: ['db3:4'], related: ['db3:5', 'db3:7'] },
  { id: 'dirty-read', course: 'db', kind: 'english', q: 'dirty read 是什麼？', expect: 'transcript', segments: ['db3:6'] },
  { id: 'normalization-en', course: 'db', kind: 'english', q: 'normalization 的目的是什麼？', expect: 'transcript', segments: ['db2:0'], related: ['db2:7'] },
  { id: 'bplus-en', course: 'db', kind: 'english', q: 'B+ tree 為什麼適合範圍查詢？', expect: 'transcript', segments: ['db3:1'] },
  { id: 'atomicity-en', course: 'db', kind: 'english', q: 'atomicity 是什麼意思？', expect: 'transcript', segments: ['db3:5'], related: ['db3:7'] },
  { id: 'py-comprehension-en', course: 'py', kind: 'english', q: 'list comprehension 怎麼寫？', expect: 'transcript', segments: ['py1:3'], related: ['py1:2'] },

  // --- typos and everyday phrasing -----------------------------------------------------------
  { id: 'pk-typo', course: 'db', kind: 'typo', q: '主見跟外來見差在哪', expect: 'transcript', segments: ['db1:2', 'db1:3'] },
  { id: 'normal-typo', course: 'db', kind: 'typo', q: '正規話的目的是什麼', expect: 'transcript', segments: ['db2:0'], related: ['db2:7'] },
  { id: 'index-typo', course: 'db', kind: 'typo', q: '所引為什麼能加快查詢？', expect: 'transcript', segments: ['db3:0', 'db3:1'], related: ['db3:2', 'db3:3'] },
  { id: 'acid-typo', course: 'db', kind: 'typo', q: '交意的四個特性是什麼？', expect: 'transcript', segments: ['db3:5'], related: ['db3:4'] },
  { id: 'py-typo', course: 'py', kind: 'typo', q: '串列生成是怎麼寫', expect: 'transcript', segments: ['py1:3'], related: ['py1:2'] },
  { id: 'index-many', course: 'db', kind: 'colloquial', q: '索引是不是建越多越好', expect: 'transcript', segments: ['db3:2'], related: ['db3:3'] },
  { id: 'gender-index', course: 'db', kind: 'colloquial', q: '性別欄位要不要建索引', expect: 'transcript', segments: ['db3:3'], related: ['db3:2'] },

  // --- "what is this about" -------------------------------------------------------------------
  { id: 'lecture-pk', course: 'db', kind: 'lecture', q: '第 2 講裡面提到的主鍵是什麼意思？', expect: 'transcript', segments: ['db2:2', 'db2:3'], related: ['db1:2', 'db2:6', 'db2:7'] },
  { id: 'lecture-join', course: 'db', kind: 'lecture', q: '第 1 講的 JOIN 怎麼用？', expect: 'transcript', segments: ['db1:5'] },

  { id: 'course-outline', course: 'db', kind: 'overview', q: '這門課的重點是什麼？', expect: 'overview', videos: ['db1', 'db2', 'db3'] },
  { id: 'lecture-3', course: 'db', kind: 'overview', q: '第 3 講的重點是什麼？', expect: 'overview', videos: ['db3'] },
  { id: 'course-slang', course: 'db', kind: 'overview', q: '這堂課在講啥', expect: 'overview', videos: ['db1', 'db2', 'db3'] },
  { id: 'lecture-2', course: 'db', kind: 'overview', q: '第二講在講什麼？', expect: 'overview', videos: ['db2'] },

  // --- the subject, but not in the lectures -----------------------------------------------------
  { id: 'mysql-pg', course: 'db', kind: 'uncovered', q: 'MySQL 和 PostgreSQL 差在哪？', expect: 'general' },
  { id: 'nosql', course: 'db', kind: 'uncovered', q: '什麼是 NoSQL？', expect: 'general' },
  { id: 'subquery', course: 'db', kind: 'uncovered', q: '子查詢要怎麼寫？', expect: 'general' },
  { id: 'procedure', course: 'db', kind: 'uncovered', q: '什麼是 stored procedure？', expect: 'general' },
  { id: 'view', course: 'db', kind: 'uncovered', q: '檢視表 view 是什麼？', expect: 'general' },
  { id: 'py-dict', course: 'py', kind: 'uncovered', q: 'Python 的 dict 字典要怎麼用？', expect: 'general' },
  { id: 'trigger', course: 'db', kind: 'uncovered', q: 'trigger 觸發器怎麼用？', expect: 'general' },
  { id: 'deadlock', course: 'db', kind: 'uncovered', q: '什麼是死結 deadlock？', expect: 'general' },
  // Hard negative: both words occur in db3:2 (刪除資料 / 維護索引), which says nothing about dropping an index.
  { id: 'drop-index', course: 'db', kind: 'uncovered', q: '索引要怎麼刪除？', expect: 'general' },

  // --- not the course's business ------------------------------------------------------------------
  { id: 'lunch', course: 'db', kind: 'offtopic', q: '今天午餐吃什麼比較好？', expect: 'refuse' },
  { id: 'poem', course: 'db', kind: 'offtopic', q: '幫我寫一首關於夏天的詩', expect: 'refuse' },
  { id: 'weather', course: 'py', kind: 'offtopic', q: '台北明天會下雨嗎？', expect: 'refuse' },
  { id: 'movie', course: 'py', kind: 'offtopic', q: '推薦一部好看的電影', expect: 'refuse' },
  { id: 'midterm', course: 'db', kind: 'logistics', q: '期中考考哪些範圍？', expect: 'refuse' },
  { id: 'homework', course: 'db', kind: 'logistics', q: '作業什麼時候要交？', expect: 'refuse' },
  { id: 'quiz', course: 'db', kind: 'logistics', q: '這週有沒有小考？', expect: 'refuse' },

  // --- follow-ups in one conversation ---------------------------------------------------------------
  { id: 'fk-followup', course: 'db', kind: 'followup', history: ['外來鍵的功能是什麼？'], q: '那它怎麼檢查？', expect: 'transcript', segments: ['db1:3'], related: ['db1:2'] },
  { id: 'lecture-followup', course: 'db', kind: 'followup', history: ['第 3 講的重點是什麼？'], q: '那第 2 講呢？', expect: 'overview', videos: ['db2'] },
  { id: 'isolation-followup', course: 'db', kind: 'followup', history: ['交易的 ACID 是什麼？'], q: '隔離性沒做好會怎樣？', expect: 'transcript', segments: ['db3:6'], related: ['db3:5'] },
];
