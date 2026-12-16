# FocusFlow AI

課程影片 AI 問答平台（四技第 115413 組）。教師上傳課程影片後，系統自動轉錄、切段並建立向量索引；學生在網站或 LINE 上提問，AI 助教只根據課程逐字稿回答，並附上可點擊跳轉的影片時間點。教師可從學生常問的問題產生有證據的一分鐘短影片腳本，審核後發布到短影片牆。

## 系統組成

```
frontend/focus-flow   React 19 + Vite SPA（學生／教師／管理員三種介面）
backend               Node.js + Express + Mongoose REST API（175 個端點，OpenAPI 文件）
STT_Whisper           Python AI Pipeline：語音辨識（faster-whisper 或 Gemini）→ 正規化 → 切段 → 向量 → 寫入 MongoDB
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
| 學生 | 註冊登入、忘記密碼（Email 驗證碼）、登出所有裝置、以邀請碼加入課程、課程影片播放（YouTube／本機串流，從上次看到的位置續播）、逐字稿跟隨播放與點選跳轉、AI 助教多輪對話（回答以 Markdown 排版，引用出處可跳到影片時間點；問題可達 500 字並保留換行，可貼程式碼；「這門課／第 3 講的重點是什麼」會整理每一講的重點；英文術語、同音錯字也找得到，並註明自動更正了哪些字；每則回答標示來源：影片內容／一般知識／老師認證）、**常見問題**（老師回答過的問題可搜尋；在 AI 助教問到同一題——換個說法也算——直接得到老師的答案，不扣提問次數，AI 回答下方也會列出「老師回答過相似的問題」）、**問老師**（課程頁的「問老師」分頁可直接提問，不用 AI 提問次數，可附上正在看的影片與時間點；AI 答不出來時也能把那則回答轉給老師；所有提問與老師回覆都列在這個分頁，回覆時另有通知）、**程式練習**（SQL 與 Python 直接在瀏覽器執行；SQL 有教師設定的範例資料庫，改壞了可重設；AI 回答裡的 SQL 已在範例資料庫實際跑過並附上結果，回答中的程式碼可按「執行」或帶到練習區）、為回答按 👍／👎（可附說明給老師）、**章節與重點**（每一講自動整理的重點與章節，點章節跳到該時間，目前播放的章節會標示）、**筆記與書籤**（看影片時隨手記，時間點取自開始打字的那一刻，點時間跳回影片；可看全部影片的筆記並下載成 Markdown）、**測驗**（側邊選單的獨立頁面：「老師的測驗」集中所有課程的隨堂測驗，未作答的排在前面，作答後看到答案、解析，並可跳到影片中講解的地方，可重做，看影片時會提示這一講有測驗；「自我複習」由 AI 依自己本週或上週看過的影片與問過的問題出是非題，需要語言模型，每週最多出題 3 次）、**學習計畫**（月曆上安排每天的目標，可連到課程影片、寫註解，把沒完成的目標移到隔天）、**學習好友**（以好友代碼互加，互相看到本週觀看時間、今日目標、連續打卡與自我複習分數，看不到提問、目標內容與老師測驗的成績）、**討論區**（全班與老師都看得到，可附上影片時間點、搜尋，老師回覆與新回覆會通知）、課程公告、每日提問額度、學習進度（實際播放涵蓋 80% 才算看完，拖曳進度條跳過的部分不算）、LINE 綁定（QR Code／綁定訊息；未設定 LINE 金鑰時改用網頁上的 LINE 模擬器）、短影片牆、通知、問題回報 |
| 教師 | 課程 CRUD 與發布、影片上傳（單支／批次 ≤10 支／YouTube 或網址／掛載其他課程影片）、**附 .srt/.vtt 字幕可略過語音辨識**、處理狀態與重試、**逐字稿修正（單段編輯／全部取代，修改後自動重建向量並清除 FAQ 快取）**、**章節與重點**（自動整理，可修改或重新整理）、**隨堂測驗**（AI 依逐字稿出單選題並附解析與講解時間點，或手動出題；檢查後發布並通知學生；看各題答對率、選項分布與每位學生成績，儀表板也有測驗成績）、**討論區**（回覆、置頂、刪除不當貼文）、修課名單（Email 加入、CSV 匯入、邀請碼）、課程公告（通知修課學生，可撤回）、學生回答評價（直接跳到引用段落修正逐字稿、移除單筆快取答案）、**學生提問**（回覆學生直接提的問題與從 AI 助教轉來的問題，可同時存成老師認證答案，之後同一題的不同問法也直接回覆）、FAQ 快取與老師認證答案管理（可新增老師答案、加上「其他問法」、把快取改寫並認證；「修改」裡的狀態可切換公開／撤下）、AI 設定（影片沒講的課程相關問題是否以一般知識回答）、**程式練習設定**（開關 SQL／Python、以 SQL 建立範例資料庫並試跑）、教學儀表板（每日提問、熱門問題、被引用影片、學生進度；提問紀錄與學習進度可匯出 CSV）、短影片工作室（候選主題 → 凍結證據 → 八段式腳本 → 審核 → **用腳本在網頁上製作直式影片（AI 配音、自己配音或不配音）**或上傳自己拍的影片 → 成品三步驟審核 → 發布到站內短影片牆，有設定 YouTube 時可同時上傳） |
| 管理員 | 系統總覽、使用者管理（角色、停用、每日上限、重設密碼）、所有課程與影片、提問與事件紀錄（含學生評價，可依篩選條件匯出 CSV）、問題回報處理、系統公告推播、整合服務狀態與警告、短影片 YouTube 可用性同步 |

### 學習時間、觀看紀錄、即時小測驗與專注模式

- **有效學習時間**：只在影片實際播放、且分頁在前景時累計；進站、登入、暫停、影片結束、切到其他分頁或離開影片都會停止（背景分頁播放的部分仍算進「看完」的 80%，只是不算學習時間）。播放器每 15 秒與暫停／結束／離開時回報，伺服器不直接採信：每次計入的秒數不超過距離上次計入的實際時間（同時開兩個分頁或兩支影片也不會重複累計）、也不超過影片實際前進的長度（以 0.25 倍速為下限，影片沒動就不算），再寫入 `watch_sessions`（每段觀看的開始、結束與有效秒數）與 `usage_logs`；「學習好友」的本週觀看分鐘與教學儀表板的觀看時間也用這個數字。記錄失敗時只少算這幾秒，續播位置與看完照常保存。
- **排行榜**（側邊選單「排行榜」）：自己與學習好友的有效學習時間，分今日／本週／累積三種，顯示名次與自己的排名，頁面開著時每分鐘自動更新。
- **觀看紀錄**（側邊選單「觀看紀錄」）：看過的每支影片一筆（重看只更新，不重複），含縮圖、課程與週次、上次觀看時間、觀看百分比、「繼續觀看」／「已完成」，點一下從上次的位置續播；資料綁在帳號上，換裝置也看得到。
- **即時小測驗**：一講播完會跳出視窗（實際播放涵蓋 80% 才是「單元完成」，拖到結尾只顯示「播放結束」與目前的觀看百分比），有老師的隨堂測驗就能直接作答（題目由老師依該講逐字稿以 AI 出題或手動出題，檢查後發布），交卷後立即看到答案、解析、答對題數與分數，並可「重新挑戰」或「返回課程」；每次作答都保存，在側邊選單「測驗」查看。老師還沒出題的那一講只提示下一講，不會臨時產生題目。
- **專注模式**：影片頁右上角的開關，預設關閉；開啟後隱藏選單、通知與側邊面板，只留影片，提供全螢幕與本次專注時間，隨時可按「離開專注模式」或 Esc 退出；上次的選擇記在帳號上；還沒有可觀看影片的課程不會進入專注模式。只改畫面，不影響學習時間的計算方式。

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

後端會優先使用 `STT_Whisper/.venv` 裡的 Python。不想下載 Whisper 模型時，`pip install pymongo requests` 即可：沒有 faster-whisper 時，Pipeline 會把影片（或 YouTube 連結）交給 Gemini 產生逐字稿（需要 `GEMINI_API_KEY`，見下方「語音辨識」），也可以上傳影片時附上字幕檔（.srt / .vtt）。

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

示範課程「資料庫系統」（3 講）與「Python 程式設計」（1 講）已含逐字稿片段，可直接提問，例如「串列的索引從幾開始？」、「交易的 ACID 是什麼？」。「資料庫系統」附範例資料庫（系所、學生、課程、選課四張表），「Python 程式設計」開放 Python 練習，都在課程頁的「程式練習」分頁。「資料庫系統」另有兩則老師認證答案（「期末考考哪些範圍？」、「期末報告幾個人一組？」），可在 AI 助教換個說法問（例如「期末會考什麼」），或到課程頁的「常見問題」查看。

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
| `QA_MAX_QUESTION_LENGTH` | 500 | 單一問題的字數上限（以字元計，emoji 算 1 字） |
| `PROCESSING_WEBHOOK_SECRET` | 空 | 必填，Pipeline 回報狀態用 |
| `LINE_CHANNEL_SECRET`、`LINE_CHANNEL_ACCESS_TOKEN`、`LINE_BOT_BASIC_ID` | 空（回覆寫入 outbox 記錄；學生頁面提供 LINE 模擬器） | LINE Developers 取得；Webhook URL 設為 `https://網域/api/line/webhook` |
| `LINE_SIMULATOR` | `auto`（未設定 LINE 金鑰時啟用） | `on`／`off` 強制開關網頁 LINE 模擬器 |
| `YOUTUBE_UPLOAD_MODE` | `disabled`（短影片只發布到站內短影片牆） | `live`＋OAuth 憑證；`mock` 只供開發 |
| `SHORT_VOICE_PROVIDER` | `auto`：有 `GEMINI_API_KEY` 就啟用短影片 AI 配音 | `mock`（提示音代替語音，只供開發）、`disabled`；模型 `SHORT_VOICE_MODEL`（預設 `gemini-3.8-flash-lite-tts`，失敗時依序改用 `SHORT_VOICE_FALLBACK_MODELS`），每位老師每天新產生 `SHORT_VOICE_DAILY_LIMIT` 段（預設 120） |
| `SHORT_SCRIPT_AUTOMATION_ENABLED` | `true`（範例檔） | 短影片腳本功能開關，關閉時相關 API 回 404 |
| `MAIL_TRANSPORT` | `console`（驗證碼印在後端 log） | `smtp`＋SMTP 設定 |

