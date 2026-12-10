# FocusFlow AI

課程影片 AI 問答平台（四技第 115413 組）。教師上傳課程影片後，系統自動轉錄、切段並建立向量索引；學生在網站或 LINE 上提問，AI 助教只根據課程逐字稿回答，並附上可點擊跳轉的影片時間點。教師可從學生常問的問題產生有證據的一分鐘短影片腳本，審核後發布到短影片牆。

## 系統組成

```
frontend/focus-flow   React 19 + Vite SPA（學生／教師／管理員三種介面）
backend               Node.js + Express + Mongoose REST API（119 個端點，OpenAPI 文件）
STT_Whisper           Python AI Pipeline：語音辨識（faster-whisper）→ 正規化 → 切段 → 向量 → 寫入 MongoDB
database              集合與索引說明、Atlas 向量索引定義
deploy                nginx 站台設定、PM2 設定
shared/fixtures       JS 與 Python 共用的嵌入向量測試資料（確保兩邊算出相同向量）
```

```
瀏覽器 ──► nginx ──► /api ──► Express ──► MongoDB（課程、問答、片段向量）
                                │  ▲
                 spawn main.py  │  │ webhook：start / complete / fail
                                ▼  │
                          STT_Whisper（Whisper、Gemini Embedding）
LINE 平台 ──► /api/line/webhook（簽章驗證後立即回 200，背景回覆）
```

## 主要功能

| 角色 | 功能 |
|---|---|
| 學生 | 註冊登入、忘記密碼（Email 驗證碼）、以邀請碼加入課程、課程影片播放（YouTube／本機串流，可續播）、逐字稿跟隨播放與點選跳轉、AI 助教多輪對話（引用出處可跳到影片時間點）、為回答按 👍／👎（可附說明給老師）、課程公告、每日提問額度、學習進度（看到 80% 視為看完）、LINE 綁定（QR Code／綁定訊息；未設定 LINE 金鑰時改用網頁上的 LINE 模擬器）、短影片牆、通知、問題回報 |
| 教師 | 課程 CRUD 與發布、影片上傳（單支／批次 ≤10 支／YouTube 或網址／掛載其他課程影片）、**附 .srt/.vtt 字幕可略過語音辨識**、處理狀態與重試、**逐字稿修正（單段編輯／全部取代，修改後自動重建向量並清除 FAQ 快取）**、修課名單（Email 加入、CSV 匯入、邀請碼）、課程公告（通知修課學生，可撤回）、學生回答評價（直接跳到引用段落修正逐字稿、移除單筆快取答案）、FAQ 快取管理、教學儀表板（每日提問、熱門問題、被引用影片、學生進度；提問紀錄與學習進度可匯出 CSV）、短影片工作室（候選主題 → 凍結證據 → 八段式腳本 → 審核 → 成品三步驟審核 → 發布） |
| 管理員 | 系統總覽、使用者管理（角色、停用、每日上限、重設密碼）、所有課程與影片、提問與事件紀錄（含學生評價，可依篩選條件匯出 CSV）、問題回報處理、系統公告推播、整合服務狀態與警告、短影片 YouTube 可用性同步 |

## 快速開始（本機開發）

需求：Node.js ≥ 20.19（開發時使用 Node 24）、Python ≥ 3.10（只在要處理影片時需要）。不需要安裝 MongoDB：預設 `MONGODB_URI=memory` 會啟動記憶體資料庫並自動匯入示範資料。

**Windows 一鍵啟動**：在專案根目錄的 PowerShell 執行 `.\start-dev.ps1`（被擋時用 `powershell -ExecutionPolicy Bypass -File .\start-dev.ps1`）。它會在需要時安裝套件、開兩個伺服器視窗，就緒後自動開啟 http://localhost:5173 ；關閉那兩個視窗即停止。

手動啟動：

```bash
# 1. 後端（http://localhost:4000，API 文件 http://localhost:4000/api/docs）
cd backend
npm install
cp .env.example .env        # Windows PowerShell：Copy-Item .env.example .env
npm run dev

# 2. 前端（另開終端機，http://localhost:5173，/api 會轉到 4000）
cd frontend/focus-flow
npm install
npm run dev

# 3.（選用）AI Pipeline，上傳影片後才會用到
cd STT_Whisper
python -m venv .venv
.venv/Scripts/activate      # macOS / Linux：source .venv/bin/activate
pip install -r requirements.txt
```

