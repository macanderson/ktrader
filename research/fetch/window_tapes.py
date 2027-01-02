"""Download trade tapes of the windows of any 5-minute or 15-minute series: every trade with price, size and taker side.

Reads the list that ``window_quotes.py markets`` made.  The queue is a fixed random order of the windows, also
with ``--share 1`` (all of them), so stopping early always leaves a fair sample.  A page of 1,000 trades costs 10
tokens from the archive and 50 for a market that is still in the live tier.

Output (git-ignored): ``data/kalshi/tapes/<SERIES>/part-*.parquet`` with the columns of ``tapes.py``: ticker, time, yes_mills
(YES price in tenths of a cent), count, taker_yes, block; and ``ledger.jsonl`` with one line a window: trades, contracts, and
``complete`` when the contracts add up to the volume Kalshi states.

Usage: uv run --with httpx --with pandas --with pyarrow --with scipy python research/fetch/window_tapes.py --series KXDOGE15M \
         --from 2026-09-01 --to 2026-12-06 --share 0.05
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pandas as pd
import pyarrow.parquet as pq

from kalshi_api import Kalshi
from sealed import SEALED
from tapes import fetched, to_table

ROOT = Path(__file__).resolve().parents[2]


def draw(ticker: str) -> float:
    """A number from 0 to 1 that belongs to the window for good."""
    return int(hashlib.sha1(ticker.encode()).hexdigest()[:12], 16) / 2**48


def entry_of(job: object, trades: int, contracts: float) -> dict:
    """The line of a window in the ledger."""
    return {"ticker": job.ticker, "close": job.close_time.isoformat(), "trades": trades, "contracts": round(contracts, 2), "complete": bool(abs(contracts - job.volume) < 0.01)}


def tape(api: Kalshi, market: object, cutoff: pd.Timestamp) -> list[dict]:
    first, second = "/historical/trades", "/markets/trades"
    if market.close_time >= cutoff:
        first, second = second, first
    params = {"ticker": market.ticker, "limit": 1000}
    for path in (first, second):  # around the cutoff the other one can have it
        trades = [t for page, _ in api.pages(path, "trades", **params) for t in page]
        if trades or market.volume == 0:
            return trades
    return []


def main() -> None:
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("--series", nargs="+", required=True)
    a.add_argument("--from", dest="start", default="2025-01-01", help="first close, UTC")
    a.add_argument("--to", dest="end", default=None, help="last close, UTC")
    a.add_argument("--share", type=float, default=0.05, help="which part of the windows, 0 to 1")
    a.add_argument("--lists", type=Path, default=ROOT / "data/kalshi/windows", help="folder with <SERIES>_markets.parquet")
    a.add_argument("--out-dir", type=Path, default=ROOT / "data/kalshi/tapes")
    a.add_argument("--workers", type=int, default=6)
    a.add_argument("--flush", type=int, default=60, help="windows in a part")
    o = a.parse_args()
    api = Kalshi(connections=o.workers)
    cutoff = pd.Timestamp(api.get("/historical/cutoff")["trades_created_ts"])
    jobs = []
    for series in o.series:
        until = [("close_time", "<=", SEALED[series])] if series in SEALED else None  # a sealed window is not even loaded
        m = pd.read_parquet(o.lists / f"{series}_markets.parquet", columns=["ticker", "close_time", "volume"], filters=until)
        listing = m  # a window of an earlier run can lie outside the days of this one
        m = m[(m["close_time"] > pd.Timestamp(o.start, tz="UTC")) & (m["volume"] > 0)]
        if o.end:
            m = m[m["close_time"] <= pd.Timestamp(o.end, tz="UTC")]
        folder = o.out_dir / series
        folder.mkdir(parents=True, exist_ok=True)
        done = fetched(folder, listing, entry_of)
        m = m.assign(order=m["ticker"].map(draw), series=series)
        jobs += [x for x in m.itertuples(index=False) if x.order < o.share and x.ticker not in done]
    jobs.sort(key=lambda x: x.order)
    print(f"{len(jobs):,} windows", flush=True)
    began, trades_in_all = time.monotonic(), 0
    with ThreadPoolExecutor(o.workers) as pool:
        for i in range(0, len(jobs), o.flush):
            some = jobs[i : i + o.flush]
            got = list(pool.map(lambda j: tape(api, j, cutoff), some))
            for series in sorted({j.series for j in some}):
                mine = [(j, t) for j, t in zip(some, got) if j.series == series]
                folder = o.out_dir / series
                if any(t for _, t in mine):
                    path = folder / f"part-{hashlib.sha1(mine[0][0].ticker.encode()).hexdigest()[:12]}.parquet"
                    pq.write_table(to_table([(j.ticker, t) for j, t in mine]), path.with_suffix(".tmp"), compression="zstd")
                    os.replace(path.with_suffix(".tmp"), path)
                with (folder / "ledger.jsonl").open("a") as handle:
                    for j, t in mine:
                        handle.write(json.dumps(entry_of(j, len(t), sum(float(x["count_fp"]) for x in t))) + "\n")
            trades_in_all += sum(map(len, got))
            print(f"{i + len(some):,} of {len(jobs):,} windows, {trades_in_all:,} trades, {(time.monotonic() - began) / 60:.0f} min, {api.told()}", flush=True)


if __name__ == "__main__":
    main()
