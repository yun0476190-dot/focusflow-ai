'use strict';

/**
 * Built-in synonym groups for retrieval (database, programming and common CS terms).
 *
 * A question that names any surface of a group is searched with every surface of it, so
 * "foreign key 有什麼用" finds the lecture that says 外來鍵, and "B+ tree" finds "B+ 樹".
 * A group the course never mentions is still useful: it tells retrieval that the question
 * asks about a concept the lectures do not cover (子查詢, stored procedure, ...).
 *
 * The first surface is the preferred wording (Taiwan usage); it is what the search text is
 * expanded with. Surfaces are matched on canonical text (see canonicalText): case and width
 * folded, no spaces next to CJK characters. Latin surfaces only match whole words.
 */
const GROUPS = [
  // Databases
  ['資料庫', 'database', 'databases', '數據庫'],
  ['資料庫管理系統', 'dbms', 'database management system'],
  ['關聯式資料庫', 'relational database', 'rdbms', '關係型資料庫', '關聯資料庫', '關係資料庫'],
  ['資料表', '表格', 'table', 'tables', '數據表'],
  ['欄位', 'column', 'columns', 'field', 'fields', '字段'],
  ['資料列', '紀錄', '記錄', 'row', 'rows', 'record', 'records'],
  ['值組', '元組', 'tuple', 'tuples', '序組'],
  ['屬性', 'attribute', 'attributes'],
  ['主鍵', 'primary key', 'pk', '主索引鍵', '主關鍵字'],
  ['外來鍵', '外鍵', 'foreign key', 'foreign keys', 'fk', '外部鍵', '外部索引鍵'],
  ['複合主鍵', 'composite key', '複合鍵', '組合鍵', '組合主鍵'],
  ['候選鍵', 'candidate key', '候選索引鍵'],
  ['超鍵', 'super key', 'superkey'],
  ['參考完整性', 'referential integrity', '參照完整性'],
  ['空值', 'null'],
  ['正規化', 'normalization', 'normalize', '規範化', '正規形式'],
  ['反正規化', 'denormalization', 'denormalize', '去正規化'],
  ['第一正規化', '1nf', 'first normal form', '第一正規形式', '第一範式'],
  ['第二正規化', '2nf', 'second normal form', '第二正規形式', '第二範式'],
  ['第三正規化', '3nf', 'third normal form', '第三正規形式', '第三範式'],
  ['bcnf', 'boyce-codd normal form', 'boyce codd'],
  ['函數相依', 'functional dependency', 'functional dependencies', '函數依賴', '函式相依'],
  ['部分相依', 'partial dependency', '部分依賴', '部分函數相依'],
  ['遞移相依', 'transitive dependency', '傳遞相依', '傳遞依賴', '遞移依賴'],
  ['索引', 'index', 'indexes', 'indices', 'indexing'],
  ['b+樹', 'b+ tree', 'b+tree', 'bplus tree', 'b plus tree'],
  ['叢集索引', 'clustered index', '聚簇索引', '叢集式索引'],
  ['選擇性', 'selectivity'],
  ['全表掃描', 'full table scan', 'table scan', '全表掃瞄'],
  ['範圍查詢', 'range query', 'range queries'],
  ['交易', 'transaction', 'transactions', '事務'],
  ['原子性', 'atomicity', '不可分割性'],
  ['一致性', 'consistency'],
  ['隔離性', 'isolation'],
  ['持久性', 'durability', '永久性'],
  ['隔離等級', 'isolation level', 'isolation levels', '隔離層級', '隔離級別'],
  ['髒讀', 'dirty read', 'dirty reads', '臟讀'],
  ['不可重複讀', 'non-repeatable read', 'nonrepeatable read', 'non repeatable read'],
  ['幻讀', 'phantom read', 'phantom reads', '幻影讀取'],
  ['並行', 'concurrency', 'concurrent', '並發', '併發', '同時存取'],
  ['死結', 'deadlock', 'deadlocks', '死鎖'],
  ['鎖定', 'locking', 'lock', 'locks'],
  ['預寫式日誌', 'write-ahead log', 'write ahead log', 'wal', '預寫日誌', '預寫式記錄'],
  ['提交', 'commit', 'committed'],
  ['回滾', 'rollback', 'roll back', '撤銷交易'],
  ['sql', '結構化查詢語言'],
  ['查詢', 'query', 'queries', 'select'],
  ['子查詢', 'subquery', 'subqueries', 'sub-query', 'sub query', '巢狀查詢', 'nested query'],
  ['合併查詢', 'join', 'joins', '表格合併', '連接查詢', '連結查詢'],
  ['內部合併', 'inner join', '內連接', '內部連接', '內合併'],
  ['左外部合併', 'left join', 'left outer join', '左連接', '左外連接', '左合併'],
  ['右外部合併', 'right join', 'right outer join', '右連接', '右外連接'],
  ['分組', 'group by', '群組化'],
  ['聚合函數', 'aggregate function', 'aggregate functions', '彙總函數', '聚合函式', '彙總函式', '集合函數'],
  ['排序', 'order by', 'sorting', 'sort'],
  ['檢視表', 'view', 'views', '視圖', '檢視資料表'],
  ['預存程序', 'stored procedure', 'stored procedures', '存儲過程', '儲存程序', '預存程式'],
  ['觸發器', 'trigger', 'triggers', '觸發程序'],
  ['綱要', 'schema', 'schemas', '結構描述'],
  ['實體關係圖', 'er diagram', 'erd', 'er圖', 'e-r圖', '實體關聯圖', 'er model', '實體關係模型'],
  ['實體', 'entity', 'entities'],
  ['基數', 'cardinality'],
  ['非關聯式資料庫', 'nosql', '非關係型資料庫', '非關聯資料庫'],
  ['雜湊', 'hash', 'hashing', '哈希', '散列'],
  ['資料型態', 'data type', 'data types', '資料類型', '數據類型'],
  ['預設值', 'default value'],
  ['約束', 'constraint', 'constraints', '限制條件', '條件約束'],
  ['唯一性', 'unique', 'uniqueness', '唯一值'],

  // Programming
  ['串列', 'list', 'lists', '列表', '清單'],
  ['串列生成式', 'list comprehension', 'list comprehensions', '列表推導式', '串列推導式', '列表生成式', '串列綜合表達式'],
  ['字典', 'dict', 'dictionary', 'dictionaries', '辭典'],
  ['集合', 'set', 'sets'],
  ['迴圈', 'loop', 'loops', '回圈', '循環'],
  ['變數', 'variable', 'variables', '變量'],
  ['函式', '函數', 'function', 'functions', 'func'],
  ['參數', 'parameter', 'parameters', 'argument', 'arguments', '引數'],
  ['回傳值', 'return value', '返回值', '傳回值'],
  ['字串', 'string', 'strings', 'str', '字符串'],
  ['整數', 'integer', 'integers', 'int'],
  ['浮點數', 'float', 'floating point', 'floats'],
  ['布林', 'boolean', 'bool', '布爾', '布林值'],
  ['類別', 'class', 'classes'],
  ['物件', 'object', 'objects'],
  ['物件導向', 'object-oriented', 'object oriented', 'oop', '面向對象', '物件導向程式設計'],
  ['繼承', 'inheritance', 'inherit'],
  ['例外', 'exception', 'exceptions', '異常', '例外處理', 'exception handling'],
  ['模組', 'module', 'modules', '模塊'],
  ['套件', 'package', 'packages', '函式庫', 'library', 'libraries'],
  ['匯入', 'import', 'imports', '導入'],
  ['切片', 'slice', 'slicing', 'slices'],
  ['遞迴', 'recursion', 'recursive', '遞歸'],
  ['演算法', 'algorithm', 'algorithms', '算法'],
  ['時間複雜度', 'time complexity', 'big o', 'big-o'],
  ['陣列', 'array', 'arrays', '數組'],
  ['指標', 'pointer', 'pointers', '指針'],
  ['堆疊', 'stack', 'stacks'],
  ['佇列', 'queue', 'queues', '隊列'],
  ['鏈結串列', 'linked list', 'linked lists', '鏈表', '連結串列'],
  ['二元樹', 'binary tree', 'binary trees', '二叉樹'],
  ['二元搜尋樹', 'binary search tree', 'bst', '二叉搜索樹', '二元搜索樹'],
  ['雜湊表', 'hash table', 'hash map', 'hashmap', '哈希表', '散列表'],
  ['直譯器', 'interpreter', '解釋器', '解譯器'],
  ['編譯器', 'compiler', '編譯程式'],
  ['除錯', 'debug', 'debugging', '偵錯', '調試'],
  ['語法錯誤', 'syntax error', 'syntaxerror'],
  ['縮排', 'indentation', 'indent', '縮進'],
  ['註解', 'comment', 'comments', '註釋'],
  ['生成器', 'generator', 'generators', '產生器'],
  ['裝飾器', 'decorator', 'decorators', '修飾器'],
  ['匿名函式', 'lambda', '匿名函數'],
  ['條件判斷', 'if else', 'if-else', '條件式', '條件語句'],
  ['迭代', 'iteration', 'iterate', 'iterator', '疊代', '迭代器'],
];

