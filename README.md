# 族群雷達（繁中獨立版）

台股、日股、美股族群監控，加上「指數在被誰拉？」、繁中財經跑馬燈、Podcast 資料庫與盤後融資資料。
以參考站公開的前端與 API 行為為藍本從零重建，可獨立部署，不連動原站、原網址或原站資料庫。

## 架構

| 部分 | 檔案 | 說明 |
|---|---|---|
| 伺服器 | `server.js` | Node 22 原生 `http`，零外部套件；靜態檔＋ JSON API |
| 排程 | `lib/jobs.js` | 程序內排程（無訪客也會執行）；`POST /api/admin/run/:job` 供外部排程備援觸發 |
| 儲存 | `lib/store.js` | JSON 檔原子寫入於 `DATA_DIR`（部署時掛持久磁碟）；執行紀錄 `meta/job-log`、來源狀態 `meta/status` |
| 抓取 | `lib/http.js` | 逾時、重試、尊重 `Retry-After`、來源封鎖時退避 10 分鐘 |
| 族群計算 | `lib/radar.js`、`lib/views.js` | 候選（漲幅 ≥3%、量比 ≥1.5）、啟動（≥5 檔候選）、族群平均（有資料的全體成員） |
| 台股 | `sources/tw.js` | 證交所／櫃買 OpenAPI 名單與股數；官方每日收盤回補 60+ 交易日；Yahoo 延遲盤中 |
| 日股 | `sources/jp.js` | JPX 月更名單（Prime／Standard／Growth）；Yahoo 日線與延遲盤中 |
| 美股 | `sources/us.js` | 六族群 60 檔；Yahoo 1 分 K，分鐘欄位為滾動報酬 |
| 指數貢獻 | `sources/indexImpact.js` | 台股市值推估、野村 1321/1306 ETF 組成、SPY 持倉、QQQ 持倉（CSV 匯入） |
| 跑馬燈 | `sources/news.js` | 非凡播放清單 `PLAdExbOo1R3w`（排除錢線百分百、完整版、直播）、CNBC、東京電視台 BIZ、金十（需設定） |
| 個股調查 | `sources/insight.js` | 點擊才查：分時、VWAP、5／15 分量能、均線與突破、漲幅、族群排名、相對市場、公告、消息 |
| Podcast | `sources/podcasts.js` | 單集 JSON 檔、程式化全文搜尋與別名，不呼叫 AI |
| 盤後 | `sources/margin.js` | 融資餘額（億元）、全市場維持率、TOP 100、CSV 匯入、快照與更新紀錄 |
| 成長股名單 | `sources/growth.js`、`lib/growth-score.js` | 每晚計分、淘汰與名單進出；計分規則與回測共用同一份 |
| 波段選股 | `sources/swing.js`、`public/swing-core.js`、`public/swing.js` | 三市場自動檢核資料、評分與倉位計算；個人資料只存瀏覽器 |
| 前端 | `public/` | 原生 JS／CSS，電腦與手機版 |
| 工具 | `tools/` | 本機轉錄（TXT／MD／SRT）、摘要圖產生、Podcast 匯入 |

## 本機執行

```bash
node server.js                       # http://localhost:8080
ADMIN_TOKEN=自訂權杖 node server.js    # 啟用管理者 CSV 匯入
node scripts/run-job.js tw-universe tw-history tw-live   # 手動跑工作
npm test                             # 31 項測試
```

在需經代理的網路環境，Node 內建 fetch 需加 `NODE_USE_ENV_PROXY=1`。

## 環境變數

| 名稱 | 必要 | 用途 |
|---|---|---|
| `DATA_DIR` | 建議 | 資料目錄，部署時指到持久磁碟（預設 `./data`） |
| `ADMIN_TOKEN` | 是 | 管理者 CSV 匯入、手動更新、外部排程觸發 |
| `GOOGLE_TRANSLATE_KEY` | 否 | 英日文標題翻繁中；未設定時顯示原文並標「未翻譯」 |
| `JIN10_FEED_URL` | 否 | 取得金十授權或官方發布網址後設定；未設定時金十來源停用 |
| `ENABLE_SCHEDULER` | 否 | 設 `0` 關閉程序內排程 |

## 排程（皆以市場當地時間）

- `tw-revenue`：台灣 08:30、18:10 抓最新月營收，缺歷史月份時從公開資訊觀測站回補（最多 36 個月）
- `tw-tdcc`：台灣 10:00、20:30 抓集保股權分散（每週更新一次）
- `tw-announce`：台灣 07:00–23:50 每 20 分鐘抓上市櫃重大訊息，累積成個股動態
- `tw-financials`：台灣 07:40、19:40 抓最新一季綜合損益表（EPS、毛利率、營益率）
- `tw-valuation`：平日 16:30 抓本益比、殖利率、股價淨值比，未公布時 17:30、19:00、21:40 補查；首次會分批回補近兩年每週資料
- `tw-insider`：台灣 09:20、20:50 抓董監持股與質押（每月）、上市股利分派、上市櫃除權息預告
- `tw-growth`：平日 19:10 產生成長股名單，21:45、23:15 隨融資與補查資料重算同一天
- `swing-jp`（日本 16:40）、`swing-us`（美東 17:10）：抓指數、匯率與板塊 ETF 日線，美股另掃描 S&P 500，再查通過門檻股票的季度財報；失敗時補查兩次
- `tw-inst`：平日 16:40 抓三大法人買賣超，未公布時 17:30、18:45、20:15、22:00 補查；首次回補近 25 個交易日

