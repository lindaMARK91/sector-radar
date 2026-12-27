# 資料來源、授權與雲端可用性（2026-12-11 實測）

「雲端實測」是在本專案的雲端環境直接連線的結果；部署到其他主機時 IP 不同，結果可能不同。

| 功能 | 來源 | 雲端實測 | 授權狀態 | 網站上的處理 |
|---|---|---|---|---|
| 台股名單、股數、產業 | 證交所 OpenAPI `t187ap03_L`、櫃買 `mopsfin_t187ap03_O` | 可用 | 政府資料開放授權，需標示來源 | 每工作日 07:30 更新 |
| 台股每日收盤、歷史 | 證交所 `MI_INDEX`、櫃買 `afterTrading/otc` | 可用，但連續請求會被暫時封鎖（HTTP 307） | 同上 | 每次間隔 3 秒，封鎖時退避 10 分鐘 |
| 櫃買指數收盤 | 櫃買 OpenAPI `tpex_index` | 可用 | 同上 | 盤中無即時來源，只顯示官方收盤＋推估值 |
| 台股盤中（約延遲 20 分） | Yahoo Finance 非官方圖表介面 | 可用 | **非官方介面，條款限個人用途；對外商用需另購授權** | 依使用者指示採用，畫面標延遲 |
| 日股名單 | JPX 上場銘柄一覧 xlsx | 可用 | 公開資料 | 月更 |
| 日股盤中與日線 | Yahoo Finance | 可用 | 同台股盤中 | 延遲約 20 分 |
| 美股 60 檔 | Yahoo Finance 1 分 K | 可用 | 同上 | 延遲約 15 分；分鐘欄位為滾動報酬 |
| 加權指數報價、日經 225、S&P 500、NASDAQ 100 報價 | Yahoo | 可用 | 同上 | 與推估值分開顯示 |
| TOPIX 指數報價 | Yahoo 無此代號 | 不可用 | — | 只顯示推估值並註明 |
| 日經 225／TOPIX 權重 | 野村 NEXT FUNDS 1321、1306 每日組成 CSV | 可用 | 公開揭露資料，轉載需確認 | 股數 × 前一日收盤近似 |
| S&P 500 權重 | SPDR SPY 每日持倉 xlsx | 可用 | 公開揭露資料 | 直接用權重 |
| NASDAQ 100 權重 | Invesco QQQ 持倉下載 | **被拒（HTTP 406）** | 公開揭露資料 | 管理者 CSV 匯入；未匯入時暫停估算並說明 |
| 跑馬燈：非凡財經 | YouTube 播放清單 RSS `PLAdExbOo1R3w` | 可用 | YouTube 官方 RSS，只顯示標題與連結 | 排除錢線百分百、完整版、直播 |
| 跑馬燈：CNBC | CNBC RSS | **被拒（HTTP 403）** | 官方 RSS | 自動改用 CNBC Television 官方 YouTube RSS |
| 跑馬燈：東京電視台 BIZ | テレ東BIZ 官方 YouTube RSS | 可用 | 同上 | 排除 LIVE 與完整節目 |
| 跑馬燈：金十 | jin10.com | 網站無公開 API；模擬其網頁用戶端的請求方式未採用 | **需授權或官方發布網址** | 設定 `JIN10_FEED_URL` 前停用 |
| 標題翻譯 | Google Cloud Translation API | 需金鑰 | 付費 API | 未設定時顯示原文；譯文快取 |
| 個股公告 | 證交所 `t187ap04_L`、櫃買 `mopsfin_t187ap04_O` 重大訊息 | 可用 | 政府開放資料 | 日美股顯示「—」 |
| 融資餘額（億元） | 證交所 `MI_MARGN`「融資金額(仟元)」、櫃買 `margin/balance`「融資金(仟元)」 | 可用 | 政府資料 | 21:00 起查詢；證交所以次日「前日餘額」回填 |
| 證交所全市場擔保維持率 | 由證交所個股融資餘額 × 收盤 ÷ 融資金額推估 | 可用 | 政府資料 | 標示「推估」，含 ETF |
| 上市／上櫃扣除 ETF 維持率 | 玩股網 | **被 Cloudflare 擋下** | **需授權** | 管理者 CSV 匯入（`date,value`），兩條序列分開儲存 |
| 融資維持率 TOP 100 | 證交所＋櫃買個股融資餘額＋官方收盤推估 | 可用 | 政府資料 | 18:30 起；個股推估與券商整戶維持率不同 |
| ToAlpha | — | 未連線 | 只作功能參考 | 未使用其資料 |
| TradingView 熱圖、篩選器 | 官方嵌入小工具 | 由瀏覽器載入 | 官方允許嵌入 | 美股頁面 |
| Podcast 整理稿 | 使用者提供 | — | 使用者確認可移植 | 目前匯入 1 集樣本，其餘待提供匯出檔與摘要圖 |