沒有任何外部金鑰也能完整操作：嵌入、回答、YouTube、LINE、Email 都有本機替代模式。管理後台「系統狀態」會列出目前哪些整合仍是替代模式。

## 測試

```bash
cd backend && npm test                                  # 201 項：API、存取控制、問答流程、標準問答題庫門檻、混合檢索與錯字更正、問老師（轉 AI 回答與直接提問）、老師認證答案（模糊比對、其他問法、不扣次數、相似問題建議、學生端常見問題、撤下與恢復）、SQL 沙盒（記憶體／時間上限、禁止的指令）與 AI 的 SQL 執行修正、課程與單講重點整理、LINE、短影片（含 AI 配音的快取、額度、Gemini 模型備援與音訊格式、沒有 YouTube 時只發布到站內，以及影片檔存在資料庫、檔案遺失時從短影片牆隱藏）、逐字稿修正、回答評價、課程公告、隨堂測驗（AI 出題、作答與批改、答案不外洩、結果統計）、筆記、章節與重點、討論區（權限、通知、每日上限）、學習計畫、自我複習（出題、批改、次數上限）、學習好友（邀請、解除、只公開數字）、邀請碼、CSV 匯出、觀看進度與續播、登入失效、CSP、OpenAPI 文件一致性、真實 Pipeline 端對端
cd backend && npm run eval                              # 標準問答題庫報告（57 題，見下方「AI 助教的回答品質」）
cd frontend/focus-flow && npm test && npm run build     # 95 項：API 客戶端（含 CSV 下載）、路由、圖表、登入流程、Markdown 解析與顯示、可執行的程式碼區塊、問老師與常見問題分頁、觀看區間追蹤、AI 助教建議問題、章節重點／筆記／討論區分頁、測驗頁與自我複習、學習計畫、學習好友、老師的出題與章節編輯、短影片畫面時間軸（含跟著 AI 配音長度）與錄製格式
cd STT_Whisper && python -m unittest discover -s tests  # 24 項：切段、字幕匯入、正規化、與 JS 的嵌入向量一致性、Gemini 逐字稿（分段、時間校正、重試、續傳）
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
| 硬碟不保存 | 上傳的課程影片檔在休眠或重新部署後消失（逐字稿與問答在 Atlas，不受影響；短影片存在 Atlas，也不受影響） | 課程影片用「以網址新增」加入 YouTube 影片 |
| 沒有 Whisper 語音辨識 | 沒附字幕的影片改由 Gemini 產生逐字稿：時間只精準到秒左右，會用掉 Gemini 免費額度，只能處理公開的 YouTube 影片 | 額度用完時影片顯示失敗訊息，隔天按「重試」會從中斷的段落繼續；也可以附 .srt / .vtt 字幕，直接使用字幕 |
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
- **影片檔存在資料庫**：上傳的課程影片與字幕檔存在 MongoDB（GridFS，`videoFiles` bucket），免費主機（Render）每次部署或重啟清空硬碟也不會消失；硬碟上的副本只給 Pipeline 讀，不見了會自動從資料庫取回。改版前上傳、檔案已被清掉的影片會在影片列表標示「缺少影片檔」：按「補上影片檔」或直接在上傳頁再傳一次同一個檔案，就會接回原本那支影片，逐字稿、章節、測驗、筆記與討論都保留。影片與短影片合計上限 `MEDIA_STORAGE_LIMIT_MB`（預設 300 MB，Atlas 免費方案共 512 MB）。
- **語音辨識**（`STT_ENGINE`，預設 `auto`）：裝了 faster-whisper 就用 Whisper；沒有時改用 Gemini（[gemini_transcribe.py](STT_Whisper/src/gemini_transcribe.py)），不需要 yt-dlp、Whisper 或 ffmpeg。YouTube 連結直接交給 Gemini；上傳的影片檔經 Gemini Files API 上傳，處理完就刪除。長影片每 10 分鐘一段（`GEMINI_STT_CHUNK_SECONDS`），完成的段落存在 `work/<videoId>/gemini_progress.json`，額度用完後重試會從中斷處繼續。模型依序試 `GEMINI_STT_MODELS`（預設 `gemini-3.8-flash,gemini-3.5-flash-lite`）。Gemini 會看畫面上的投影片確認專有名詞的寫法，但時間只精準到秒左右。
- **媒體 token**：本機影片與短影片不以靜態檔案公開，而是以短效 JWT 串流（支援 Range），每次播放都重新檢查修課權限。
- **向量契約**：片段記錄嵌入的 provider / model / 維度，檢索只比對相同契約的片段；更換模型不會混用不同向量空間。
- **FAQ 快取指紋**：快取答案綁定模型、提示詞版本與檢索參數，設定變更後舊答案自動失效；影片更新或刪除時清除相關課程快取。
- **無金鑰開發模式**：嵌入（雜湊向量，JS 與 Python 結果一致）、擷取式回答、YouTube／LINE（網頁 LINE 模擬器）／Email 都有本機替代，記憶體資料庫自動匯入示範資料。
- **逐字稿修正**：語音辨識的錯字會讓檢索找不到正確片段。教師修改某段（或全部取代某個詞）後，後端以目前的向量契約重新計算該段向量、在 `corrections` 保留最近 20 次修改紀錄、同步更新階層式檢索的父段落，並清除所有含此影片課程的 FAQ 快取。
- **回答評價的處理迴圈**：學生按 👎 的回答會列在教師的「回答評價」，附上引用的影片片段（一鍵開啟逐字稿編輯並定位到該段）與對應的 FAQ 快取（可單獨移除）。評價同時存在對話訊息與 `questions`，統計與 CSV 匯出都讀得到。
- **邀請碼**：6 碼英數（不含易混淆的 0/O、1/I/L），可重新產生或停用；被教師移出的學生不能用邀請碼自行回到課程。
- **觀看進度看實際播放**：播放器回報實際播放過的區間（拖曳跳過的不算），伺服器合併後依涵蓋比例判定看完；每次回報最多只採計「距上次回報的時間 × 3 倍速」的新秒數，偽造一個請求也無法直接標記看完。同一份資料也記錄續播位置，關閉分頁時以 `keepalive` 送出最後一次回報。
- **讓舊登入失效**：token 內含使用者的 `tokenVersion`。變更密碼（此裝置換發新 token、其他裝置登出）、以驗證碼重設密碼、管理員重設密碼或停用帳號、使用者按「登出所有裝置」時遞增，先前的 token 與媒體播放連結全部失效。
- **網站 CSP**：網站頁面只允許本站與 YouTube 播放器的腳本（無 `unsafe-inline`、不能編譯 WebAssembly），API 回應維持 `default-src 'none'`；只有 `/sandbox/` 下的 Worker 另有自己的 CSP，允許 `wasm-unsafe-eval` 以執行 SQLite／Python，且只能連回本站。nginx 設定同步加上相同標頭。
- **整理重點的問題**：「這門課的重點是什麼？」「第 3 講在講什麼？」這類問題找不到單一相關片段，相似度檢索答不出來。系統辨識這類問法（[backend/src/utils/overviewIntent.js](backend/src/utils/overviewIntent.js)），改為依課程順序取每一講最能代表標題的片段（或該講平均分布的片段）交給模型整理，每講附一個出處；沒有模型時直接逐講摘錄。這類回答不進 FAQ 快取，避免「第 2 講的重點」被語意比對成「第 3 講的重點」。AI 助教的建議問題也改成這兩種一定答得出來的問題，第二題跟著正在看的影片變。
- **Markdown 回答**：AI 回答在網站上以 Markdown 顯示（清單、粗體、程式碼區塊附複製鈕、表格），由自寫的解析器轉成 React 元素、不經 HTML，回答中的 `<script>` 等字樣只會以文字呈現；LINE 回覆改為去除 Markdown 符號的純文字。
- **CSV 匯出**：UTF-8 BOM（Excel 直接開啟不亂碼）、以 `'` 前綴避免學生輸入的文字被當成試算表公式執行。
- **擷取式回答的相關性門檻**：沒有語言模型時，只引用涵蓋問題大部分關鍵詞（≥ 80%），或有關鍵詞且相似度達 `QA_MIN_RELEVANCE_SCORE` 的片段，且分數不低於最佳片段的 60%；否則回覆「資料庫片段不足」。
- 前端未使用手冊提及的 three.js / GSAP 動畫，以減少套件體積並維持低階設備的流暢度；介面為深色酒紅／橘色主題，支援手機版面。

