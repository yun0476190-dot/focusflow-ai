# 資料庫（MongoDB）

FocusFlow AI 使用單一 MongoDB 資料庫（預設名稱 `focusflow`）。後端以 Mongoose 定義所有集合（`backend/src/models/`），AI Pipeline（`STT_Whisper`）以 pymongo 寫入逐字稿片段。

## 集合

| 集合 | 用途 | 主要索引 |
|---|---|---|
| `users` | 帳號、角色、LINE 綁定、每日提問上限覆寫、登入鎖定 | `email` 唯一、`lineUserId` 唯一（sparse） |
| `courses` | 課程與狀態（draft / published / archived）、掛載影片 `videoIds`、學生自行加入用的邀請碼 `joinCode` | `teacherId`、`joinCode` 唯一（partial） |
| `enrollments` | 修課關係與觀看進度 | `{studentId, courseId}` 唯一、`{courseId, status}` |
| `videos` | 影片、處理狀態機、YouTube 上傳狀態、字幕檔路徑 | `{courseId, fileHash}` |
| `videobatches` | 批次上傳（每支影片一個 item） | `{courseId, createdAt}` |
| `video_segments_text` | 逐字稿片段＋向量（Pipeline 寫入，`videoId = String(videos._id)`；教師修正時重算向量，`corrections` 保留修改紀錄） | `{courseId, videoId}`、`{videoId, startSec}`、Atlas 向量索引 |
| `video_segments_parent` | 階層式檢索的父段落（選用） | `{videoId, generationVersion, isActive}` |
| `video_segments_video` | 片段與影片的對應（Pipeline 寫入，刪除影片時一併清除） | — |
| `questions` | 每次 AI 問答（狀態、引用片段、延遲、快取命中、學生評價 `rating`） | `{courseId, askedAt}`、`{userId, askedAt}`、`{courseId, rating.ratedAt}`（partial）、全文索引 |
| `usage_logs` | 使用事件（login / watch / video_open / ask / short_script_generate）與 token 用量 | `{event, timestamp}` |
| `faqs` | 常見問題快取（含設定指紋 `cacheFingerprint`） | `{courseId, normalizedQuestion}` 唯一 |
| `conversations`、`messages` | 網站上的多輪對話（`messages.rating` 為學生對該回答的 👍／👎） | `{userId, courseId, updatedAt}`、`{conversationId, createdAt}` |
| `notifications` | 影片完成、系統公告、課程公告、短影片退回通知 | `{recipientId, readAt, createdAt}` |
| `announcements` | 教師對單一課程發布的公告（撤回時一併刪除已送出的通知） | `{courseId, createdAt}` |
| `line_bind_tokens` | 10 分鐘一次性綁定碼 | `expiresAt` TTL |
| `shortscripts` | 短影片腳本、凍結證據 E1..En、版本 | `{courseId, topicKey}` 唯一 |
| `shortassets` | 短影片成品、審核世代、YouTube 狀態 | `{courseId, status, youtubeAvailability, publishedAt}` |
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
