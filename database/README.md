# 資料庫（MongoDB）

FocusFlow AI 使用單一 MongoDB 資料庫（預設名稱 `focusflow`）。後端以 Mongoose 定義所有集合（`backend/src/models/`），AI Pipeline（`STT_Whisper`）以 pymongo 寫入逐字稿片段。

## 集合

| 集合 | 用途 | 主要索引 |
|---|---|---|
| `users` | 帳號、角色、LINE 綁定、每日提問上限覆寫、登入鎖定、`tokenVersion`（改密碼／登出所有裝置時遞增，舊 token 失效） | `email` 唯一、`lineUserId` 唯一（sparse） |
| `courses` | 課程與狀態（draft / published / archived）、掛載影片 `videoIds`、學生自行加入用的邀請碼 `joinCode`、`aiGeneralAnswers`（影片沒講的課程相關問題是否以一般知識回答）、`sandbox`（程式練習：`sqlEnabled`、範例資料庫的建立 SQL `sqlSetup`、儲存時試跑得到的資料表結構 `sqlSchema`、`pythonEnabled`） | `teacherId`、`joinCode` 唯一（partial） |
| `enrollments` | 修課關係與觀看進度；`videoStates` 每支影片一筆：續播位置、實際播放的區間 `watchedRanges`、涵蓋秒數 | `{studentId, courseId}` 唯一、`{courseId, status}` |
| `videos` | 影片、處理狀態機、YouTube 上傳狀態、字幕檔路徑；`outline` 為「章節與重點」（`summary` 重點、`chapters` 的開始秒數與標題、來源 `source`：ai / extractive / teacher，處理完成後自動整理，老師可修改） | `{courseId, fileHash}` |
| `videobatches` | 批次上傳（每支影片一個 item） | `{courseId, createdAt}` |
| `video_segments_text` | 逐字稿片段＋向量（Pipeline 寫入，`videoId = String(videos._id)`；教師修正時重算向量，`corrections` 保留修改紀錄） | `{courseId, videoId}`、`{videoId, startSec}`、Atlas 向量索引 |
| `video_segments_parent` | 階層式檢索的父段落（選用） | `{videoId, generationVersion, isActive}` |
| `video_segments_video` | 片段與影片的對應（Pipeline 寫入，刪除影片時一併清除） | — |
| `questions` | 每次 AI 問答（狀態、引用片段、延遲、快取命中、學生評價 `rating`、回答來源 `answerSource`：transcript / overview / general / teacher（teacher＝老師認證答案，不計入每日提問次數）；`runtime.retrievalQuery` 記錄錯字更正與同義詞展開，`runtime.codeRuns` 為 AI 回答中 SQL 的執行摘要） | `{courseId, askedAt}`、`{userId, askedAt}`、`{courseId, rating.ratedAt}`（partial）、全文索引 |
| `usage_logs` | 使用事件（login / watch / video_open / ask / short_script_generate）與 token 用量 | `{event, timestamp}` |
| `faqs` | 常見問題快取（含設定指紋 `cacheFingerprint`）；`certified`、`certifiedBy`、`certifiedAt` 標記老師認證答案（不論快取設定都優先回覆，同一題的不同問法以模糊比對命中）；`aliases`／`normalizedAliases` 為老師另外寫的「其他問法」（最多 10 個，一個問法只能屬於一題）；`withdrawn`／`withdrawnAt` 為老師暫時撤下（學生與 AI 助教都不使用，仍占用問法，恢復後照常） | `{courseId, normalizedQuestion}` 唯一、`{courseId, certified}` |
| `conversations`、`messages` | 網站上的多輪對話（`messages.rating` 為學生對該回答的 👍／👎；`answerSource` 同 `questions`；`runtime.searchCorrections` 為顯示給學生的錯字更正，`runtime.codeRuns` 為 SQL 執行結果，每段最多存 20 列；`runtime.relatedFaqs` 為「老師回答過相似的問題」） | `{userId, courseId, updatedAt}`、`{conversationId, createdAt}` |
| `notifications` | 影片完成、系統公告、課程公告、短影片退回、新測驗、討論區新主題與回覆的通知；`link` 為點通知後開啟的頁面 | `{recipientId, readAt, createdAt}` |
| `teacher_questions` | 學生問老師的問題：從 AI 回答轉來的（有 `messageId` 或 `questionId`，記錄 AI 當時的回答與來源、學生補充），或在課程頁直接提問的（兩者皆無；可附 `videoId`、提問時的影片標題 `videoTitle` 與秒數 `atSec`）。另有狀態（open / answered / closed）、教師回覆、存成老師認證答案時的 `faqId` | `{courseId, status, createdAt}`、`{studentId, createdAt}`、`messageId`／`questionId` 唯一（partial：同一則回答只轉一次） |
| `announcements` | 教師對單一課程發布的公告（撤回時一併刪除已送出的通知） | `{courseId, createdAt}` |
| `quizzes` | 隨堂測驗：狀態（draft / published / closed）、對應影片、來源（ai / manual），題目內嵌於 `questions`（題目、2–6 個選項、正確答案 `answerIndex`、解析、講解的影片與秒數） | `{courseId, status, createdAt}`、`videoId` |
| `quiz_attempts` | 學生每次交卷：逐題選擇與對錯、分數；老師端的答對率以每位學生第一次作答計算 | `{quizId, studentId, createdAt}`、`{courseId, studentId}` |
| `video_notes` | 學生的私人筆記與書籤（影片、秒數 `atSec`、內容；空內容即書籤） | `{userId, courseId, videoId, atSec}`、`videoId` |
| `discussion_threads`、`discussion_replies` | 課程討論區的主題與回覆（主題可附影片與秒數；`pinned` 置頂、`replyCount`、`teacherReplied`、`lastActivityAt` 供排序） | `{courseId, pinned, lastActivityAt}`、`{threadId, createdAt}`、`{authorId, createdAt}`（每日發文上限） |
| `line_bind_tokens` | 10 分鐘一次性綁定碼 | `expiresAt` TTL |
| `shortscripts` | 短影片腳本、凍結證據 E1..En、版本 | `{courseId, topicKey}` 唯一 |
| `shortassets` | 短影片成品、審核世代、YouTube 狀態；影片檔在 GridFS（`fileId`、`fileSize`），舊資料可能只有主機上的 `filePath` | `{courseId, status, youtubeAvailability, publishedAt}` |
| `shortFiles.files`、`shortFiles.chunks` | 短影片影片檔（GridFS bucket `shortFiles`，每塊 255 KB；`metadata.contentType` 為影片格式），更換檔案時刪除舊檔 | GridFS 預設 `{filename, uploadDate}`、`{files_id, n}` 唯一 |
| `feedbacks`、`feedbackattachments` | 問題回報與截圖 | `{status, createdAt}` |
| `avatars` | 使用者頭貼（二進位） | `userId` 唯一 |