## 月營收與集保（2026-12-13 新增）
| 資料 | 來源 | 更新 | 備註 |
|---|---|---|---|
| 月營收（最新月） | 證交所 OpenAPI `t187ap05_L`、櫃買 OpenAPI `mopsfin_t187ap05_O` | 每天 08:30、18:10（台灣） | 每月 10 日前陸續公布 |
| 月營收（歷史回補 36 個月） | 公開資訊觀測站 `mopsov.twse.com.tw/nas/t21/{sii,otc}/t21sc03_YYY_M_0.html` | 缺月份時自動補 | 用於「創新高」與連續月數 |
| 集保股權分散 | 集保結算所開放資料 `opendata.tdcc.com.tw/getOD.ashx?id=1-5` | 每天 10:00、20:30 檢查 | 只提供最新一週；週變化自本站收錄起累積 |

## 估值與三大法人（2026-12-14 新增）

| 資料 | 來源 | 頻率 | 備註 |
|---|---|---|---|
| 本益比／殖利率／股價淨值比（最新） | 證交所 OpenAPI `exchangeReport/BWIBBU_ALL`、櫃買 OpenAPI `tpex_mainboard_peratio_analysis` | 每個交易日 | 本益比用近四季 EPS，虧損為「-」 |
| 本益比等歷史（每週一筆、近兩年） | 證交所 `rwd/zh/afterTrading/BWIBBU_d`、櫃買 `www/zh-tw/afterTrading/peQryDate` | 首次分批回補 | 每次請求間隔 6 秒；整週休市記在 `tw/val-empty` 不再重試 |
| 董監持股與質押 | 證交所 OpenAPI `opendata/t187ap11_L`（CSV）、櫃買 OpenAPI `mopsfin_t187ap11_O` | 每月 | 董監含法人代表人，同名去重；比例＝持股 ÷ 已發行股數 |
| 股利分派 | 證交所 OpenAPI `opendata/t187ap45_L` | 每日檢查 | 只有上市、近兩個股利年度；櫃買 `mopsfin_t187ap39_O` 已停更（停在 2021 年），不採用 |
| 除權息預告 | 證交所 `exchangeReport/TWT48U_ALL`、櫃買 `tpex_exright_prepost` | 每日檢查 | 累積保存近兩年 |
| 資產負債表（逐季累積） | 證交所 OpenAPI `opendata/t187ap07_L_{ci,basi,bd,fh,ins,mim}`、櫃買 `mopsfin_t187ap07_O_*` | 每季 | 與綜合損益表存在同一季別；ROE 年化、負債比、流動比 |
| 三大法人買賣超 | 證交所 `rwd/zh/fund/T86`（ALLBUT0999）、櫃買 `www/zh-tw/insti/dailyTrade` | 每個交易日下午 | 外資含外資自營商；自營商含自行買賣與避險；存成張 |

做不到的項目：分點券商進出（證交所買賣日報表需要驗證碼）、多年歷史財報（公開資訊觀測站的歷史查詢頁拒絕雲端主機），財報只能從現在起每季累積。

## 個股查詢頁（類財報狗，2026-12-14 新增）

歷史資料由使用者的瀏覽器直接向 FinMind 開放資料 `https://api.finmindtrade.com/api/v4/data` 讀取（不需金鑰、允許跨網域；免費額度約每個 IP 每小時 300 次）。查一檔約 6 次請求，切到「董監與籌碼」的三大法人／外資持股／融資融券再多 3 次。