const LATIN_EDGE = /[a-z0-9]/;
const CJK = '぀-ヿ㐀-䶿一-鿿가-힯豈-﫿';
const CJK_CHAR = new RegExp(`[${CJK}]`);

/**
 * Canonical text for matching: NFKC (full-width letters and punctuation become ASCII),
 * lower case, single spaces, and no spaces next to CJK characters, so "B+ 樹", "B+樹" and
 * "Ｂ＋ 樹" are the same string while "foreign key" keeps its word break.
 */
function canonicalText(text) {
  return String(text || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(new RegExp(` (?=[${CJK}])`, 'g'), '')
    .replace(new RegExp(`(?<=[${CJK}]) `, 'g'), '')
    .trim();
}

const groups = GROUPS.map((surfaces, id) => ({
  id,
  preferred: canonicalText(surfaces[0]),
  surfaces: [...new Set(surfaces.map(canonicalText))],
}));

for (const group of groups) {
  for (const surface of group.surfaces) {
    if ([...surface].length < 2) throw new Error(`glossary surface too short: ${surface}`);
  }
}

/** Every surface of `groupList`, longest first, so 複合主鍵 wins over 主鍵 and left join over join. */
function compileSurfaces(groupList) {
  return groupList.flatMap((group) => group.surfaces.map((surface) => ({ surface, group }))).sort((a, b) => b.surface.length - a.surface.length);
}
const SURFACES = compileSurfaces(groups);

/** Bigrams of every CJK surface: words a typo may have been aiming at. */
const KNOWN_BIGRAMS = new Set();
for (const { surface } of SURFACES) {
  const chars = [...surface];
  for (let i = 0; i + 1 < chars.length; i += 1) {
    if (CJK_CHAR.test(chars[i]) && CJK_CHAR.test(chars[i + 1])) KNOWN_BIGRAMS.add(chars[i] + chars[i + 1]);
  }
}
const LATIN_WORDS = new Set(SURFACES.flatMap(({ surface }) => surface.match(/[a-z0-9]+/g) || []));

/** True when `surface` occurs at `index` of `text` as a whole word (Latin edges only). */
function wholeAt(text, index, surface) {
  if (LATIN_EDGE.test(surface[0]) && index > 0 && LATIN_EDGE.test(text[index - 1])) return false;
  const end = index + surface.length;
  if (LATIN_EDGE.test(surface[surface.length - 1]) && end < text.length && LATIN_EDGE.test(text[end])) return false;
  return true;
}

/** Number of whole-word occurrences of `surface` in canonical `text`. */
function countOccurrences(text, surface) {
  let count = 0;
  for (let at = text.indexOf(surface); at !== -1; at = text.indexOf(surface, at + 1)) {
    if (wholeAt(text, at, surface)) count += 1;
  }
  return count;
}

/**
 * Glossary terms in canonical `text`, longest match first and without overlaps:
 * [{ start, end, surface, group }] in text order. surfaces: compileSurfaces() of other groups.
 */
function findGlossaryMatches(text, surfaces = SURFACES) {
  const taken = new Array(text.length).fill(false);
  const matches = [];
  for (const { surface, group } of surfaces) {
    for (let at = text.indexOf(surface); at !== -1; at = text.indexOf(surface, at + 1)) {
      const end = at + surface.length;
      if (!wholeAt(text, at, surface)) continue;
      let free = true;
      for (let i = at; i < end && free; i += 1) free = !taken[i];
      if (!free) continue;
      for (let i = at; i < end; i += 1) taken[i] = true;
      matches.push({ start: at, end, surface, group });
    }
  }
  return matches.sort((a, b) => a.start - b.start);
}

module.exports = {
  canonicalText,
  compileSurfaces,
  findGlossaryMatches,
  countOccurrences,
  KNOWN_BIGRAMS,
  LATIN_WORDS,
  GLOSSARY_GROUPS: groups,
  CJK_RANGES: CJK,
};