## 建立索引

一般索引由 Mongoose 定義，部署或改版後執行一次：

```bash
cd backend
npm run db:ensure-indexes
```

## 向量檢索（MongoDB Atlas）

開發時 `QA_VECTOR_SEARCH_MODE=memory`，後端在記憶體中計算餘弦相似度，不需要 Atlas。正式環境建議改用 Atlas Vector Search：

1. 在 `backend/.env` 設定 `QA_VECTOR_SEARCH_MODE=atlas`、`QA_ATLAS_VECTOR_INDEX_NAME=video_segments_text_vector`，並確認 `EMBEDDING_DIMENSION` 與實際模型一致。
2. 執行 `npm run db:ensure-vector-indexes`（會依目前的維度建立索引），或在 Atlas UI 以 [`tools/setup/atlas_vector_index.json`](tools/setup/atlas_vector_index.json) 建立（`numDimensions` 需與 `EMBEDDING_DIMENSION` 相同）。
3. 等 Atlas 顯示索引狀態為 READY 後再開放提問。

向量索引帶有 `embeddingProvider / embeddingModel / embeddingDimension` 篩選欄位：檢索只會比對與目前設定相同「向量契約」的片段，所以更換嵌入模型後，舊片段不會被誤用，需要重新處理影片（管理後台「系統狀態」會顯示不相容片段數）。

## 備份

```bash
mongodump --uri "$MONGODB_URI" --db focusflow --out backup/$(date +%F)
```

`usage_logs` 與 `questions` 是統計與成效評估的原始資料，刪除課程時會保留。
