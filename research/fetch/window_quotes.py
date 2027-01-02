"""Download the settled markets and the one-minute quotes of any 5-minute or 15-minute series.

Two steps, both can be stopped and resumed:

  markets   every settled market of the series, from the live list and the archive, newest first
            -> ``data/kalshi/windows/<SERIES>_markets.parquet`` (the columns of ``kalshi_15m.py``)
  quotes    one-minute bid and ask candles of every market in the list, newest day first, all series side by side
            -> ``data/kalshi/windows/<SERIES>/YYYY-MM-DD.parquet`` (the candle columns of ``kalshi_15m.py``),
            one file a day of close times (UTC), written only when the whole day is there

Markets that are still in the live tier (the last six weeks or so) come 100 to a request of 50 tokens.  Older ones cost
50 tokens each.
``--have`` names parquet files with the same candle columns: their markets are not asked for again, and their candles go
into the day files.
``<SERIES>/ledger.jsonl`` has one line a day: markets, markets with candles, candles.

Usage: uv run --with httpx --with pandas --with pyarrow python research/fetch/window_quotes.py markets --series KXDOGE15M KXBNB15M
       ... window_quotes.py quotes --series KXDOGE15M KXBNB15M --from 2026-03-01
"""

from __future__ import annotations

import argparse
import json
import threading
import time
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pandas as pd

from kalshi_15m import CANDLE_COLUMNS, MARKET_FIELDS, atomic_write_parquet, build_markets_frame, candle_row, rows_to_frame, whole_lines
from kalshi_api import Kalshi

ROOT = Path(__file__).resolve().parents[2]
PERIODS = 10_000  # documented cap of GET /markets/candlesticks: markets x minutes


class Rows:
    """What ``build_markets_frame`` reads: the raw markets by ticker."""

    def __init__(self) -> None:
        self.rows: dict[str, dict] = {}

    def add(self, markets: list[dict], source: str) -> int:
        new = 0
        for m in markets:
            if m["ticker"] not in self.rows and m.get("result") in ("yes", "no"):
                self.rows[m["ticker"]] = {k: m.get(k) for k in MARKET_FIELDS} | {"source": source}
                new += 1
        return new


def list_markets(api: Kalshi, series: str, out: Path) -> None:
    """The whole list on the first run.  Later runs read each list down to what is known.

    A later run stores its pages only when it got that far.  Stored one by one, a run that is broken off would leave
    a known page on top of unread ones, and the next run would stop there.
    """
    file, state = out / f"{series}_markets.parquet", out / f"_{series}_list.json"
    raw = out / f"_{series}_raw.jsonl"
    store = Rows()
    for line in whole_lines(raw):
        m = json.loads(line)
        store.rows[m["ticker"]] = m
    done = json.loads(state.read_text()) if state.exists() else {}
    for tier, path, extra in (("live", "/markets", {"status": "settled"}), ("historical", "/historical/markets", {})):
        complete = done.get(tier) == "complete"
        cursor = None if complete else done.get(tier)
        before = set(store.rows)

        def keep() -> None:
            with raw.open("a") as handle:
                # The oldest first: a kill in between then leaves out the newest alone, and the next run reads down to what is known.
                handle.writelines(json.dumps(store.rows[t]) + "\n" for t in reversed(store.rows) if t not in before)
            before.update(store.rows)

        for markets, cursor in api.pages(path, "markets", cursor=cursor, series_ticker=series, limit=1000, **extra):
            wrong = {m["ticker"].split("-")[0] for m in markets} - {series}
            if wrong:
                raise RuntimeError(f"{series}: the list also holds {sorted(wrong)[:5]}")
            new = store.add(markets, tier)
            if not complete:
                keep()
                done[tier] = cursor or "complete"
                state.write_text(json.dumps(done))
            last = markets[-1]["close_time"] if markets else "end"
            print(f"{series} {tier}: {len(store.rows):,} markets, {new} new, back to {last}, {api.told()}", flush=True)
            if complete and not new:
                break
        keep()
        done[tier] = "complete"
        state.write_text(json.dumps(done))
    if store.rows:
        atomic_write_parquet(build_markets_frame(store, series), file)