| 工作 | 時間 | 未公布／失敗 |
|---|---|---|
| `tw-live` | 台灣 08:58–13:40 每 60 秒，13:45 收尾 | 下一輪再試 |
| `jp-live` | 日本 08:58–15:40 每 120 秒 | 同上 |
| `us-live`、`index-us-quotes` | 美東 09:28–16:10 每 120／180 秒 | 同上 |
| `news` | 每 3 分鐘 | 保留最後有效資料，顯示各來源最後成功時間 |
| `tw-history` | 台灣 14:30、16:00，17:00 補查 | |
| `margin-ranking` | 工作日台灣 18:30 | 19:30、20:30、21:15、22:00、23:00 補查 |
| `margin-totals` | 工作日台灣 21:00 | 21:30、22:00、22:30、23:30 補查 |

執行紀錄：`GET /api/status`。備援：`.github/workflows/after-hours.yml` 由 GitHub Actions 觸發盤後兩個工作並讀回狀態。

## 部署 A：免費版（GitHub Pages ＋ GitHub Actions，推薦自己和朋友看）

不需要任何主機。GitHub Actions 依排程抓資料、產生靜態網站並發布到 GitHub Pages，電腦關機也會跑。

1. 把這份原始碼推到一個新的 GitHub repo（不要用原站的 repo），並設成 **Public**（免費 Pages 需要公開 repo）。
2. Settings → Pages → Source 選 **GitHub Actions**。
3. Actions 分頁啟用 workflow「更新網站」，按 **Run workflow** 跑第一次（首次會回補台股歷史，約 15 分鐘）。
4. 網址為 `https://<帳號>.github.io/<repo>/`。
5. 選填：repo Secrets 設 `GOOGLE_TRANSLATE_KEY`（英日標題翻譯）、`JIN10_FEED_URL`（金十授權來源）。

運作方式：
- `.github/workflows/site.yml`：平日盤中每 10～15 分鐘、其餘每 3 小時執行 `scripts/ci-run.js`（只跑到期的工作），再 `scripts/build-static.js` 產生 `dist/` 發布。
- 長期資料（歷史、融資、快照、執行紀錄）存在 `state` 分支；即時報價等易變檔存在 Actions cache。
- 族群計算在瀏覽器以 `public/radar-core.js` 進行（與伺服器版同一份程式）；Podcast 搜尋在瀏覽器以預先產生的索引查詢，不呼叫 AI。
- 管理匯入：把 CSV 放進 `imports/`（`margin-ranking.csv`、`wantgoo-tse-exetf.csv`、`wantgoo-otc-exetf.csv`、`qqq-holdings.csv`）推上去即自動驗證匯入；驗證失敗不取代舊資料，結果寫入執行紀錄。
- 手動更新：Actions →「更新網站」→ Run workflow，可在 job 欄填工作名稱（例 `margin-ranking`）。

免費版限制：行情約 10～15 分鐘更新一次（GitHub 排程可能再延遲數分鐘）；個股 5／15 分鐘量能與 VWAP 需要即時後端，顯示「—」，分時圖改用 TradingView 官方小工具。

## 部署 B：常駐伺服器（付費，即時度較高）

1. 建一個新的 Git repo 放這份原始碼（不要用原站的 repo）。
2. 任一支援 Docker 與持久磁碟、可常駐的平台。附 `deploy/render.yaml`（Render Starter＋1 GB 磁碟）。
   其他平台：用 `Dockerfile`，把持久磁碟掛到 `/data`，設定 `ADMIN_TOKEN`。
3. 首次啟動後，排程會自動建立名單並回補歷史（台股約 10 分鐘，日股約 2 分鐘）。
4. 備援排程：把 `deploy/render-after-hours.yml` 移到 `.github/workflows/`，並在 repo Secrets 設 `RADAR_URL`、`RADAR_ADMIN_TOKEN`。

> 若改用會縮到零的平台（如 Cloud Run），程序內排程不會在無流量時執行，必須改由 Cloud Scheduler 呼叫 `/api/admin/run/:job`，並把 `DATA_DIR` 換成持久儲存。

## Podcast 匯入

```bash
node tools/import-podcasts.js podcasts.json --images 摘要圖資料夾
node tools/make-summary-card.js podcasts/episodes/<id>.json   # 沒有摘要圖時產生 SVG 摘要圖
python tools/transcribe.py EP721.mp3 --show gooaye --episode EP721 --json-segments   # 本機轉錄
```