後端會優先使用 `STT_Whisper/.venv` 裡的 Python。只想試流程、不想下載 Whisper 模型時，`pip install pymongo requests` 即可，上傳影片時一併附上字幕檔（.srt / .vtt）。

> 本資料夾的 `.tools/node` 是開發時使用的免安裝 Node 24；已安裝 Node 的電腦可忽略。
>
> 若 4000 埠已被其他程式占用（AI Pipeline 會以 `127.0.0.1:埠號` 回報處理狀態，被占用時影片會處理失敗）：在 `backend/.env` 改 `PORT=4100`，並在 `frontend/focus-flow/.env.local` 加上 `VITE_DEV_BACKEND_URL=http://127.0.0.1:4100`。

### 示範帳號（記憶體資料庫或 `DEMO_SEED_ENABLED=true` 時自動建立）

| 角色 | Email | 密碼 | 入口 |
|---|---|---|---|
| 學生 | student@focusflow.local | Student1234! | /login |
| 學生 | student2@focusflow.local | Student1234! | /login |
| 教師 | teacher@focusflow.local | Teacher1234! | /login（選「教師」） |
| 管理員 | admin@focusflow.local | Admin1234! | /admin/login |

示範課程「資料庫系統」（3 講）與「Python 程式設計」（1 講）已含逐字稿片段，可直接提問，例如「串列的索引從幾開始？」、「交易的 ACID 是什麼？」。

## 設定重點（`backend/.env`）

完整清單與說明見 [`backend/.env.example`](backend/.env.example)。

| 變數 | 開發預設 | 正式環境 |
|---|---|---|
| `MONGODB_URI` | `memory` | Atlas 連線字串 |
| `JWT_SECRET` | 範例值 | 至少 32 字元隨機字串（production 啟動時會檢查） |
| `EMBEDDING_PROVIDER` | `mock`（本機雜湊向量，不需金鑰） | `gemini`＋`GEMINI_API_KEY`；需與 Pipeline 相同 |
| `ANSWER_PROVIDER` | `template`（擷取式回答，不需金鑰） | `gemini` 或 `openai` |
| `QA_VECTOR_SEARCH_MODE` | `memory` | `atlas`（見 [database/README.md](database/README.md)） |
| `QA_DAILY_LIMIT` | 5 | 每位學生每日提問數（網站＋LINE 合併；管理員可個別覆寫） |
| `PROCESSING_WEBHOOK_SECRET` | 空 | 必填，Pipeline 回報狀態用 |
| `LINE_CHANNEL_SECRET`、`LINE_CHANNEL_ACCESS_TOKEN`、`LINE_BOT_BASIC_ID` | 空（回覆寫入 outbox 記錄；學生頁面提供 LINE 模擬器） | LINE Developers 取得；Webhook URL 設為 `https://網域/api/line/webhook` |
| `LINE_SIMULATOR` | `auto`（未設定 LINE 金鑰時啟用） | `on`／`off` 強制開關網頁 LINE 模擬器 |
| `YOUTUBE_UPLOAD_MODE` | `disabled` | `live`＋OAuth 憑證；`mock` 只供開發 |
| `SHORT_SCRIPT_AUTOMATION_ENABLED` | `true`（範例檔） | 短影片腳本功能開關，關閉時相關 API 回 404 |
| `MAIL_TRANSPORT` | `console`（驗證碼印在後端 log） | `smtp`＋SMTP 設定 |

沒有任何外部金鑰也能完整操作：嵌入、回答、YouTube、LINE、Email 都有本機替代模式。管理後台「系統狀態」會列出目前哪些整合仍是替代模式。

## 測試

```bash
cd backend && npm test                                  # 83 項：API、存取控制、問答流程、LINE、短影片、逐字稿修正、回答評價、課程公告、邀請碼、CSV 匯出、OpenAPI 文件一致性、真實 Pipeline 端對端
cd frontend/focus-flow && npm test && npm run build     # 20 項：API 客戶端（含 CSV 下載）、路由、圖表、登入流程
cd STT_Whisper && python -m unittest discover -s tests  # 11 項：切段、字幕匯入、正規化、與 JS 的嵌入向量一致性
```

