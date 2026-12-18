"""抓美元兌新台幣匯率（Yahoo Finance TWD=X 月線），寫入 data/usdtwd.json。

用途：進口煤價以美元計價，換算台幣成本時要乘匯率；有匯率才能把「煤價變動」
拆成「價格效果」與「匯率效果」。月報沒有匯率表，改用 Yahoo Finance 公開端點。

輸出格式：
{
  "source": "Yahoo Finance TWD=X",
  "monthly": [{"d": "2026-09", "p": 31.23}, ...],   # 月底收盤
  "annual":  [{"y": 2026, "p": 31.5}, ...]          # 月資料平均
}
舊月份保留在 JSON 中累積；抓不到就維持原檔不覆寫。
"""
import datetime
import json
import sys
import time
import urllib.request
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / "data"
OUT = DATA / "usdtwd.json"
START = datetime.date(2011, 1, 1)          # 101 年起（決算書燃料資料起點）
URL = "https://query1.finance.yahoo.com/v8/finance/chart/TWD=X"
TAIPEI_TZ = datetime.timezone(datetime.timedelta(hours=8))
# USD/TWD 合理區間：過濾 Yahoo 偶發錯價（例如 2014-12 曾回傳 3.67）
MIN_VALID_RATE = 20.0
MAX_VALID_RATE = 45.0


def is_valid_rate(val):
    return isinstance(val, (int, float)) and MIN_VALID_RATE <= float(val) <= MAX_VALID_RATE


def get_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.loads(resp.read().decode("utf-8"))


def parse_chart_response(data):
    results = (data.get("chart") or {}).get("result") or []
    if not results:
        raise ValueError("Yahoo 回傳格式缺少 chart.result")
    res = results[0]
    ts = res.get("timestamp") or []
    quotes = ((res.get("indicators") or {}).get("quote") or [{}])[0]
    closes = quotes.get("close") or []
    out = {}
    for t, c in zip(ts, closes):
        if c is None or not is_valid_rate(c):
            continue
        # 使用台灣時區（UTC+8），避免 Yahoo 月線時間戳因夏令時間落在前月 30 日 23:00 UTC 而吃掉 10 月
        dt = datetime.datetime.fromtimestamp(t, tz=TAIPEI_TZ)
        out[f"{dt.year}-{dt.month:02d}"] = round(float(c), 4)
    if not out:
        raise ValueError("Yahoo 沒有回傳任何有效匯率")
    return out


def fetch_monthly():
    p1 = int(datetime.datetime(START.year, START.month, 1, tzinfo=TAIPEI_TZ).timestamp())
    p2 = int(time.time())
    url = f"{URL}?interval=1mo&period1={p1}&period2={p2}"
    return parse_chart_response(get_json(url))


def compute_annual(monthly):
    by_year = {}
    for row in monthly:
        y = int(row["d"][:4])
        by_year.setdefault(y, []).append(row["p"])
    return [{"y": y, "p": round(sum(v) / len(v), 4)} for y, v in sorted(by_year.items())]


def main():
    new = fetch_monthly()
    old = {}
    if OUT.exists():
        for row in json.loads(OUT.read_text(encoding="utf-8")).get("monthly", []):
            if is_valid_rate(row.get("p")):
                old[row["d"]] = row["p"]
    old.update(new)
    monthly = [{"d": d, "p": p} for d, p in sorted(old.items())]
    annual = compute_annual(monthly)

    DATA.mkdir(exist_ok=True)
    OUT.write_text(
        json.dumps({"source": "Yahoo Finance TWD=X", "monthly": monthly, "annual": annual},
                   ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )
    print(f"usdtwd.json 月資料 {len(monthly)} 筆，最新 {monthly[-1]}；年資料 {len(annual)} 筆，最新 {annual[-1]}")


if __name__ == "__main__":
    if sys.argv[1:] == ["--test"]:
        # 1. 驗證 UTC 9/30 23:00（台灣 10/01 07:00）歸入 10 月，且過濾 3.67 離群值
        sep_ts = int(datetime.datetime(2024, 9, 1, 0, 0, tzinfo=datetime.timezone.utc).timestamp())
        oct_dst_ts = int(datetime.datetime(2024, 9, 30, 23, 0, tzinfo=datetime.timezone.utc).timestamp())
        dec_ts = int(datetime.datetime(2024, 12, 1, 0, 0, tzinfo=datetime.timezone.utc).timestamp())
        parsed = parse_chart_response({
            "chart": {"result": [{
                "timestamp": [sep_ts, oct_dst_ts, dec_ts],
                "indicators": {"quote": [{"close": [31.86, 32.05, 3.67]}]},
            }]}
        })
        assert parsed == {"2024-09": 31.86, "2024-10": 32.05}, parsed
        # 2. 年均匯率由月資料平均而來
        annual = compute_annual([{"d": "2026-01", "p": 32.0}, {"d": "2026-02", "p": 33.0}])
        assert annual == [{"y": 2026, "p": 32.5}], annual
        print("ok")
    else:
        main()
