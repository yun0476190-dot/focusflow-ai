'use strict';

/**
 * Demo lecture transcripts (written for this project). Each video is split into ~45 s
 * segments like the AI Pipeline would produce, so retrieval, citations and the short-script
 * arc ("但是 / 其實" turns) can be demonstrated without running Whisper.
 */
module.exports = {
  courses: [
    {
      key: 'db',
      title: '資料庫系統',
      description: '從關聯式模型、SQL、正規化到索引與交易，建立設計與使用資料庫的完整觀念。',
      // Sample database for 程式練習 and the AI's SQL examples (the tables the lectures talk about).
      sandbox: {
        sqlEnabled: true,
        sqlSetup: [
          '-- 資料庫系統範例資料庫：系所、學生、課程、選課（第 1～3 講的例子）',
          'CREATE TABLE 系所 (',
          '  系所代碼 TEXT PRIMARY KEY,',
          '  系所名稱 TEXT NOT NULL,',
          '  系主任 TEXT',
          ');',
          'CREATE TABLE 學生 (',
          '  學號 TEXT PRIMARY KEY,',
          '  姓名 TEXT NOT NULL,',
          '  系所代碼 TEXT REFERENCES 系所(系所代碼),',
          '  入學年 INTEGER',
          ');',
          'CREATE TABLE 課程 (',
          '  課號 TEXT PRIMARY KEY,',
          '  課名 TEXT NOT NULL,',
          '  學分 INTEGER NOT NULL',
          ');',
          'CREATE TABLE 選課 (',
          '  學號 TEXT REFERENCES 學生(學號),',
          '  課號 TEXT REFERENCES 課程(課號),',
          '  成績 INTEGER,',
          '  PRIMARY KEY (學號, 課號)',
          ');',
          "INSERT INTO 系所 VALUES ('CS', '資訊工程學系', '陳志明'), ('IM', '資訊管理學系', '林美惠'), ('EE', '電機工程學系', '黃建國');",
          "INSERT INTO 學生 VALUES ('S001', '王小明', 'CS', 2023), ('S002', '李小華', 'IM', 2023), ('S003', '張大同', 'CS', 2024),",
          "  ('S004', '陳怡君', 'EE', 2024), ('S005', '林志豪', 'IM', 2022), ('S006', '黃雅婷', 'CS', 2022), ('S007', '吳佳穎', 'EE', 2024);",
          "INSERT INTO 課程 VALUES ('DB101', '資料庫系統', 3), ('PY101', 'Python 程式設計', 3), ('DS201', '資料結構', 3), ('NT301', '計算機網路', 2);",
          "INSERT INTO 選課 VALUES ('S001', 'DB101', 88), ('S001', 'PY101', 92), ('S002', 'DB101', 75), ('S002', 'DS201', 81),",
          "  ('S003', 'DB101', 64), ('S003', 'PY101', 58), ('S004', 'NT301', 90), ('S005', 'DB101', 95), ('S005', 'DS201', 70),",
          "  ('S006', 'PY101', 85), ('S006', 'NT301', 77);",
        ].join('\n'),
      },
      status: 'published',
      videos: [
        {
          title: '第 1 講：關聯式資料庫與 SQL 基礎',
          week: 1,
          lesson: 1,
          segments: [
            '各位同學好，今天是資料庫系統的第一堂課。我們先來談什麼是資料庫：資料庫是一群有組織、可以被共享的資料集合，而資料庫管理系統 DBMS 則是用來建立、查詢與維護這些資料的軟體。',
            '關聯式資料庫把資料存成一張一張的表格，也就是關聯。表格的每一列叫做一筆紀錄或值組，每一欄叫做屬性。例如學生表格可以有學號、姓名、系所三個欄位。',
            '每張表都需要主鍵，主鍵是能唯一識別每一筆資料的欄位，例如學號。主鍵不能重複也不能是空值。如果一張表的欄位參考到另一張表的主鍵，這個欄位就叫做外來鍵。',
            '很多同學以為外來鍵只是方便查詢用的欄位，但是其實外來鍵最重要的功能是維持參考完整性：資料庫會檢查你填的值在被參考的表格裡真的存在，避免出現指向不存在資料的孤兒紀錄。',
            'SQL 是操作關聯式資料庫的標準語言。最常用的是 SELECT 查詢，基本格式是 SELECT 欄位 FROM 表格 WHERE 條件。WHERE 用來過濾資料列，例如找出資訊系的學生。',
            '當資料分散在多張表時就需要 JOIN。INNER JOIN 只保留兩邊都對得上的資料，LEFT JOIN 則會保留左邊表格的全部資料，右邊對不到的欄位會補成 NULL。',
            'GROUP BY 可以把資料分組後做彙總，搭配 COUNT、SUM、AVG 等聚合函數。要注意對分組後的結果做條件篩選要用 HAVING，不是 WHERE，因為 WHERE 是在分組之前執行的。',
            '最後提醒大家，SQL 的執行順序是 FROM、WHERE、GROUP BY、HAVING、SELECT、ORDER BY，跟我們書寫的順序不一樣。理解這個順序，很多看似奇怪的錯誤就能想通了。',
          ],
        },
        {
          title: '第 2 講：正規化（1NF、2NF、3NF）',
          week: 2,
          lesson: 1,
          segments: [
            '這一講我們要談正規化。正規化的目的是減少資料重複，避免新增、刪除、修改時產生異常，例如同一個系所名稱存了好幾次，改的時候漏改一筆就不一致了。',
            '第一正規化 1NF 要求每個欄位都是不可再分割的單一值。像是在電話欄位裡存「0912、0933」兩支號碼，就違反了 1NF，應該拆成另一張電話表。',
            '第二正規化 2NF 建立在 1NF 之上，要求所有非鍵屬性都完全函數相依於整個主鍵。這個問題只會出現在複合主鍵，如果某個欄位只相依於主鍵的一部分，就是部分相依，要拆表。',
            '第三正規化 3NF 則要求消除遞移相依：非鍵屬性不能透過另一個非鍵屬性間接相依於主鍵。例如學生表裡有系所代碼，又存了系主任姓名，系主任其實是相依於系所，應該移到系所表。',
            '很多人以為正規化做得越徹底越好，但是其實過度正規化會讓查詢需要大量 JOIN，效能反而變差。實務上常在報表或讀取量大的地方刻意反正規化，用一點重複換取查詢速度。',
            '判斷要不要拆表，最好的工具是函數相依。如果知道 A 的值就一定能決定 B 的值，我們說 B 函數相依於 A，寫成 A 箭頭 B。把所有函數相依列出來，正規化的步驟就很清楚了。',
            '舉個例子，選課表有學號、課號、成績、課名。學號加課號決定成績，但課號單獨就決定課名，這是部分相依，所以要把課號與課名拆到課程表，選課表只留學號、課號、成績。',
            '總結一下：1NF 處理多值欄位，2NF 處理部分相依，3NF 處理遞移相依。設計資料表時先做到 3NF，再依實際效能需求決定是否反正規化。',
          ],
        },
        {
          title: '第 3 講：索引與交易（ACID）',
          week: 3,
          lesson: 1,
          segments: [
            '今天談兩個跟效能和正確性有關的主題：索引與交易。先講索引，索引就像書最後面的索引頁，讓資料庫不用從頭到尾掃描整張表就能找到資料。',
            '最常見的索引結構是 B+ 樹，它是平衡的多路搜尋樹，查詢、插入、刪除都是對數時間，而且葉節點串成鏈結串列，很適合範圍查詢，例如找出成績介於 80 到 90 分的學生。',
            '很多同學覺得既然索引能加速查詢，那就每個欄位都建索引，但是其實索引不是免費的：每次新增、修改、刪除資料都要同步維護索引，索引越多寫入越慢，也會占用更多空間。',
            '所以建索引要看查詢模式：經常出現在 WHERE、JOIN、ORDER BY 的欄位才值得建。像性別這種只有少數幾種值的低選擇性欄位，建索引的效益通常很低。',
            '接著談交易。交易是一組必須一起成功或一起失敗的操作，最經典的例子是轉帳：A 帳戶扣款和 B 帳戶入帳必須同時完成，不能只做一半。',
            '交易要滿足 ACID 四個特性。原子性 Atomicity：全部完成或全部不做。一致性 Consistency：交易前後資料都要符合規則。隔離性 Isolation：同時執行的交易互不干擾。持久性 Durability：提交後的結果不會因當機而消失。',
            '隔離性做得不好會出現髒讀、不可重複讀和幻讀等問題。資料庫提供不同的隔離等級，等級越高越安全，但是並行效能越差，要依應用需求取捨。',
            '最後補充，資料庫靠預寫式日誌 WAL 來實現原子性與持久性：修改資料前先把變更寫進日誌，當機重啟後就能依日誌重做已提交的交易、復原未完成的交易。',
          ],
        },
      ],
    },
    {
      key: 'py',
      title: 'Python 程式設計',
      description: '以實作帶你掌握 Python 的資料型態、流程控制與函式。',
      sandbox: { pythonEnabled: true },
      status: 'published',
      videos: [
        {
          title: '第 1 講：串列與迴圈',
          week: 1,
          lesson: 1,
          segments: [
            'Python 的串列 list 是可以存放多個值的有序容器，用中括號建立，例如 scores 等於 80、92、75。串列可以用索引取值，索引從 0 開始，負數索引代表從後面數回來。',
            'for 迴圈可以逐一走訪串列中的每個元素。如果同時需要索引和值，可以用 enumerate；需要一串數字時則用 range，例如 range(5) 會產生 0 到 4。',
            '很多初學者以為在迴圈裡邊走訪邊刪除串列元素沒問題，但是其實這會讓索引錯位而漏掉元素。正確做法是走訪副本，或用串列生成式建立一個新的串列。',
            '串列生成式是 Python 的特色寫法，例如中括號 x 乘 2 for x in scores if x 大於 60，可以一行完成過濾與轉換，比傳統迴圈更簡潔易讀。',
          ],
        },
      ],
    },
  ],
  questions: [
    { course: 'db', text: '外來鍵的作用是什麼？' },
    { course: 'db', text: '外來鍵是做什麼用的' },
    { course: 'db', text: '什麼是參考完整性' },
    { course: 'db', text: '正規化一定越多越好嗎？' },
    { course: 'db', text: '第三正規化是什麼？' },
    { course: 'db', text: '索引是不是建越多越好' },
    { course: 'db', text: 'ACID 是什麼意思？' },
    { course: 'db', text: 'WHERE 跟 HAVING 差在哪？' },
  ],
  // Teacher-certified answers (老師認證): course logistics the lectures do not cover. Students
  // get them for other wordings too (期末考會考什麼), free, and see them under 常見問題.
  // Not 期中考 / 作業: the answer-quality eval checks that the AI declines those.
  certifiedAnswers: [
    {
      course: 'db',
      question: '期末考考哪些範圍？',
      answer: '第 1–3 講都會考，重點是**外來鍵與參考完整性**、**正規化（到 3NF）**和**交易的 ACID**。\n\n可以帶一張 A4 手寫小抄。',
      aliases: ['期末考會考到第幾講？'],
    },
    {
      course: 'db',
      question: '期末報告幾個人一組？',
      answer: '2 到 3 人一組，第 10 週前把組員名單寄給助教；找不到組員的同學，助教會幫忙安排。',
      aliases: ['期末報告可以一個人做嗎？'],
    },
  ],
};
