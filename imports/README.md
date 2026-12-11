# CSV 匯入資料夾

把 CSV 上傳到這裡，下一次「更新網站」排程（或在 Actions 手動 Run workflow）會自動驗證並匯入。
同一份檔案只匯入一次；驗證失敗不會替換現有資料，錯誤會寫進網站「更新紀錄」與 Actions 日誌。

| 檔名 | 欄位 | 用途 |
|---|---|---|
| `margin-ranking.csv` | date,code,name,ratio,close,cost,balance,change1,change20,industry | 融資維持率最低 TOP 100（授權資料） |
| `wantgoo-tse-exetf.csv` | date,value | 上市融資維持率（扣除 ETF） |
| `wantgoo-otc-exetf.csv` | date,value | 上櫃融資維持率（扣除 ETF） |
| `qqq-holdings.csv` | Ticker,Name,Weight | NASDAQ 100 權重（Invesco QQQ 持倉） |