`backend/tests/pipeline.integration.test.js` 會真的啟動 Python Pipeline（以字幕檔代替 Whisper），驗證 webhook、片段寫入、學生通知與 AI 回答引用新影片；找不到裝有 pymongo 的 Python 時自動略過。GitHub Actions 設定在 [`.github/workflows/ci.yml`](.github/workflows/ci.yml)。

> Windows 的 Git Bash 若以 `/c/...` 路徑執行 `npx vitest`，Vitest 可能因磁碟代號大小寫不同而載入兩份模組；請在 PowerShell 或 `C:\` 路徑下執行 `npm test`。

## 免費上線（Render ＋ MongoDB Atlas ＋ Gemini）

整個系統打包成一個 Docker 服務（[`Dockerfile`](Dockerfile)）：Express 同時提供 `/api` 與建置好的網站，資料存在 Atlas，AI 用 Gemini 免費額度。設定都寫在 [`render.yaml`](render.yaml)。

> **區域一律選美國 Oregon。** Gemini API 會拒絕來自 Render 新加坡機房的請求（`User location is not supported for the API use`），示範資料因此建立失敗。Atlas 選同一區（AWS Oregon / us-west-2），資料庫查詢才不必跨太平洋。

1. **MongoDB Atlas**（cloud.mongodb.com）：建立免費 M0 叢集（區域選 AWS Oregon，us-west-2）→ Database Access 新增使用者與密碼 → Network Access 加入 `0.0.0.0/0`（Render 免費方案沒有固定 IP）→ Connect → Drivers，複製 `mongodb+srv://…` 連線字串並把 `<db_password>` 換成密碼。
2. **Gemini API 金鑰**（aistudio.google.com → Get API key）：建立金鑰。免費額度即可，不需綁信用卡。
3. **GitHub**：把專案推到自己的 repository（可設為 Private）。
4. **Render**（render.com，用 GitHub 登入）：New → Blueprint → 選這個 repository → 填入 `MONGODB_URI` 與 `GEMINI_API_KEY` → Apply。第一次建置約 5–10 分鐘，完成後網址為 `https://focusflow-ai-xxxx.onrender.com`。
5. 啟動時會自動建立示範課程與帳號（學生、教師密碼同上表）。**管理員密碼不是 `Admin1234!`**，而是 Render 產生的 `DEMO_ADMIN_PASSWORD`：在服務的 Environment 頁面查看。
6. 之後 `git push` 到 main，Render 會自動重新部署。

免費方案的限制：

| 限制 | 影響 | 對策 |
|---|---|---|
| 閒置 15 分鐘會休眠 | 下一次開啟要等約 1 分鐘 | `render.yaml` 已設 `KEEP_AWAKE=true`：服務每 10 分鐘連一次自己的網址，不會休眠。代價是整個月都在執行（約 744 小時，免費額度每月 750 小時），同一個 Render 帳號只夠一個服務這樣做 |
| 硬碟不保存 | 上傳的影片檔在休眠或重新部署後消失（逐字稿與問答在 Atlas，不受影響） | 用「以網址新增」加入 YouTube 影片 |
| 沒有 Whisper 語音辨識 | 影片必須附 .srt / .vtt 字幕才能建立逐字稿 | 「以網址新增」與「上傳影片檔」都可以附字幕 |
| `MAIL_TRANSPORT=console` | 忘記密碼的驗證碼只寫在 Render 的 Logs | 需要時改設 SMTP（見 `.env.example`） |
| Gemini 免費模型常「experiencing high demand」 | 個別提問變慢或失敗 | 自動依序改用 `ANSWER_FALLBACK_MODELS`；全部失敗時直接摘錄逐字稿回答（標示「AI 助教目前忙碌」，不寫入 FAQ 快取）；找不到可摘錄的片段才回報錯誤，且不扣提問次數 |