單集格式與參考站相同（`id, showId, episodeLabel, title, date, sections[].items[{title,text,time,label,links}]`），可再加 `transcript: [{time,text}]` 供逐字稿搜尋。

## CSV 格式

- 融資維持率排行：`date,code,name,ratio,close,cost,balance,change1,change20,industry`
- 維持率序列（玩股網上市／上櫃扣除 ETF）：`date,value`
- NASDAQ 100 持倉（QQQ）：含 `Ticker`、`Weight` 欄位

## 資料來源與授權狀態

見 `DATA_SOURCES.md`。

## 盤中強勢股 Telegram 摘要

台股交易日 09:30、10:30（台北時間）由「更新網站」Actions 自動送一則摘要到你的 Telegram（`scripts/telegram-digest.js`）。

1. 在 Telegram 找 @BotFather，輸入 `/newbot` 建立機器人，取得 bot token。
2. 對你的新機器人按「開始」並隨便傳一句話，再到 @userinfobot 取得你的 chat id（一串數字）。
3. 到 repo 的 Settings → Secrets and variables → Actions，新增 `TELEGRAM_BOT_TOKEN` 與 `TELEGRAM_CHAT_ID` 兩個 secrets。
4. Actions → Telegram 測試 → Run workflow，會立刻送一則測試摘要（不要用「更新網站」送測試：盤中接力會把排隊中的手動執行取消）。

本機預覽訊息：`DATA_DIR=data node scripts/telegram-digest.js --dry`

### 改用永豐 Shioaji 即時報價（選用）

設定 `SHIOAJI_API_KEY`、`SHIOAJI_SECRET_KEY` 兩個 secrets 後，摘要時段會先用永豐快照抓上市櫃即時報價（`scripts/shioaji_snapshot.py`），失敗時自動改回 Yahoo 延遲報價。首次使用需在平日 08:00–18:00 跑一次 Actions「永豐模擬測試」（mode=test），約 5 分鐘後再以 mode=check 確認審核通過。

永豐即時報價只用在 Telegram 摘要，不會存進公開的 `state` 分支，也不會放上網站；網站維持延遲報價。

## 成長股名單（每晚更新）

台股、投資期 3～6 個月。規則全部在 `lib/growth-score.js`：先淘汰（成交金額、本業虧損、營收年增、本益比、離季線、融資維持率、處置與變更交易），再依成長 50%、動能 25%、法人 10%、技術位置 10%、估值 5% 計分。名單最多 20 檔、同產業最多 5 檔；跌出前 80 名、連 10 天收在季線下、營收連兩個月年增轉負、或本業轉虧就剔除，漲多或本益比升高不剔除；加權指數在季線下時不加新股票。

- 每晚結果：`state` 分支 `tw/growth-latest.json`（頁面用）與 `tw/growth-days/<日期>.json`（進出紀錄）。同一天重跑會從前一個交易日的名單重新計算，不會重複累加。
- 去年同季財報：`seed/tw-fin.json`（2025Q1～2026Q2），之後由 `tw-financials` 逐季累積。
- 改規則後要重跑回測，頁面上的回測數字存在 `seed/growth-backtest.json`：

```bash
node tools/backtest/fetch.js <快取目錄> prices <state 分支目錄>   # 股價；另有 mops（財報、月營收）、inst-tse、inst-otc（法人），可中斷續跑
node tools/backtest/run.js <快取目錄> <state 分支目錄> <結果.json> --publish
```

## 波段選股（`#swing`）

每天自動從台、日、美股篩出投資期 3～6 個月的候選，附入選理由與待確認項目；另有倉位計算與觀察清單。成長股名單以營收與獲利成長為主、只看台股，這一頁以趨勢與相對強度為主，兩邊分數不合併。

- 規則、評級、倉位、Prompt 與匯入驗證都在 `public/swing-core.js`；`sources/swing.js` 只輸出公開的市場特徵到 `api/swing-<市場>.json`。
- 打開頁面就是「今晚候選」：每個市場先過門檻（成交金額、趨勢多頭、強於大盤、近 5 日無爆量下跌、非處置股），再依自動檢核的符合項數排序，最多 20 檔、同族群最多 5 檔。規則在 `swing-core.js` 的 `eligible`、`screen`。
- 有資料的項目自動判斷並顯示依據，使用者可以改；沒有資料的項目顯示「待確認」，不給分也不算通過。
- 美股範圍是 S&P 500 加觀察名單 60 檔，每天收盤後掃描一次，只存特徵（`swing/us-stocks`）；美股看板仍是 60 檔。日美財報只查通過門檻的股票，同一檔 3 天內不重查。
- 櫃買指數收盤累積滿 70 天後才會判斷大盤狀態。
- 個人資料存在瀏覽器 localStorage：`radar.swing.v1`（清單與大盤筆記）、`radar.swing.funds`（資金）、`radar.swing.timer`。不會上傳，換裝置用匯出／匯入 JSON；匯出預設不含資金。
- AI 健檢只組裝並複製 Prompt，不呼叫 AI；內容不含總資金、股數與持有狀態。