## AI 助教的回答品質

**標準問答題庫**（[backend/src/eval/goldenQuestions.js](backend/src/eval/goldenQuestions.js)）：57 題，每題標明「應引用哪幾段」或「應拒答」，分成原文用詞、換句話說、英文術語、錯字、口語、指定講次、整理重點、課程相關但影片沒講、與課程無關、課務、追問。`npm run eval` 以記憶體資料庫跑完整問答流程並列出通過率、回答判斷、出處命中率／精確率與檢索召回率 @5；設定 `GEMINI_API_KEY` 時量的是實際模型（免費額度加 `--delay 4000`）。`backend/tests/eval.test.js` 在無金鑰模式設下最低門檻，檢索改壞時測試會失敗。

| 無金鑰模式（mock 嵌入＋擷取式回答） | 改版前 | 現在 |
|---|---|---|
| 整體通過率 | 44/57（77%） | 55/57（96%） |
| 出處精確率 | 64% | 76% |
| 檢索召回率 @5 | — | 97% |

剩下兩題需要真正的語意模型：「兩個人同時改同一筆資料」（換句話說，沒有共同字詞）與「索引要怎麼刪除」（影片只講建立索引，要模型判斷不算有講）。

**分級回答與問老師**：每則回答標示來源——「影片內容」（引用逐字稿並附時間點）、「一般知識」（課程相關但影片沒講；開頭註明，教師可在 AI 設定關閉）、「老師認證」（老師寫或確認過的答案，見下方）。與課程無關或課務問題（考試、作業）沒有老師認證答案時一律不回答，改提示「問老師」。問老師有兩個入口：把 AI 的某則回答轉給老師，或在課程頁的「問老師」分頁直接提問。直接提問不經過 AI，所以每日 AI 提問次數用完後照樣能問；這時 AI 助教也會改提示「問老師」。兩種入口合計每天 10 題，都存在 `teacher_questions`。老師在「學生提問」回覆後會通知學生，回覆列在學生的「問老師」分頁，也可以順手存成老師認證答案。