LINE 助教：尚未設定時，學生的「LINE 助教」頁面會出現「LINE 模擬器」，可在網頁上完成綁定、切換課程與提問（走同一套 LINE 對話邏輯，提問次數照常計算）。要接上真正的 LINE，在 Render 的 Environment 加上 `LINE_CHANNEL_SECRET`、`LINE_CHANNEL_ACCESS_TOKEN`、`LINE_BOT_BASIC_ID`，並把 LINE Developers 的 Webhook URL 設為 `https://你的網址/api/line/webhook`；設定完成後模擬器自動隱藏。

## 部署（Linux 伺服器）

1. 準備 MongoDB Atlas，建立資料庫使用者；將伺服器 IP 加入存取清單。
2. `git clone` 到 `/srv/focusflow`，填寫 `backend/.env`（`NODE_ENV=production`、上表正式環境欄位、`PUBLIC_APP_URL`、`ALLOWED_ORIGINS`）。
3. 安裝依賴並建立索引：
   ```bash
   cd backend && npm ci --omit=dev && npm run db:ensure-indexes && npm run db:ensure-vector-indexes
   cd ../frontend/focus-flow && npm ci && npm run build
   cd ../../STT_Whisper && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
   ```
4. 以 PM2 啟動後端：`pm2 start deploy/ecosystem.config.cjs && pm2 save`。
5. 套用 [`deploy/nginx/focusflow.conf`](deploy/nginx/focusflow.conf)（SPA、`/api` 反向代理、500 MB 上傳、Range 串流），申請 TLS 憑證後 `nginx -s reload`。
6. 在 LINE Developers 設定 Webhook URL；需要時設定 YouTube OAuth。
7. 登入管理後台的「系統狀態」，確認沒有警告。

## 與系統手冊的差異與補強

- **字幕匯入**：上傳影片時可附 .srt / .vtt，Pipeline 直接使用字幕建立逐字稿，省去語音辨識時間；沒有 GPU 的環境也能完整展示。
- **媒體 token**：本機影片與短影片不以靜態檔案公開，而是以短效 JWT 串流（支援 Range），每次播放都重新檢查修課權限。
- **向量契約**：片段記錄嵌入的 provider / model / 維度，檢索只比對相同契約的片段；更換模型不會混用不同向量空間。
- **FAQ 快取指紋**：快取答案綁定模型、提示詞版本與檢索參數，設定變更後舊答案自動失效；影片更新或刪除時清除相關課程快取。
- **無金鑰開發模式**：嵌入（雜湊向量，JS 與 Python 結果一致）、擷取式回答、YouTube／LINE（網頁 LINE 模擬器）／Email 都有本機替代，記憶體資料庫自動匯入示範資料。
- **逐字稿修正**：語音辨識的錯字會讓檢索找不到正確片段。教師修改某段（或全部取代某個詞）後，後端以目前的向量契約重新計算該段向量、在 `corrections` 保留最近 20 次修改紀錄、同步更新階層式檢索的父段落，並清除所有含此影片課程的 FAQ 快取。
- **回答評價的處理迴圈**：學生按 👎 的回答會列在教師的「回答評價」，附上引用的影片片段（一鍵開啟逐字稿編輯並定位到該段）與對應的 FAQ 快取（可單獨移除）。評價同時存在對話訊息與 `questions`，統計與 CSV 匯出都讀得到。
- **邀請碼**：6 碼英數（不含易混淆的 0/O、1/I/L），可重新產生或停用；被教師移出的學生不能用邀請碼自行回到課程。
- **CSV 匯出**：UTF-8 BOM（Excel 直接開啟不亂碼）、以 `'` 前綴避免學生輸入的文字被當成試算表公式執行。
- **擷取式回答的相關性門檻**：沒有語言模型時，只有分數達 `QA_MIN_RELEVANCE_SCORE` 且與問題有實際字詞重疊的片段才會被引用，否則回覆「資料庫片段不足」。
- 前端未使用手冊提及的 three.js / GSAP 動畫，以減少套件體積並維持低階設備的流暢度；介面為深色酒紅／橘色主題，支援手機版面。

## API

- Swagger UI：`/api/docs`；規格檔：`backend/src/docs/openapi.yaml`（`npm run docs:openapi` 由 `backend/src/docs/endpoints.js` 產生，測試會檢查每個路由都有文件）。
- 回應格式：成功 `{ "success": true, "data": … }`；失敗 `{ "success": false, "error": { "code", "message", "details?" } }`。
