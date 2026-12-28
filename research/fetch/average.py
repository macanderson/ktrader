"""Download the settlement average of Kalshi's Bitcoin contracts, one value a second.

``GET /live_data/events/{event_ticker}`` is documented and needs no key.  For an hourly Bitcoin
event it returns the three hours up to the close: the trailing 60-second average of the index
the contracts settle on, exactly as the chart on the event's page draws it.

What the numbers are (checked on settled events)
  * Every value times 6,000 is a whole number: the mean of 60 readings in whole cents.  They are
    stored as that whole number.
  * The value labelled one second before a close, rounded to cents, is the official result.  A
    label therefore names the start of the second whose reading it includes, and ``ts`` below is
    label + 1: the first moment at which the value can be known.
  * In a finished event Kalshi overwrites the last point with the official result, so that point
    is dropped.
  * After an interruption the first minute averages fewer than 60 readings.  It is dropped too.

Events are taken newest first, one every three hours.  Studies read the data through ``load``,
which needs to be told where to stop.

Output (git-ignored): ``data/kalshi/average/part-*.parquet`` with ``ts`` (seconds) and ``v6000``,
and ``ledger.jsonl``.  A run can be stopped and resumed at any time.

Usage: uv run --with httpx --with pandas --with pyarrow --with scipy python research/fetch/average.py --from 2026-09-01
"""

from __future__ import annotations

import argparse
import json
import threading
from concurrent.futures import ThreadPoolExecutor

import httpx
import numpy as np
import pandas as pd

import tapes

OUT = tapes.ROOT / "data/kalshi/average"
SPAN = pd.Timedelta(hours=3)
BATCH = 24


def events(start: pd.Timestamp) -> list[str]:
    """The fewest hourly events whose charts join up without a hole, newest first."""
    e = pd.read_parquet(tapes.ROOT / "data/kalshi/kxbtcd_events.parquet", columns=["event_ticker", "close_time"])
    e = e.sort_values("close_time").drop_duplicates("close_time").reset_index(drop=True)
    closes = e["close_time"]
    chosen, i = [], len(e) - 1
    while i >= 0 and closes[i] > start:
        chosen.append(e["event_ticker"][i])
        # The earliest close that still touches this chart; after a break in trading, the one before the break.
        i = min(int(closes.searchsorted(closes[i] - SPAN)), i - 1)
    return chosen


def series(details: dict) -> pd.DataFrame:
    points = [p for p in details.get("timeseries") or [] if p["t"] < details["maturity_ts_ms"]]
    label = np.array([p["t"] for p in points], np.int64)
    value = np.array([p["v"] for p in points], float) * 6000
    odd = np.abs(value - value.round()) > 1e-3
    keep = np.ones(len(label), bool)
    for stretch in np.split(np.arange(len(label)), np.flatnonzero(np.diff(label) != 1000) + 1):
        if odd[stretch[:60]].any():
            keep[stretch[:60]] = False
    if odd[keep].any():
        raise ValueError(f"{details['event_ticker']}: not a 60-second mean of whole cents")
    return pd.DataFrame({"ts": label[keep] // 1000 + 1, "v6000": value[keep].round().astype(np.int64)})


def readings(v6000: np.ndarray) -> np.ndarray:
    """The index readings, in dollars, behind a gapless stretch of trailing averages (at least an hour).

    A step of the running sum is the newest reading minus the one a minute earlier.  That leaves 60
    unknown starting values, chosen so that the price moves as little as possible from one second to
    the next.  ``packages/core/src/readings.ts`` does the same for the app.
    """
    n = len(v6000)
    step = np.diff(v6000, prepend=v6000[0]).astype(float)
    step[:60] = 0
    moved = np.zeros(-(-n // 60) * 60)
    moved[:n] = step
    moved = moved.reshape(-1, 60).cumsum(axis=0).ravel()[:n]
    jumps = np.diff(moved)
    typical = np.array([np.median(jumps[(phase - 1) % 60 :: 60]) for phase in range(60)])
    start = -np.cumsum(np.r_[0, typical[1:] - typical.mean()])
    start += (v6000[59] - start.sum()) / 60
    return (moved + start[np.arange(n) % 60]) / 100


def load(until: pd.Timestamp) -> tuple[int, np.ndarray, np.ndarray]:
    """First second, then the index and its 60-second average for every second up to ``until``; NaN where unknown."""
    end = int(until.timestamp())
    d = pd.concat([pd.read_parquet(p, filters=[("ts", "<=", end)]) for p in OUT.glob("part-*.parquet")])
    d = d.drop_duplicates("ts").sort_values("ts")
    ts, v = d["ts"].to_numpy(), d["v6000"].to_numpy()
    now = np.full(end - ts[0] + 1, np.nan)
    average = now.copy()
    average[ts - ts[0]] = v / 6000
    # One chart at a time: small faults in the source would otherwise pile up over days.
    chart = np.flatnonzero(np.r_[True, (np.diff((ts - 1) // 10_800) != 0) | (np.diff(ts) != 1), True])
    for a, b in zip(chart[:-1], chart[1:]):
        if b - a >= 3600:
            now[ts[a:b] - ts[0]] = readings(v[a:b])
    return int(ts[0]), now, average


def main() -> None:
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("--from", dest="start", default="2026-09-01")
    a.add_argument("--tokens", type=float, default=30, help="rate-limit tokens a second (a chart costs 10)")
    o = a.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    ledger = OUT / "ledger.jsonl"
    done = {json.loads(x)["event"] for x in ledger.read_text().splitlines()} if ledger.exists() else set()
    todo = [e for e in events(pd.Timestamp(o.start, tz="UTC")) if e not in done]
    budget, stop = tapes.Budget(o.tokens), threading.Event()
    headers = {"User-Agent": tapes.USER_AGENT, "Accept": "application/json"}
    with httpx.Client(timeout=60, headers=headers) as client, ThreadPoolExecutor(3) as pool:
        for i in range(0, len(todo), BATCH):
            batch = todo[i : i + BATCH]
            answers = pool.map(lambda e: tapes.get(client, budget, stop, f"/live_data/events/{e}", {}, 10), batch)
            # A 404 answers {}: the event has no chart, which is recorded so that it is not asked for again.
            frames = [series(r["live_data"]["details"]) if r else pd.DataFrame({"ts": [], "v6000": []}, dtype=np.int64) for r in answers]
            pd.concat(frames, ignore_index=True).to_parquet(OUT / f"part-{batch[0]}.parquet", compression="zstd")
            with ledger.open("a") as h:
                h.write("".join(json.dumps({"event": e, "points": len(f)}) + "\n" for e, f in zip(batch, frames)))
            print(f"{i + len(batch)} of {len(todo)} charts, {sum(map(len, frames)):,} points, last {batch[-1]}, told to wait {budget.limited}", flush=True)


if __name__ == "__main__":
    main()