**老師認證答案**（[faqCache.service.js](backend/src/services/faqCache.service.js)、[questionMatch.js](backend/src/utils/questionMatch.js)）：老師在「學生提問」回覆時順手存成，或在「常見問題」新增、把 AI 的快取改寫並認證。

- 同一題的不同問法也會命中，不必一題設很多遍。比對順序：完全相同（忽略空白、標點、大小寫）→「其他問法」→ 模糊比對 → 語意相似度 ≥ 0.95（需真正的嵌入模型）。
- 模糊比對把問題拆成概念：術語同義詞（foreign key = 外來鍵）、課務用語（midterm = 期中考，範圍 = 考哪些 = 考什麼，截止 = 什麼時候）、問的面向（優點、缺點、差別、時間、範圍……）、數字（作業 2、第三講），其餘是雙字詞。「期中考範圍是什麼」「期中考要考什麼」「midterm 範圍」都會命中「期中考考哪些範圍？」。
- 寧可不答也不答錯：老師問題裡的概念與數字，學生的問題都要有；學生問到的面向與數字，老師的問題也要有。所以「期末考考哪些範圍」不會拿到期中考的答案，「作業 2」不會拿到「作業 1」的答案，「索引的缺點」不會拿到「索引的優點」，「期中考範圍和時間」也不會只拿到範圍的答案。這些題目會在回答下方列為「老師回答過相似的問題」，點一下就送出那一題，得到老師的回答。比對規則的測試在 [questionMatch.test.js](backend/tests/questionMatch.test.js)。
- 不扣每日 AI 提問次數：老師的答案不經過模型，在檢查次數之前就回覆，也不計入當天的次數。次數用完時，命中老師認證答案的問題照樣回答；其他問題回 429，並附上相似的老師問題（網站顯示成可點的建議，LINE 顯示成快速回覆按鈕）。
- 學生課程頁的「常見問題」分頁列出所有老師認證答案，最常被問的在前，可搜尋（問題相似度、其他問法、答案裡的字詞）；找不到時可把搜尋的內容帶到 AI 助教或問老師。
- 同一個問法只能屬於一題（否則 409），避免兩個答案搶同一個問題。認證答案不受快取清除與模型更換影響，網站與 LINE 都適用。
- 老師可在「常見問題」按「修改」，把狀態從「公開」改成「撤下」（例如答案過時、暫時不想公開）：學生的常見問題看不到，AI 助教也不會用它回答，但答案與「其他問法」都保留，改回「公開」就恢復。API 是 `PATCH /api/courses/{courseId}/faqs/{faqId}` 的 `withdrawn`。撤下的答案仍占用它的問法，新答案要用同一個問法時會提示先恢復或修改那一題。

