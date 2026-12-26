"""永豐 Shioaji 模擬測試與簽署狀態查詢（GitHub Actions「永豐模擬測試」手動執行）。

用法：python scripts/shioaji_sim_test.py test   模擬登入＋模擬下單（不會成交）
      python scripts/shioaji_sim_test.py check  以正式環境登入，查看帳戶是否已通過審核
repo 是公開的，執行紀錄任何人都看得到，所以這裡不印出帳號、身分證字號等個資。
"""
import os
import sys
import time

from sj_quiet import safe_error, say  # 必須在 shioaji 之前
import shioaji as sj

KEY = os.environ.get("SHIOAJI_API_KEY", "")
SECRET = os.environ.get("SHIOAJI_SECRET_KEY", "")


def login(simulation):
    api = sj.Shioaji(simulation=simulation)
    accounts = api.login(api_key=KEY, secret_key=SECRET)
    return api, accounts


def contract(api, code):
    if hasattr(api, "contracts") and hasattr(api.contracts, "get"):
        return api.contracts.get(code)
    return api.Contracts.Stocks[code]


def test():
    api, accounts = login(True)
    say(f"模擬登入成功，帳戶數 {len(accounts)}")
    c = contract(api, "2890")
    base = dict(action=sj.Action.Buy, price=28, quantity=1, price_type=sj.StockPriceType.LMT,
                order_lot=sj.StockOrderLot.Common, order_cond=sj.StockOrderCond.Cash, account=api.stock_account)
    try:
        order = sj.StockOrder(order_type=sj.OrderType.ROD, **base)
    except TypeError:
        order = sj.StockOrder(time_in_force=sj.OrderType.ROD, **base)
    trade = api.place_order(c, order)
    status = getattr(getattr(trade, "status", None), "status", None)
    say(f"模擬下單已送出（2890 買 1 張 28 元，模擬環境不會成交），狀態：{status}")
    time.sleep(2)
    api.logout()
    say("完成。約 5 分鐘後到「永豐模擬測試」選 check 再跑一次，確認審核是否通過。")


def check():
    api, accounts = login(False)
    for a in accounts:
        kind = type(a).__name__
        say(f"{kind}：{'已通過' if getattr(a, 'signed', False) else '尚未通過'}")
    api.logout()


if __name__ == "__main__":
    if not KEY or not SECRET:
        say("缺少 SHIOAJI_API_KEY 或 SHIOAJI_SECRET_KEY")
        sys.exit(1)
    try:
        (check if (sys.argv[1:] or ["test"])[0] == "check" else test)()
    except Exception as e:
        say(f"執行失敗：{safe_error(e)}")
        sys.exit(1)
