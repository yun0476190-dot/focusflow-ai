'use strict';

/**
 * The documented API surface. `npm run docs:openapi` turns this table into openapi.yaml;
 * tests/openapi.test.js fails when a route exists without documentation (or vice versa).
 *
 * auth: public | user | student | staff (teacher/admin) | admin | secret (X-Processing-Secret)
 *       | line (X-Line-Signature) | media (?token=)
 */
module.exports = [
  // system
  ['GET', '/api/health', 'System', 'public', '存活與資料庫連線檢查'],
  ['GET', '/api/config/public', 'System', 'public', '前端所需的非機密設定（LINE Basic ID、提問字數上限等）'],

  // auth
  ['POST', '/api/auth/register', 'Auth', 'public', '學生自行註冊（FR-01）', { name: '王小明', email: 'ming@example.com', password: 'Password123!' }],
  ['POST', '/api/auth/login', 'Auth', 'public', '登入：鎖定檢查→帳密→停用→角色（FR-02）', { email: 'student@focusflow.local', password: 'Student1234!', role: 'student' }],
  ['POST', '/api/auth/admin/login', 'Auth', 'public', '管理員入口登入', { email: 'admin@focusflow.local', password: 'Admin1234!' }],
  ['POST', '/api/auth/password-reset/request', 'Auth', 'public', '寄送 6 位數重設驗證碼（不洩漏帳號是否存在）', { email: 'student@focusflow.local' }],
  ['POST', '/api/auth/password-reset/confirm', 'Auth', 'public', '以驗證碼重設密碼', { email: 'student@focusflow.local', code: '123456', newPassword: 'Password123!' }],
  ['POST', '/api/auth/logout', 'Auth', 'user', '登出此裝置（前端丟棄 token）'],
  ['POST', '/api/auth/logout-all', 'Auth', 'user', '登出所有裝置：提高 tokenVersion，先前發出的 token 全部失效（包含此裝置）'],
  ['GET', '/api/auth/me', 'Auth', 'user', '目前使用者'],
  ['PATCH', '/api/auth/me', 'Auth', 'user', '更新姓名／Email（改 Email 需目前密碼）', { name: '新名字' }],
  ['POST', '/api/auth/change-password', 'Auth', 'user', '變更密碼：其他裝置的登入全部失效，回傳此裝置的新 token', { currentPassword: 'old', newPassword: 'Password123!' }],
  ['PUT', '/api/auth/me/avatar', 'Auth', 'user', '上傳頭貼（multipart: avatar，≤1 MiB，檢查實際格式）', 'multipart'],
  ['GET', '/api/auth/me/avatar', 'Auth', 'user', '取得頭貼圖片'],

  // focus
  ['GET', '/api/focus', 'Focus', 'student', '專注與打卡總覽。打卡是自動的：當天完成一次專注、看完一部影片（80%）或問 AI 一題即算（checkInReason: focus|video|question）'],
  ['POST', '/api/focus/start', 'Focus', 'student', '開始專注（1–120 分鐘；已有進行中的計時則沿用）', { minutes: 25, label: '複習' }],
  ['POST', '/api/focus/finish', 'Focus', 'student', '完成（時間到才算，並自動打卡）或放棄', { abandon: false }],
  ['PUT', '/api/focus/nag', 'Focus', 'student', '開關學習提醒（預設關閉；開啟後 18、21、23 點還沒學習會收到網站通知）', { enabled: true }],
  ['GET', '/api/focus/mode', 'Focus', 'student', '影片頁的專注模式偏好（預設關閉，記住上次的選擇）'],
  ['PUT', '/api/focus/mode', 'Focus', 'student', '開關影片頁的專注模式（只改介面，不影響學習時間計算）', { enabled: true }],

  // LINE
  ['GET', '/api/line/webhook', 'LINE', 'public', 'Webhook 探測'],
  ['POST', '/api/line/webhook', 'LINE', 'line', 'LINE Messaging API webhook（簽章驗證後立即回 200，非同步處理）'],
  ['POST', '/api/line/bind-token', 'LINE', 'student', '產生 10 分鐘一次性綁定碼（可指定課程）', { courseId: '665f0c0f2a8b4c3d2e1f0a9b' }],
  ['GET', '/api/line/status', 'LINE', 'student', 'LINE 綁定狀態與目前課程'],
  ['DELETE', '/api/line/binding', 'LINE', 'student', '解除 LINE 綁定'],
  ['PUT', '/api/line/active-course', 'LINE', 'student', '由網站切換 LINE 提問課程', { courseId: '665f0c0f2a8b4c3d2e1f0a9b' }],
  ['POST', '/api/line/simulator', 'LINE', 'student', 'LINE 模擬器：以本人的模擬 LINE 帳號送出訊息（message／postback／follow），回傳機器人的回覆（未設定 LINE 金鑰時啟用）', { type: 'message', text: '額度' }],

  // pipeline webhooks
  ['POST', '/api/internal/videos/{videoId}/processing/start', 'Pipeline', 'secret', 'queued → processing（重送冪等）'],
  ['POST', '/api/internal/videos/{videoId}/processing/complete', 'Pipeline', 'secret', 'processing → completed，清 FAQ、通知學生（重送冪等）', { durationSec: 1820 }],
  ['POST', '/api/internal/videos/{videoId}/processing/fail', 'Pipeline', 'secret', 'queued|processing → failed（保留第一次原因）', { errorCode: 'STT_FAILED', errorMessage: 'Whisper 載入失敗' }],

  // streams
  ['GET', '/api/videos/{videoId}/stream', 'Videos', 'media', '以媒體 token 串流本機影片（支援 Range 206/416）'],
  ['GET', '/api/shorts/{assetId}/stream', 'Shorts', 'media', '以媒體 token 串流短影片'],

  // courses
  ['GET', '/api/courses', 'Courses', 'user', '依角色列出課程（學生：已選且已發布）'],
  ['POST', '/api/courses', 'Courses', 'staff', '建立課程（管理員需指定 teacherId）', { title: '資料庫系統', description: '...', status: 'draft' }],
  ['POST', '/api/courses/join', 'Enrollments', 'student', '學生以教師提供的 6 碼邀請碼自行加入課程（被教師移出者不可再用邀請碼加入）', { code: 'K7M2QX' }],
  ['GET', '/api/courses/{courseId}', 'Courses', 'user', '課程資訊'],
  ['PATCH', '/api/courses/{courseId}', 'Courses', 'staff', '更新課程（狀態 draft/published/archived；aiGeneralAnswers：影片沒講的課程相關問題可用一般知識回答並標示；sandbox：程式練習，sqlSetup 是範例資料庫的 SQL，儲存前會實際執行，失敗回 400 SANDBOX_SETUP_FAILED）', { status: 'published', aiGeneralAnswers: true, sandbox: { sqlEnabled: true, pythonEnabled: false, sqlSetup: 'CREATE TABLE 學生 (學號 TEXT PRIMARY KEY, 姓名 TEXT);' } }],
  ['GET', '/api/courses/{courseId}/sandbox', 'Courses', 'user', '程式練習設定：範例資料庫的 SQL 與資料表（學生在瀏覽器執行 SQL / Python 用）'],
  ['POST', '/api/courses/{courseId}/sandbox/check', 'Courses', 'staff', '試跑範例資料庫的 SQL（不儲存）：回傳建立的資料表、欄位與筆數，或錯誤訊息', { sqlSetup: 'CREATE TABLE 學生 (學號 TEXT PRIMARY KEY, 姓名 TEXT);' }],
  ['DELETE', '/api/courses/{courseId}', 'Courses', 'staff', '刪除課程與其影片、片段、對話、修課、FAQ（保留提問與使用紀錄）'],
  ['GET', '/api/courses/{courseId}/videos', 'Courses', 'user', '課程影片（主影片＋掛載影片；學生只見已完成）'],
  ['POST', '/api/courses/{courseId}/videos', 'Videos', 'staff', '上傳單支影片（multipart: video, subtitle?(.srt/.vtt), title, week, lesson；附字幕時略過語音辨識）', 'multipart'],
  ['POST', '/api/courses/{courseId}/videos/link', 'Videos', 'staff', '以 YouTube 或影片網址新增（JSON；或 multipart: url, title, week, lesson, subtitle?(.srt/.vtt ≤5 MB)，附字幕時直接匯入、不下載影片）', { url: 'https://youtu.be/xxxxxxxxxxx', title: '第一講' }],
  ['GET', '/api/courses/{courseId}/videos/mountable', 'Videos', 'staff', '可掛載的自有影片'],
  ['POST', '/api/courses/{courseId}/videos/{videoId}/attach', 'Videos', 'staff', '掛載其他課程的影片'],
  ['DELETE', '/api/courses/{courseId}/videos/{videoId}/attach', 'Videos', 'staff', '取消掛載'],
  ['POST', '/api/courses/{courseId}/videos/{videoId}/open', 'Learning', 'user', '記錄開啟影片（video_open）'],
  ['POST', '/api/courses/{courseId}/videos/{videoId}/progress', 'Learning', 'user', '回報實際播放的區間與目前位置；播放區間涵蓋 80% 才算看完（拖曳進度條不算），回傳續播位置與觀看百分比；watchedSec 經伺服器驗證（不超過距上次計入的實際時間與影片實際前進的長度）後才計入有效學習時間（creditedSec），stopped=true 表示暫停／結束／離開或切到其他分頁，結束本段學習時間（背景分頁播放的部分仍算進看完）', { watchedSec: 15, positionSec: 315, durationSec: 1820, ranges: [[300, 315]], stopped: false, focusMode: false }],
  ['POST', '/api/courses/{courseId}/video-batches', 'Videos', 'staff', '批次上傳（multipart: videos[≤10], titles JSON 陣列）', 'multipart'],
  ['GET', '/api/courses/{courseId}/video-batches', 'Videos', 'staff', '最近的批次'],
  ['GET', '/api/courses/{courseId}/enrollments', 'Enrollments', 'staff', '修課名單'],
  ['POST', '/api/courses/{courseId}/enrollments', 'Enrollments', 'staff', '以 Email 加入學生', { email: 'student@focusflow.local' }],
  ['POST', '/api/courses/{courseId}/enrollments/import', 'Enrollments', 'staff', 'CSV 匯入（姓名, Email, 學號；新帳號密碼為學號）', 'multipart'],
  ['DELETE', '/api/courses/{courseId}/enrollments/{studentId}', 'Enrollments', 'staff', '撤銷修課（同時清除 LINE 課程範圍）'],
  ['POST', '/api/courses/{courseId}/join-code', 'Enrollments', 'staff', '產生新的課程邀請碼（舊碼立即失效）'],
  ['DELETE', '/api/courses/{courseId}/join-code', 'Enrollments', 'staff', '停用邀請碼（學生只能由教師加入）'],
  ['GET', '/api/courses/{courseId}/common-questions', 'QA', 'user', '常見問題（學生端）：課程的老師認證答案，最常被問的在前；?q= 依問題相似度與關鍵字搜尋。閱讀不扣 AI 提問次數'],
  ['GET', '/api/courses/{courseId}/faqs', 'QA', 'staff', 'FAQ 快取與老師認證答案（含其他問法、命中數）'],
  ['POST', '/api/courses/{courseId}/faqs', 'QA', 'staff', '新增老師認證答案：之後同一題的不同問法（模糊比對，例如「期中考範圍是什麼」）由 AI 直接回覆這個答案，不扣學生的 AI 次數、不受快取清除影響。aliases：其他問法（陣列或一行一個，最多 10 個）', { question: '期中考考哪些範圍？', answer: '第 1–4 講，含 JOIN 與正規化。', aliases: ['期中考會考到第幾講？'] }],
  ['DELETE', '/api/courses/{courseId}/faqs', 'QA', 'staff', '清除課程 FAQ 快取（老師認證答案保留）'],
  ['PATCH', '/api/courses/{courseId}/faqs/{faqId}', 'QA', 'staff', '改寫 FAQ 答案並標為老師認證（可一併修改其他問法 aliases；同一個問法只能屬於一題，否則 409 FAQ_WORDING_TAKEN）。withdrawn: true 撤下（AI 助教不再用它回覆、學生的常見問題不再顯示，答案與其他問法保留；只限老師認證答案，否則 409 FAQ_NOT_CERTIFIED），false 恢復', { answer: '外來鍵用來維持參考完整性……', aliases: ['foreign key 有什麼用？'], withdrawn: false }],
  ['DELETE', '/api/courses/{courseId}/faqs/{faqId}', 'QA', 'staff', '刪除單筆 FAQ（快取或老師認證答案）'],
  ['GET', '/api/courses/{courseId}/teacher-questions', 'Teacher questions', 'staff', '學生問老師的問題（直接提問與從 AI 回答轉來的；?status=open|answered|closed），含待回覆數；匿名提問不顯示學生姓名'],
  ['GET', '/api/courses/{courseId}/answer-ratings', 'QA', 'staff', '學生對 AI 回答的評價（👍／👎、說明、引用片段、對應的 FAQ 快取；?value=up|down）'],
  ['GET', '/api/courses/{courseId}/announcements', 'Announcements', 'user', '課程公告（修課學生、授課教師、管理員）'],
  ['POST', '/api/courses/{courseId}/announcements', 'Announcements', 'staff', '發布課程公告並通知所有修課學生（課程需已發布）', { title: '期中考範圍', content: '第 1–4 講，含 JOIN 與正規化', urgent: false }],
  ['DELETE', '/api/courses/{courseId}/announcements/{announcementId}', 'Announcements', 'staff', '撤回公告（一併刪除已送出的通知）'],
  ['GET', '/api/courses/{courseId}/exports/questions', 'Exports', 'staff', '下載課程提問紀錄 CSV（UTF-8 BOM，含學生評價）'],
  ['GET', '/api/courses/{courseId}/exports/students', 'Exports', 'staff', '下載課程學生學習進度 CSV'],
  ['GET', '/api/courses/{courseId}/conversations', 'Conversations', 'user', '我的對話'],
  ['POST', '/api/courses/{courseId}/conversations', 'Conversations', 'user', '新增對話', { title: '期中複習' }],
  ['GET', '/api/courses/{courseId}/short-scripts/topics', 'Short scripts', 'staff', '由學生提問聚類出的候選主題（功能旗標）'],
  ['GET', '/api/courses/{courseId}/short-scripts', 'Short scripts', 'staff', '短影片腳本列表'],
  ['POST', '/api/courses/{courseId}/short-scripts', 'Short scripts', 'staff', '建立腳本並凍結證據 E1..En', { topic: '索引是不是越多越好' }],
  ['GET', '/api/courses/{courseId}/shorts', 'Shorts', 'staff', '課程短影片（所有狀態）'],
  ['POST', '/api/courses/{courseId}/shorts', 'Shorts', 'staff', '上傳短影片成品（multipart: file, title, scriptId, aiDisclosureConfirmed, consentConfirmed）', 'multipart'],

  // batches
  ['GET', '/api/video-batches/{batchId}', 'Videos', 'staff', '批次狀態（由各影片狀態推導）'],
  ['POST', '/api/video-batches/{batchId}/retry', 'Videos', 'staff', '重試批次中失敗的影片'],

  // videos
  ['GET', '/api/videos/{videoId}', 'Videos', 'user', '影片資訊'],
  ['PATCH', '/api/videos/{videoId}', 'Videos', 'staff', '更新標題／週次', { title: '第一講（修訂）', week: 1, lesson: 2 }],
  ['DELETE', '/api/videos/{videoId}', 'Videos', 'staff', '刪除影片（先清 FAQ，失敗則 503 不刪）'],
  ['GET', '/api/videos/{videoId}/transcript', 'Videos', 'user', '逐字稿片段'],
  ['POST', '/api/videos/{videoId}/transcript/replace', 'Videos', 'staff', '逐字稿尋找與取代（重新計算向量並清除相關課程的 FAQ 快取）', { find: '外來建', replace: '外來鍵' }],
  ['PATCH', '/api/videos/{videoId}/transcript/{segmentId}', 'Videos', 'staff', '修改一段逐字稿（重新計算向量、保留修改紀錄、清除相關課程的 FAQ 快取）', { text: '外來鍵用來維持參考完整性。' }],
  ['GET', '/api/videos/{videoId}/processing', 'Videos', 'staff', '處理狀態、片段數與佇列'],
  ['PUT', '/api/videos/{videoId}/file', 'Videos', 'staff', '補上遺失的影片檔（multipart: video, subtitle?）：保留逐字稿、章節、測驗與筆記；處理失敗的影片會重新處理', 'multipart'],
  ['POST', '/api/videos/{videoId}/processing/retry', 'Videos', 'staff', 'failed → queued'],
  ['POST', '/api/videos/{videoId}/youtube/retry', 'Videos', 'staff', '重試 YouTube 上傳（僅 retrySafe）'],
  ['POST', '/api/videos/{videoId}/media-token', 'Videos', 'user', '取得本機影片播放 token'],

  // QA
  ['POST', '/api/qa/ask', 'QA', 'user', 'AI 問答（UC-04）：檢索課程片段並附影片時間點。老師認證答案（同一題的不同問法也算）直接回覆、不扣每日次數；relatedFaqs 為老師回答過的相似問題；次數用完的 429 也附 relatedFaqs', { courseId: '665f0c0f2a8b4c3d2e1f0a9b', question: '外來鍵的作用是什麼？' }],
  ['GET', '/api/qa/quota', 'QA', 'user', '今日提問額度'],
  ['GET', '/api/qa/history', 'QA', 'user', '我的提問紀錄'],
  ['GET', '/api/conversations/{conversationId}/messages', 'Conversations', 'user', '對話訊息'],
  ['POST', '/api/conversations/{conversationId}/messages', 'Conversations', 'user', '在對話中提問（含追問改寫）', { content: '那它的缺點呢？' }],
  ['POST', '/api/conversations/{conversationId}/messages/{messageId}/retry', 'Conversations', 'user', '重試失敗的回答'],
  ['PUT', '/api/conversations/{conversationId}/messages/{messageId}/rating', 'Conversations', 'user', '評價 AI 回答（up／down／null 取消；down 可附說明）', { value: 'down', comment: '引用的片段和問題無關' }],
  ['PATCH', '/api/conversations/{conversationId}', 'Conversations', 'user', '重新命名對話', { title: '期末複習' }],
  ['DELETE', '/api/conversations/{conversationId}', 'Conversations', 'user', '刪除對話'],

  // notifications & stats
  ['POST', '/api/teacher-questions', 'Teacher questions', 'student', '「問老師」：把一則 AI 回答的問題轉給授課教師（messageId 或 questionId，可附 note），或直接提問（courseId＋question ≤1000 字，可附正在看的 videoId 與秒數 atSec；不扣 AI 提問次數）。可對老師匿名；兩種合計每天 10 題', { courseId: '665f0c0f2a8b4c3d2e1f0a9a', question: '第 2 講 3NF 的例子為什麼還要再拆表？', videoId: '665f0c0f2a8b4c3d2e1f0a9c', atSec: 192, anonymous: false }],
  ['GET', '/api/teacher-questions/mine', 'Teacher questions', 'user', '我問老師的問題（直接提問與從 AI 回答轉來的）與老師的回覆（?courseId=）'],
  ['POST', '/api/teacher-questions/{teacherQuestionId}/answer', 'Teacher questions', 'staff', '回覆學生（通知學生；certify=true 時同時存成老師認證答案）', { answer: '期中考範圍是第 1–4 講。', certify: true }],
  ['POST', '/api/teacher-questions/{teacherQuestionId}/close', 'Teacher questions', 'staff', '不需回覆（不通知學生）'],

  // quizzes
  ['GET', '/api/courses/{courseId}/quizzes', 'Quizzes', 'user', '課程測驗列表。教師看到全部（含草稿）與作答統計（以每位學生第一次作答計算平均）；學生只看到發布中／已關閉的測驗與自己的最高分、作答次數'],
  ['POST', '/api/courses/{courseId}/quizzes', 'Quizzes', 'staff', '手動建立測驗草稿（questions 可先留空）', { title: '第一講隨堂測驗', videoId: '665f0c0f2a8b4c3d2e1f0a9c', questions: [{ prompt: '外來鍵的主要作用是？', options: ['加快查詢', '維持參考完整性', '壓縮資料', '建立索引'], answerIndex: 1, explanation: '外來鍵讓資料庫檢查參考的值確實存在。', videoId: '665f0c0f2a8b4c3d2e1f0a9c', startSec: 95 }] }],
  ['POST', '/api/courses/{courseId}/quizzes/generate', 'Quizzes', 'staff', 'AI 依一支影片的逐字稿出單選題，建立成草稿（count 1–10，預設 5；選項順序會打亂）。沒有語言模型時回 503 QUIZ_AI_NOT_CONFIGURED', { videoId: '665f0c0f2a8b4c3d2e1f0a9c', count: 5 }],
  ['GET', '/api/quizzes', 'Quizzes', 'student', '「測驗」頁：我修的所有課程中發布中／已關閉的測驗，附課程名稱、自己的最高分與作答次數；還沒作答的排在前面'],
  ['GET', '/api/quizzes/{quizId}', 'Quizzes', 'user', '一份測驗。教師含答案與解析；學生不含答案，但附自己的作答紀錄與最近一次的答案卷（review）'],
  ['PATCH', '/api/quizzes/{quizId}', 'Quizzes', 'staff', '修改名稱、影片或題目（questions 整份取代；已有學生作答時不能改題目，回 409 QUIZ_HAS_ATTEMPTS）', { title: '第一講小考' }],
  ['DELETE', '/api/quizzes/{quizId}', 'Quizzes', 'staff', '刪除測驗與所有作答紀錄'],
  ['POST', '/api/quizzes/{quizId}/publish', 'Quizzes', 'staff', '發布（課程需已發布、至少一題）；第一次發布時通知修課學生'],
  ['POST', '/api/quizzes/{quizId}/close', 'Quizzes', 'staff', '關閉：學生不能再作答，仍可看到自己的答案卷'],
  ['POST', '/api/quizzes/{quizId}/attempts', 'Quizzes', 'user', '交卷並批改：answers 依題目順序的選項索引（或 { questionId: 選項 }），必須全部作答。回傳分數、正解、解析與出處時間點。學生的作答會保存並可重考；教師預覽時只批改不保存（saved: false）', { answers: [1, 0, 3, 2, 1] }],
  ['GET', '/api/quizzes/{quizId}/results', 'Quizzes', 'staff', '作答結果：每題答對率與各選項人數、每位學生第一次／最高分與作答次數（以第一次作答計算答對率）'],

  // notes
  ['GET', '/api/courses/{courseId}/notes', 'Notes', 'user', '自己在這門課的影片筆記（?videoId= 只看一支影片），依影片與時間排序'],
  ['POST', '/api/courses/{courseId}/notes', 'Notes', 'user', '在影片的某個時間點記筆記（text 可空白，當作書籤；≤1000 字）', { videoId: '665f0c0f2a8b4c3d2e1f0a9c', atSec: 125.5, text: 'ACID 的 I 是隔離性' }],
  ['PATCH', '/api/notes/{noteId}', 'Notes', 'user', '修改自己的筆記（text / atSec）', { text: '隔離性：交易彼此看不到中間狀態' }],
  ['DELETE', '/api/notes/{noteId}', 'Notes', 'user', '刪除自己的筆記'],

  // lecture outline
  ['GET', '/api/videos/{videoId}/outline', 'Videos', 'user', '影片的章節（startSec + title）與重點（summary）。影片處理完成後自動整理：有語言模型時由 AI 整理，否則從逐字稿擷取；尚未整理過的影片在第一次開啟時整理。處理中的影片回 null'],
  ['PUT', '/api/videos/{videoId}/outline', 'Videos', 'staff', '教師自訂章節與重點（整份取代；startSec 可用秒數或 "MM:SS"）', { summary: ['外來鍵維持參考完整性'], chapters: [{ startSec: 0, title: '開場' }, { startSec: '05:30', title: '外來鍵' }] }],
  ['POST', '/api/videos/{videoId}/outline/regenerate', 'Videos', 'staff', '重新整理章節與重點（取代教師自訂的版本）'],

  // discussions
  ['GET', '/api/courses/{courseId}/discussions', 'Discussions', 'user', '課程討論區（置頂優先、依最後活動時間排序，每頁 30 則；?q= 搜尋標題與內容，?videoId=，?page=）'],
  ['POST', '/api/courses/{courseId}/discussions', 'Discussions', 'user', '發起討論（可附影片 videoId 與秒數 atSec；每人每天 20 則）；通知授課教師', { title: '3NF 的例子看不懂', body: '為什麼課程表還要再拆一次？', videoId: '665f0c0f2a8b4c3d2e1f0a9c', atSec: 192 }],
  ['GET', '/api/discussions/{threadId}', 'Discussions', 'user', '一則討論與全部回覆'],
  ['DELETE', '/api/discussions/{threadId}', 'Discussions', 'user', '刪除討論與其回覆（作者本人或課程教師）'],
  ['PUT', '/api/discussions/{threadId}/pin', 'Discussions', 'staff', '置頂或取消置頂', { pinned: true }],
  ['POST', '/api/discussions/{threadId}/replies', 'Discussions', 'user', '回覆（每人每天 100 則）；通知討論的作者', { body: '因為課程名稱只依賴課程代碼，不依賴整個主鍵。' }],
  ['DELETE', '/api/discussions/{threadId}/replies/{replyId}', 'Discussions', 'user', '刪除回覆（作者本人或課程教師）'],

  // study planner, weekly quiz, friends
  ['GET', '/api/study-goals', 'Study planner', 'student', '每日學習目標：查詢日期區間（?from=&to=，YYYY-MM-DD，預設本月起 42 天、最長 62 天）的目標與每天的完成數'],
  ['POST', '/api/study-goals', 'Study planner', 'student', '新增某天的學習目標（可連結已加入的課程與影片，可設定時間；每天最多 30 個）', { date: '2026-12-14', title: '複習 3NF', content: '第 2 講 03:10–18:40', startTime: '20:00' }],
  ['POST', '/api/study-goals/carry-over', 'Study planner', 'student', '把某天未完成的目標全部移到另一天（預設隔天）', { from: '2026-12-12', to: '2026-12-13' }],
  ['PATCH', '/api/study-goals/{goalId}', 'Study planner', 'student', '編輯、改日期、勾選完成（isDone）或寫註解（note）', { isDone: true, note: '看完了，但 BCNF 還不太懂' }],
  ['DELETE', '/api/study-goals/{goalId}', 'Study planner', 'student', '刪除學習目標'],
  ['GET', '/api/weekly-quizzes', 'Weekly quiz', 'student', '最近 8 週的測驗摘要，與本週、上週的起始日（週一）'],
  ['POST', '/api/weekly-quizzes/generate', 'Weekly quiz', 'student', '依這週（或上週）看過的影片段落與問過 AI 助教的問題產生 5–10 題是非題；已有就直接回傳，regenerate=true 重新出題（每週最多產生 3 次，每天最多請 AI 出題 5 次，含失敗）；沒有足夠學習紀錄回 422 NO_STUDY_MATERIAL', { week: 'current', regenerate: false }],
  ['GET', '/api/weekly-quizzes/{quizId}', 'Weekly quiz', 'student', '測驗題目（不含答案）；作答過後附上最近一次的解答與解釋'],
  ['POST', '/api/weekly-quizzes/{quizId}/attempts', 'Weekly quiz', 'student', '送出作答：每題都要回答，回傳分數與逐題解答', { answers: { '3fa91c2e': true } }],
  ['GET', '/api/friends/code', 'Friends', 'student', '我的好友代碼（FF-XXXXXX，第一次取得時產生）'],
  ['GET', '/api/friends/leaderboard', 'Friends', 'student', '自己與好友的有效學習時間排行榜（period=day／week／all，只計實際播放影片的時間），含自己的名次'],
  ['GET', '/api/watch-history', 'Learning', 'student', '觀看紀錄：看過的每支影片一筆（最近觀看在前），含所屬課程、單元週次、上次觀看時間、續播位置、觀看百分比與是否看完'],
  ['GET', '/api/friends', 'Friends', 'student', '好友與其學習進度（只含數字：本週觀看分鐘、今日目標完成數、連續打卡天數、最近一次自我複習分數，不含老師的測驗成績）、收到與送出的邀請、我自己的進度'],
  ['POST', '/api/friends/requests', 'Friends', 'student', '以好友代碼送出邀請（對方也邀請過你時直接成為好友；每 10 分鐘最多嘗試 10 次）', { code: 'FF-7K3M9Q' }],
  ['POST', '/api/friends/requests/{requestId}/accept', 'Friends', 'student', '接受收到的好友邀請'],
  ['DELETE', '/api/friends/requests/{requestId}', 'Friends', 'student', '拒絕收到的邀請，或取消自己送出的邀請'],
  ['DELETE', '/api/friends/{friendshipId}', 'Friends', 'student', '解除好友關係（雙方都不再看得到對方的進度）'],
  ['GET', '/api/notifications', 'Notifications', 'user', '通知（cursor 分頁，含未讀數）'],
  ['POST', '/api/notifications/read-all', 'Notifications', 'user', '全部標為已讀'],
  ['POST', '/api/notifications/{notificationId}/read', 'Notifications', 'user', '標為已讀'],
  ['GET', '/api/stats/student', 'Stats', 'student', '學生學習摘要'],
  ['GET', '/api/stats/teacher', 'Stats', 'staff', '教師儀表板（?courseId= 單一課程詳情）'],

  // short scripts
  ['GET', '/api/short-scripts/{scriptId}', 'Short scripts', 'staff', '腳本詳情與版本'],
  ['POST', '/api/short-scripts/{scriptId}/generate', 'Short scripts', 'staff', '產生新版本（retrieval 回饋會重抓證據）', { feedback: '開場更口語', feedbackType: 'narrative' }],
  ['POST', '/api/short-scripts/{scriptId}/review', 'Short scripts', 'staff', '核准或要求修改', { decision: 'approve', versionNo: 2 }],
  ['POST', '/api/short-scripts/{scriptId}/dismiss', 'Short scripts', 'staff', '捨棄腳本', { reason: '主題重複' }],
  ['POST', '/api/short-scripts/{scriptId}/restore', 'Short scripts', 'staff', '還原捨棄的腳本'],
  ['POST', '/api/short-scripts/{scriptId}/voiceover', 'Short scripts', 'staff', '一段旁白的 AI 配音（Gemini 語音，WAV base64；同樣的文字、聲音與語速會用快取，不另計次數）。voice：Kore/Charon/Sulafat/Puck；speed：slow/normal/fast。未設定 GEMINI_API_KEY 回 503 SHORT_VOICE_NOT_CONFIGURED，額度用完回 429', { versionNo: 1, beatIndex: 0, voice: 'Kore', speed: 'normal' }],

  // shorts
  ['GET', '/api/shorts/wall', 'Shorts', 'user', '短影片牆（已發布、可播放）'],
  ['GET', '/api/youtube/shorts', 'Shorts', 'user', '短影片牆（相容路徑）'],
  ['GET', '/api/shorts/{assetId}', 'Shorts', 'staff', '短影片詳情'],
  ['PUT', '/api/shorts/{assetId}/file', 'Shorts', 'staff', '更換檔案（新世代，需重新審核）', 'multipart'],
  ['POST', '/api/shorts/{assetId}/review', 'Shorts', 'staff', '審核指定世代（STALE / CONFLICT 保護）', { decision: 'reject', generationVersion: 1, reasons: [{ code: 'subtitleIssue', note: '字幕錯字' }] }],
  ['POST', '/api/shorts/{assetId}/publish', 'Shorts', 'staff', '發布到短影片牆（需已核准目前世代）。destination：youtube 會上傳 YouTube（設定 YouTube 上傳時的預設），site 只發布到站內、播放伺服器上的檔案（未設定 YouTube 時的預設）', { generationVersion: 2, destination: 'youtube', privacyStatus: 'unlisted' }],
  ['POST', '/api/shorts/{assetId}/archive', 'Shorts', 'staff', '封存（YouTube 轉私人）', { reason: '內容過時' }],
  ['POST', '/api/shorts/{assetId}/unarchive', 'Shorts', 'staff', '解除封存'],
  ['POST', '/api/shorts/{assetId}/media-token', 'Shorts', 'user', '取得短影片播放 token'],

  // feedback
  ['POST', '/api/feedback', 'Feedback', 'user', '問題回報（multipart: category, severity, description, attachments≤3）', 'multipart'],
  ['GET', '/api/feedback/mine', 'Feedback', 'user', '我的回報'],
  ['GET', '/api/feedback/attachments/{attachmentId}', 'Feedback', 'user', '回報截圖（本人或管理員）'],

  // admin
  ['GET', '/api/admin/stats', 'Admin', 'admin', '系統總覽'],
  ['GET', '/api/admin/users', 'Admin', 'admin', '使用者列表（role / q / status / page）'],
  ['POST', '/api/admin/users', 'Admin', 'admin', '建立任意角色帳號', { name: '王老師', email: 't@example.com', password: 'Password123!', role: 'teacher' }],
  ['PATCH', '/api/admin/users/{userId}', 'Admin', 'admin', '修改角色／停用／每日上限／重設密碼', { isActive: false, dailyAskLimitOverride: 10 }],
  ['GET', '/api/admin/videos', 'Admin', 'admin', '全部影片與處理狀態'],
  ['GET', '/api/admin/events', 'Admin', 'admin', '使用事件紀錄'],
  ['GET', '/api/admin/questions', 'Admin', 'admin', '全部提問紀錄'],
  ['GET', '/api/admin/questions/export', 'Admin', 'admin', '下載提問紀錄 CSV（篩選條件同列表，最多 5000 筆）'],
  ['GET', '/api/admin/system-status', 'Admin', 'admin', '整合服務狀態與警告'],
  ['POST', '/api/admin/notifications', 'Admin', 'admin', '系統公告（推播給所有啟用中的學生）', { title: '系統維護', content: '今晚 23:00 維護 30 分鐘', urgent: true }],
  ['GET', '/api/admin/feedback', 'Admin', 'admin', '問題回報列表'],
  ['PATCH', '/api/admin/feedback/{feedbackId}', 'Admin', 'admin', '更新回報狀態與備註', { status: 'resolved', adminNote: '已修正' }],
  ['POST', '/api/admin/shorts/sync', 'Admin', 'admin', '立即同步短影片的 YouTube 可用性'],
];