**混合檢索**（[backend/src/services/retrieval.service.js](backend/src/services/retrieval.service.js)）：向量相似度之外，再以 BM25 比對中文雙字詞與英文單字，兩者以 RRF 合併，並依「問題的關鍵概念有幾成出現在片段裡」加權。

- 約 120 組資料庫／程式／資訊術語同義詞（[glossary.js](backend/src/utils/glossary.js)）：問「normalization」找得到「正規化」。
- 語音辨識或打字的同音錯字以拼音比對課程用詞更正（「主見」→「主鍵」），回答下方註明更正了哪些字；英文以編輯距離更正。
- 問「第 2 講的…」時優先找該講；相關片段的前後段一起交給模型，避免斷章取義。
- 課程索引快取 10 分鐘，影片或逐字稿變動時自動重建。

**短影片**（[shortScript.service.js](backend/src/services/shortScript.service.js)、[shortAsset.service.js](backend/src/services/shortAsset.service.js)）：把學生最常卡住的觀念做成一分鐘左右的直式影片，發布到學生的「短影片牆」（有設定 YouTube 上傳時也可同時發到 YouTube Shorts）。內容只來自課程逐字稿，並經老師審核。

1. 候選主題：近 90 天學生常問的問題分群，依提問人數排序。
2. 凍結證據：從課程逐字稿找出相關片段（E1、E2…），之後腳本每一段都必須引用其中一段，找不到片段時不能建立（422）。
3. 八段式腳本：以「常見誤解 → 澄清」為架構，證據裡要有轉折（「但是」「其實」等），否則回 422。教師可要求修改（附意見重新產生）或核准。
4. 製作影片，兩種方式：
   - **用腳本製作影片**（[ShortMaker.jsx](frontend/focus-flow/src/pages/teacher/ShortMaker.jsx)、[shortRender.js](frontend/focus-flow/src/lib/shortRender.js)）：瀏覽器把八段腳本畫成 720×1280 的直式畫面（段落標籤、字卡、字幕、出處），配音三選一：
     - **AI 配音**（[shortVoice.service.js](backend/src/services/shortVoice.service.js)）：每段旁白各產生一段 Gemini 語音（四種聲音可選、可先試聽，語速慢／標準／快），每段長度跟著實際語音走，字幕隨著念到的地方變亮；語音直接錄進影片，不需要麥克風。產生過的語音存在伺服器上，重錄或換回同樣的聲音與語速不會再呼叫模型、也不扣每日額度。需要 `GEMINI_API_KEY`（和 AI 助教同一把）。
     - **我來配音**：畫面自動播放，照著字幕念（念到的字會變亮），麥克風一起錄進影片。
     - **不配音**：只有字幕。

     用 MediaRecorder 即時錄製，Chrome／Edge 產生 MP4，Firefox 產生 WebM。片頭與說明自動加上 AI 協助製作（腳本、AI 配音）的揭露與出處清單，錄好後可下載或直接上傳。
   - 自己拍攝或剪輯直式（9:16）影片，上傳 MP4／MOV／MKV／WebM，並勾選 AI 輔助揭露與出鏡同意。
