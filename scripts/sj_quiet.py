"""讓永豐 Shioaji 套件的輸出不進執行紀錄。

repo 是公開的，Actions 執行紀錄別人也看得到，而套件的連線訊息不適合公開。
訊息可能由底層函式庫直接寫到檔案描述子，所以在描述子層級導向 /dev/null，
自己的訊息改用 say() 輸出。必須在 import shioaji 之前 import 本模組。
"""
import os
import re
import sys

sys.stdout.flush()
sys.stderr.flush()
_log = os.fdopen(os.dup(1), "w", encoding="utf-8")
_null = os.open(os.devnull, os.O_WRONLY)
os.dup2(_null, 1)
os.dup2(_null, 2)
os.close(_null)


def say(msg):
    print(msg, file=_log, flush=True)


def safe_error(e):
    """錯誤訊息遮掉含 5 位以上連續數字的字串（帳號、證號、連線識別）後才可印出。"""
    return f"{type(e).__name__}：{re.sub(r'[A-Za-z0-9_-]*[0-9]{5,}[A-Za-z0-9_-]*', '***', str(e))[:200]}"
