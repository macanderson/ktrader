"""Download what the study of Kalshi's cash rewards for waiting orders needs (research/study/rewards.py).

Kalshi splits a daily pool among everybody whose orders wait near the best price of a rewarded market.  It publishes
which market paid how much and when, but not how deep the books were, so this script also records the books.

Stages; each can be stopped and started again
  programmes  every reward programme, finished and running
  quotes      quotes for the windows in --list, one candle every 1 or 60 minutes (--every)
  results     category, closing time and result of the events in --list
  books       the books of every rewarded market, every five minutes for --hours
  tape        single trades for the windows in --list

A list is a file that the study writes: ticker, event, start, end.  One request at a time and 60 tokens a second on
average, because everybody behind this address shares 200 a second.  Output (git-ignored): data/kalshi/rewards.

Usage: uv run --with httpx --with pandas --with pyarrow --with scipy \
         python research/fetch/rewards.py quotes --list sample --every 1
"""

from __future__ import annotations

import argparse
import json
import time

import httpx
import numpy as np
import pandas as pd

import kalshi_api
import tapes
from kalshi_15m import atomic_write_parquet

OUT, RATE = tapes.ROOT / "data/kalshi/rewards", 60
HOUR = pd.Timedelta(hours=1)
PRICES = [f"{side}_{k}" for side in ("bid", "ask", "px") for k in ("open", "high", "low", "close")]
MARKET = ("ticker", "status", "result", "open_time", "close_time", "expected_expiration_time", "price_level_structure", "yes_bid_dollars", "yes_ask_dollars")
http, due = httpx.Client(timeout=60, headers={"User-Agent": tapes.USER_AGENT}), 0.0


def get(path: str, cost: int, **params) -> dict:
    global due
    refusals = 0
    for _ in range(3000):
        time.sleep(max(0.0, due - time.monotonic()))
        try:
            r = http.get(tapes.BASE + path, params=params)
        except httpx.TransportError:
            time.sleep(1)
            continue
        if r.status_code != 429 and r.status_code < 500:
            due = max(due, time.monotonic()) + cost / RATE
            r.raise_for_status()
            return r.json()
        refusals += 1
        time.sleep(kalshi_api.wait_after(refusals, r.headers, cost))
    raise TimeoutError(path)


def programmes(*statuses: str) -> pd.DataFrame:
    rows, more = [], [{"status": s} for s in statuses]
    while more:
        page = get("/incentive_programs", 10, limit=1000, **(query := more.pop()))
        rows += page["incentive_programs"]
        more += [{**query, "cursor": page["next_cursor"]}] if page.get("next_cursor") else []
    return tidy(pd.DataFrame(rows))


def tidy(p: pd.DataFrame) -> pd.DataFrame:
    out = pd.DataFrame({"ticker": p.market_ticker, "event": p.event_ticker, "series": p.series_ticker})
    out["on"], out["off"] = (pd.to_datetime(p[x], utc=True, format="ISO8601") for x in ("start_date", "end_date"))
    out["usd"], out["target"], out["discount"] = p.period_reward / 1e4, p.target_size_fp.astype(float), p.discount_factor_bps / 1e4
    return out[(out.off > out.on) & (p.incentive_type == "liquidity")].reset_index(drop=True)


def quotes(name: str, s: pd.DataFrame, every: int) -> None:
    folder = OUT / f"{name}-{'minutes' if every == 1 else 'hours'}"
    folder.mkdir(parents=True, exist_ok=True)
    for (start, end), g in s.drop_duplicates(["ticker", "start"]).groupby(["start", "end"]):
        n = min(100, int(10_000 / ((end - start) / HOUR * 60 / every + 1)))  # an answer holds at most 10,000 candles
        for i in range(0, len(g), n):
            path = folder / f"{start:%m%d%H}-{i:04d}.parquet"
            if not path.exists():
                window = {"start_ts": int(start.timestamp()), "end_ts": int(end.timestamp()), "period_interval": every}
                atomic_write_parquet(candles(list(g.ticker[i : i + n]), window), path)