5. 成品審核三步驟（預覽、逐項檢查、決定），審核時可展開「來源腳本」對照影片內容；核准後發布：沒有設定 YouTube 上傳時只發布到站內短影片牆（學生在網站上觀看，影片從伺服器串流）；有設定時可選「短影片牆＋上傳 YouTube」或「只發布到站內」。退回時需註明原因，換檔（或「用腳本重新製作」）後要重新審核。

本機測試：不需要 YouTube，核准後就能發布到站內短影片牆。示範資料的「外來鍵的作用是什麼？」可以走完整個流程（用腳本製作影片需要電腦版 Chrome、Edge 或 Firefox）。AI 配音要在 `backend/.env` 填入 `GEMINI_API_KEY`；只想測流程可設 `SHORT_VOICE_PROVIDER=mock`（用提示音代替語音）。短影片檔存在 MongoDB（GridFS，`shortFiles` bucket），免費主機（Render）重新部署也不會消失；改版前上傳、存在主機硬碟上的舊短影片若檔案已被清掉，會自動從短影片牆隱藏，老師可封存後重新上傳。Atlas 免費方案共 512 MB，一支一分鐘的短影片約 30 MB，請把不用的短影片封存或改發布到 YouTube。

**程式練習與實際執行**（課程設定「程式練習」）：