| 資料集 | 用途 |
|---|---|
| `TaiwanStockFinancialStatements`（2011 起，單季） | 損益表、利潤比率、成長率、EPS（第四季與淨利對不上時以前三季比例估算並標「估」） |
| `TaiwanStockBalanceSheet`（2011 起） | 資產與負債組成、每股淨值、週轉率、流速動比、金融借款、盈再率 |
| `TaiwanStockCashFlowsStatement`（2011 起，年初累計數，前端換算單季） | 現金流量表、自由現金流、利息保障倍數、CROIC、F 分數、現金流折現 |
| `TaiwanStockMonthRevenue`、`TaiwanStockPrice`、`TaiwanStockDividend` | 月營收、每週收盤、股利政策、殖利率、各種河流圖與評價模型 |
| `TaiwanStockInstitutionalInvestorsBuySell`、`TaiwanStockMarginPurchaseShortSale`、`TaiwanStockShareholding` | 三大法人、融資融券、外資持股比率（按需讀取） |
| 本站 `fund/<代號>.json` | 董監持股／質押月歷史、千張大戶週歷史（本站自行累積） |

對照財報狗個股頁 8 大類 57 個子頁，做不到或只能部分做的：電子書（季報、年報 PDF；公開資訊觀測站 `doc.twse.com.tw` 會擋程式連續讀取，只連到官方的各年度檔案清單，`mtype=A` 為財務報告、`mtype=F` 為股東會資料且年度填股東會那一年）、法說會（公開資訊觀測站擋外部讀取，只放連結）、營業費用拆解（免費資料只有費用總額）、分點籌碼（需驗證碼或付費）、產品組合／產品成長／銷貨地區／供應商／客戶（年報文字表格，無結構化免費資料）。董監持股與千張大戶的公開資料只有最新一期，歷史由本站開始收集後累積；FinMind 的 `TaiwanStockHoldingSharesPer`、`TaiwanStockMarketValue` 需付費等級。

## 成長股名單（2026-12-26 新增）

| 資料 | 來源 | 用途 | 備註 |
|---|---|---|---|
| 處置股 | 證交所 OpenAPI `announcement/punish`、櫃買 `tpex_disposal_information` | 淘汰條件 | 已公布未開始的處置也排除 |
| 變更交易、分盤、管理股票 | 證交所 OpenAPI `exchangeReport/TWT85U`、櫃買 `tpex_cmode` | 淘汰條件 | 四份有一份失敗時沿用上次名單並在頁面標示 |
| 過去各季損益（全市場） | 公開資訊觀測站 `mopsov.twse.com.tw/mops/web/ajax_t163sb04` | `seed/tw-fin.json` 與回測 | 常回 307 暫時封鎖，只在本機慢速下載，不進排程 |
| 回測股價 | Yahoo Finance 日線（還原股利） | 回測 | 不含已下市公司 |

## 波段選股（2026-12-26 新增）

| 資料 | 來源 | 用途 | 備註 |
|---|---|---|---|
| 日經 225、1306 ETF、美元兌日圓日線 | Yahoo Finance | 日股大盤狀態、相對強度、匯率 | Yahoo 沒有 TOPIX 日線，用追蹤 TOPIX 的 1306 ETF 代表 |
| S&P 500、QQQ、費城半導體日線 | Yahoo Finance | 美股大盤狀態、相對強度 | |
| S&P 500 成分股日線與類股分類 | 名單來自 SPY 持倉，資料來自 Yahoo Finance | 美股篩選範圍 | 每天收盤後一次，只存特徵；分類查過就沿用 |
| 日美股季度營收、毛利、營益、淨利 | Yahoo Finance fundamentals-timeseries | 業績底氣、日股決算成長 | 只查通過門檻的股票；金融業沒有毛利與營益 |
| XLE、XRT、IGV、SMH 等 16 檔日線 | Yahoo Finance | 美股族群的板塊 ETF | 對應表在 `sources/swing.js` |

沒有接入、需使用者自行確認：投信持股比率、當沖率、隔日沖分點、日股業績上修與信用倍率、美股財報預期與財報日。