def batch(api: Kalshi, markets: pd.DataFrame) -> list[tuple]:
    """Candles of live-tier markets, as many to a request as the cap allows."""
    rows: list[tuple] = []
    todo = deque([markets])
    while todo:
        part = todo.popleft()
        opens, closes = part["open_time"].min(), part["close_time"].max()
        minutes = (closes - opens).total_seconds() / 60 + 2
        if len(part) > 1 and (len(part) > 100 or minutes * len(part) > PERIODS):
            todo.extendleft([part.iloc[len(part) // 2 :], part.iloc[: len(part) // 2]])
            continue
        answer = api.get(
            "/markets/candlesticks", market_tickers=",".join(part["ticker"]), start_ts=int(opens.timestamp()),
            end_ts=int(closes.timestamp()) + 60, period_interval=1,
        )
        life = {t: (a.timestamp(), b.timestamp() + 60) for t, a, b in zip(part["ticker"], part["open_time"], part["close_time"])}
        for entry in (answer or {}).get("markets") or []:
            a, b = life[entry["market_ticker"]]
            rows += [candle_row(entry["market_ticker"], c) for c in entry.get("candlesticks") or [] if a <= c["end_period_ts"] <= b]
    return rows


def archived(api: Kalshi, market: object) -> list[tuple]:
    a, b = int(market.open_time.timestamp()), int(market.close_time.timestamp()) + 60
    answer = api.get(f"/historical/markets/{market.ticker}/candlesticks", start_ts=a, end_ts=b, period_interval=1)
    return [candle_row(market.ticker, c) for c in (answer or {}).get("candlesticks") or [] if a <= c["end_period_ts"] <= b]


def quotes(api: Kalshi, o: argparse.Namespace) -> None:
    cutoff = pd.Timestamp(api.get("/historical/cutoff")["market_settled_ts"])
    held = pd.concat([pd.read_parquet(f, columns=list(CANDLE_COLUMNS)) for f in o.have]) if o.have else rows_to_frame([])
    held["end_period_ts"] = held["end_period_ts"].dt.as_unit("ns")
    held = dict(list(held.groupby(held["ticker"].astype("string"))))
    days: list[tuple[str, str, pd.DataFrame]] = []
    for series in o.series:
        m = pd.read_parquet(o.out_dir / f"{series}_markets.parquet", columns=["ticker", "open_time", "close_time", "settlement_ts", "source"])
        m = m[(m["close_time"] > pd.Timestamp(o.start, tz="UTC"))]
        if o.end:
            m = m[m["close_time"] <= pd.Timestamp(o.end, tz="UTC")]
        ledger = o.out_dir / series / "ledger.jsonl"
        ledger.parent.mkdir(parents=True, exist_ok=True)
        done = {x["day"]: x["markets"] for x in map(json.loads, ledger.read_text().splitlines())} if ledger.exists() else {}
        for day, part in m.groupby((m["close_time"] - pd.Timedelta(seconds=1)).dt.strftime("%Y-%m-%d")):
            if done.get(day, 0) < len(part):
                days.append((day, series, part.sort_values("close_time")))
    days.sort(key=lambda x: (x[0], x[1]), reverse=True)
    print(f"{len(days):,} days, {sum(len(p) for _, _, p in days):,} markets to ask for", flush=True)
    began, asked, lock = time.monotonic(), 0, threading.Lock()

    def one(job: tuple[str, str, pd.DataFrame]) -> None:
        nonlocal asked
        day, series, part = job
        mine = [held[t] for t in part["ticker"] if t in held]
        part, every = part[~part["ticker"].isin(held.keys())], len(part)
        live = part[part["source"] == "live"]
        rows = batch(api, live) if len(live) else []
        # The live tier forgets a market some time after the cutoff has passed it.  Then the archive has it.
        moved = part["settlement_ts"].fillna(part["close_time"]) < cutoff
        for got in markets.map(lambda market: archived(api, market), part[moved & ~part["ticker"].isin({r[0] for r in rows})].itertuples(index=False)):
            rows += got
        frame = pd.concat([*mine, rows_to_frame(rows)[list(CANDLE_COLUMNS)]], ignore_index=True).drop_duplicates(["ticker", "end_period_ts"])
        if len(frame):
            atomic_write_parquet(frame.sort_values(["end_period_ts", "ticker"]), o.out_dir / series / f"{day}.parquet")
        line = {"day": day, "markets": every, "with_candles": int(frame["ticker"].nunique()), "candles": len(frame)}
        with lock:
            asked += every
            with (o.out_dir / series / "ledger.jsonl").open("a") as handle:
                handle.write(json.dumps(line) + "\n")
            print(series, json.dumps(line), f"{asked:,} markets in {(time.monotonic() - began) / 60:.0f} min, {api.told()}", flush=True)

    # One day after the other, so a stop loses no more than a day.  The client lets one request through at a time.
    with ThreadPoolExecutor(1) as pool, ThreadPoolExecutor(o.workers) as markets:
        for _ in pool.map(one, days):
            pass


def main() -> None:
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("step", choices=("markets", "quotes"))
    a.add_argument("--series", nargs="+", required=True)
    a.add_argument("--from", dest="start", default="2025-01-01", help="first close, UTC")
    a.add_argument("--to", dest="end", default=None, help="last close, UTC")
    a.add_argument("--have", nargs="*", type=Path, default=[])
    a.add_argument("--out-dir", type=Path, default=ROOT / "data/kalshi/windows")
    a.add_argument("--workers", type=int, default=6)
    o = a.parse_args()
    o.out_dir.mkdir(parents=True, exist_ok=True)
    api = Kalshi(connections=o.workers)
    if o.step == "markets":
        with ThreadPoolExecutor(min(o.workers, 3)) as pool:
            for _ in pool.map(lambda s: list_markets(api, s, o.out_dir), o.series):
                pass
    else:
        quotes(api, o)


if __name__ == "__main__":
    main()