def candles(tickers: list[str], window: dict) -> pd.DataFrame:
    rows, query = [], {"market_tickers": ",".join(tickers), "include_latest_before_start": "true", **window}
    for m in get("/markets/candlesticks", 50, **query)["markets"]:
        for x in m["candlesticks"]:
            sides = [x.get(side) or {} for side in ("yes_bid", "yes_ask", "price")]
            prices = [side.get(f"{k}_dollars") for side in sides for k in ("open", "high", "low", "close")]
            rows.append((m["market_ticker"], x["end_period_ts"], *prices, sides[2].get("mean_dollars"), x["volume_fp"]))
    d = pd.DataFrame(rows, columns=["ticker", "ts", *PRICES, "px_mean", "volume"])
    return d.astype(dict.fromkeys([*PRICES, "px_mean", "volume"], float))


def results(s: pd.DataFrame) -> None:
    path = OUT / "events.jsonl"
    done = {json.loads(x)["event"] for x in path.read_text().splitlines()} if path.exists() else set()
    with path.open("a") as f:
        for e in sorted(set(s.event) - done):
            d = get(f"/events/{e}", 10, with_nested_markets="true")["event"]
            row = {"event": e, "series": d["series_ticker"], "category": d["category"], "title": d["title"]}
            f.write(json.dumps({**row, "markets": [{k: m.get(k) for k in MARKET} for m in d.get("markets") or []]}) + "\n")


def tape(name: str, s: pd.DataFrame) -> None:
    rows = []
    for w in s.itertuples():
        window = {"min_ts": int(w.start.timestamp()), "max_ts": int(w.end.timestamp())}
        while True:
            page = get("/markets/trades", 50, ticker=w.ticker, limit=1000, **window)
            for x in page["trades"]:
                rows.append((w.ticker, x["created_time"], float(x["yes_price_dollars"]), float(x["count_fp"]), x.get("taker_outcome_side") or x["taker_side"]))
            if not page.get("cursor") or page["cursor"] == window.get("cursor"):
                break
            window["cursor"] = page["cursor"]
    pd.DataFrame(rows, columns=["ticker", "time", "price", "size", "taker"]).to_parquet(OUT / f"{name}-tape.parquet")


def books(hours: float) -> None:
    (OUT / "books").mkdir(parents=True, exist_ok=True)
    until = time.time() + 3600 * hours
    while (now := time.time()) < until:
        running, rows = programmes("active"), []
        names = sorted(set(running.ticker))
        for i in range(0, len(names), 100):
            for m in get("/markets/orderbooks", 10, tickers=names[i : i + 100])["orderbooks"]:
                for side in ("yes", "no"):
                    levels = sorted(((float(a), float(b)) for a, b in m["orderbook_fp"].get(f"{side}_dollars") or []), reverse=True)
                    better = np.cumsum([0.0, *[size for _, size in levels]])  # contracts waiting at better prices
                    rows += [(m["ticker"], side[0], price, size, time.time()) for (price, size), b in zip(levels, better) if b < 3000]
        running.to_parquet(OUT / f"books/programmes-{now:.0f}.parquet")
        pd.DataFrame(rows, columns=["ticker", "side", "price", "size", "at"]).to_parquet(OUT / f"books/books-{now:.0f}.parquet")
        time.sleep(max(0.0, 300 - (time.time() - now)))


def main() -> None:
    args = argparse.ArgumentParser()
    args.add_argument("stage", choices=["programmes", "quotes", "results", "books", "tape"])
    args.add_argument("--list", default="sample")
    args.add_argument("--every", type=int, choices=[1, 60], default=1)
    args.add_argument("--hours", type=float, default=3.0)
    a = args.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    if a.stage == "programmes":
        programmes("active", "paid_out").to_parquet(OUT / "programmes.parquet")
    elif a.stage == "books":
        books(a.hours)
    else:
        s = pd.read_parquet(OUT / f"{a.list}.parquet")
        results(s) if a.stage == "results" else tape(a.list, s) if a.stage == "tape" else quotes(a.list, s, a.every)


if __name__ == "__main__":
    main()
