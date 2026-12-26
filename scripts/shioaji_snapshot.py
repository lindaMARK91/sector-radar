"""用永豐 Shioaji 快照抓台股上市櫃即時報價，寫到 DATA_DIR/tw/sj-live.json，給 Telegram 摘要使用。

只在摘要時段執行（一天兩次），每次約 4 次快照請求（每次最多 500 檔），抓完即登出。
成交量：Shioaji 股票單位為「張」，這裡換成「股」以和 Yahoo 資料一致。
"""
import json
import os
import sys
import time
from datetime import datetime, timezone

from sj_quiet import safe_error, say  # 必須在 shioaji 之前
import shioaji as sj

DATA = os.environ.get("DATA_DIR", "data")


def main():
    key, secret = os.environ.get("SHIOAJI_API_KEY"), os.environ.get("SHIOAJI_SECRET_KEY")
    if not key or not secret:
        say("未設定永豐金鑰，略過")
        return
    with open(os.path.join(DATA, "tw", "universe.json"), encoding="utf-8") as f:
        codes = [s["code"] for s in json.load(f)["stocks"]]
    api = sj.Shioaji(simulation=False)
    api.login(api_key=key, secret_key=secret, subscribe_trade=False)
    try:
        get = (lambda c: api.contracts.get(c)) if hasattr(api, "contracts") and hasattr(api.contracts, "get") else (lambda c: api.Contracts.Stocks[c])
        contracts, missing = [], []
        for c in codes:
            try:
                k = get(c)
            except Exception:
                k = None
            (contracts.append(k) if k is not None else missing.append(c))
        quotes = []
        for i in range(0, len(contracts), 500):
            for s in api.snapshots(contracts[i:i + 500]):
                if not s.close:
                    continue
                prev = round(s.close - s.change_price, 4) if s.change_price is not None else None
                quotes.append({"code": s.code, "price": s.close, "previousClose": prev, "volume": (s.total_volume or 0) * 1000,
                               "high": s.high or None, "low": s.low or None})
            time.sleep(0.3)
    finally:
        api.logout()
    now = datetime.now(timezone.utc).isoformat()
    out = {"source": "永豐 Shioaji 快照", "delayMinutes": 0, "fetchedAt": now, "sourceTime": now, "quotes": quotes, "missingCodes": missing}
    os.makedirs(os.path.join(DATA, "tw"), exist_ok=True)
    with open(os.path.join(DATA, "tw", "sj-live.json"), "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False)
    say(f"永豐快照 {len(quotes)} 檔，缺 {len(missing)} 檔")


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # 失敗時摘要自動改用 Yahoo 延遲報價
        say(f"永豐快照失敗：{safe_error(e)}")
        sys.exit(1)