- 學生端：SQL（sql.js）與 Python（Pyodide）在瀏覽器的 Web Worker 執行，學生的程式不經過伺服器；逾時（SQL 5 秒、Python 10 秒）就終止 Worker 重開。SQL 練習使用教師設定的範例資料庫，每位學生一份。Python 只有標準函式庫，第一次執行約下載 12 MB，之後由瀏覽器快取。這些檔案由 `npm run build` 從套件複製到 `dist/sandbox/`。
- AI 回答：提示詞附上範例資料庫的結構；回答中的 ```` ```sql ```` 區塊由伺服器在範例資料庫實際執行（[sqlSandbox.service.js](backend/src/services/sqlSandbox.service.js)：獨立 worker thread、SQLite 記憶體上限 48 MB、4 秒逾時、同時最多 2 個、禁止 ATTACH／load_extension 等），結果附在回答下方。執行失敗時把錯誤訊息交還模型修正一次，修正後失敗較少才採用。

## API

- Swagger UI：`/api/docs`；規格檔：`backend/src/docs/openapi.yaml`（`npm run docs:openapi` 由 `backend/src/docs/endpoints.js` 產生，測試會檢查每個路由都有文件）。
- 回應格式：成功 `{ "success": true, "data": … }`；失敗 `{ "success": false, "error": { "code", "message", "details?" } }`。
