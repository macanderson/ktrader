"""Coinbase BTC-USD trades for the same random KXBTC15M windows that ``tapes.py --plan full`` draws.

With both tapes on one clock the study can ask how quickly Kalshi's prices follow spot, and
what a trader reacting after 0.2, 1, 5 or 15 seconds would have earned.

Coinbase's public trades endpoint pages backwards by trade id, not by time.  A grid of
(id, time) anchors turns a window's end time into a close first guess; a few probes refine it.

Output (git-ignored): ``data/spot/coinbase_windows/part-*.parquet`` (ticker, time, price, size,
taker_buy) and ``ledger.jsonl``.  Each window covers two minutes before the open to the close.

Usage: uv run --with httpx --with pandas --with pyarrow --with scipy \
         python research/fetch/spot_windows.py --max-minutes 60
"""

from __future__ import annotations

import argparse
import bisect
import json
import os
import queue
import signal
import threading
import time

import httpx
import numpy as np
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq

import tapes

URL = "https://api.exchange.coinbase.com/products/BTC-USD/trades"
OUT = tapes.ROOT / "data/spot/coinbase_windows"
ANCHORS = OUT / "anchors.json"
FIRST = pd.Timestamp("2026-03-31T12:00:00Z")
LAST = pd.Timestamp("2026-12-06T12:00:00Z")
LEAD = pd.Timedelta(seconds=120)
SCHEMA = pa.schema(
    [
        ("ticker", pa.dictionary(pa.int32(), pa.string())),
        ("time", pa.timestamp("us", tz="UTC")),
        ("price", pa.float64()),
        ("size", pa.float64()),
        ("taker_buy", pa.bool_()),
    ]
)


class Coinbase:
    def __init__(self, rps: float, stop: threading.Event) -> None:
        self.client = httpx.Client(timeout=30, headers={"User-Agent": tapes.USER_AGENT, "Accept": "application/json"})
        self.budget, self.stop = tapes.Budget(rps), stop

    def page(self, after: int | None, limit: int = 1000) -> list[dict]:
        params = {"limit": limit, **({"after": after} if after else {})}
        for attempt in range(40):
            if self.stop.is_set():
                raise InterruptedError
            self.budget.take(1)
            try:
                r = self.client.get(URL, params=params)
            except httpx.HTTPError:
                self.budget.errors += 1
                time.sleep(min(8.0, 0.5 * 2 ** min(attempt, 4)))
                continue
            if r.status_code == 200:
                return r.json()
            if r.status_code in (401, 403, 451):
                raise tapes.Refused(str(r.status_code))
            self.budget.pause(1.0)
            time.sleep(min(10.0, 1.0 * 1.5 ** min(attempt, 6)))
        raise TimeoutError("coinbase")

    def at(self, trade_id: int) -> float:
        """Epoch seconds of the newest trade before ``trade_id``."""
        return pd.Timestamp(self.page(trade_id, 1)[0]["time"]).timestamp()


class Anchors:
    """Sorted (time, id) pairs with linear interpolation; learns from every probe."""

    def __init__(self, pairs: list[tuple[float, int]]) -> None:
        self.pairs = sorted(pairs)
        self.lock = threading.Lock()

    def add(self, when: float, trade_id: int) -> None:
        with self.lock:
            bisect.insort(self.pairs, (when, trade_id))

    def guess(self, when: float) -> int:
        with self.lock:
            i = min(max(bisect.bisect(self.pairs, (when, 0)), 1), len(self.pairs) - 1)
            (t0, a), (t1, b) = self.pairs[i - 1], self.pairs[i]
        return int(a + (b - a) * (when - t0) / max(t1 - t0, 1e-6))


def build_anchors(cb: Coinbase) -> Anchors:
    if ANCHORS.exists():
        return Anchors([tuple(x) for x in json.loads(ANCHORS.read_text())])
    newest = cb.page(None, 1)[0]
    pairs = [(pd.Timestamp(newest["time"]).timestamp(), int(newest["trade_id"]))]
    step = 200_000_000
    while pairs[0][0] > FIRST.timestamp():  # walk back until the start is bracketed
        i = pairs[0][1] - step
        pairs.insert(0, (cb.at(i), i))
    a = Anchors(pairs)
    lo, hi = a.guess(FIRST.timestamp()), a.guess(LAST.timestamp())
    for i in np.linspace(lo, hi, 320).astype(int):
        a.add(cb.at(int(i)), int(i))
    ANCHORS.write_text(json.dumps(a.pairs))
    return a


def fetch(cb: Coinbase, anchors: Anchors, start: float, end: float) -> list[dict]:
    """All trades in [start, end].  First land just past ``end``, then page backwards."""
    cursor = anchors.guess(end + 1)
    for _ in range(12):
        when = cb.at(cursor)
        anchors.add(when, cursor)
        if end < when <= end + 90:
            break
        cursor = anchors.guess(end + 20) + (400 if when <= end else 0)
    else:
        raise LookupError("could not bracket the window")
    out: list[dict] = []
    while True:
        batch = cb.page(cursor)
        out += batch
        if not batch or pd.Timestamp(batch[-1]["time"]).timestamp() < start:
            return out
        cursor = int(batch[-1]["trade_id"])


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--max-minutes", type=float, default=30)
    ap.add_argument("--max-jobs", type=int, default=None)
    ap.add_argument("--rps", type=float, default=4.0)
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--flush", type=int, default=20)
    args = ap.parse_args()
    if args.rps > 5:
        ap.error("Coinbase allows 10 public requests a second per address; stay at 5 or below")

    OUT.mkdir(parents=True, exist_ok=True)
    ledger = OUT / "ledger.jsonl"
    done = {json.loads(x)["ticker"] for x in ledger.read_text().splitlines()} if ledger.exists() else set()
    jobs = tapes.plan_full(np.random.default_rng(tapes.SEED))
    jobs = jobs[~jobs["ticker"].isin(done)]
    jobs = jobs.head(args.max_jobs) if args.max_jobs else jobs
    stop = threading.Event()
    for s in (signal.SIGINT, signal.SIGTERM):
        signal.signal(s, lambda *_: stop.set())
    cb = Coinbase(args.rps, stop)
    anchors = build_anchors(cb)
    print(f"done {len(done):,}, anchors {len(anchors.pairs):,}", flush=True)
    work: queue.Queue = queue.Queue()
    for job in jobs.itertuples(index=False):
        work.put(job)
    lock, frames, lines, failure = threading.Lock(), [], [], []
    counts = {"windows": 0, "trades": 0, "skipped": 0, "parts": 0}
    deadline = time.monotonic() + args.max_minutes * 60

    def flush() -> None:
        if not frames:
            return
        name = f"part-{int(time.time() * 1000)}-{counts['parts']:04d}.parquet"
        table = pd.concat(frames, ignore_index=True)
        table["ticker"] = table["ticker"].astype("category")
        pq.write_table(pa.Table.from_pandas(table, schema=SCHEMA, preserve_index=False), OUT / (name + ".tmp"), compression="zstd")
        os.replace(OUT / (name + ".tmp"), OUT / name)
        with ledger.open("a") as handle:
            handle.write("".join(json.dumps(x) + "\n" for x in lines))
        counts["parts"] += 1
        frames.clear()
        lines.clear()

    def worker() -> None:
        while not stop.is_set() and time.monotonic() < deadline:
            try:
                job = work.get_nowait()
            except queue.Empty:
                return
            start, end = (job.start - LEAD), job.end
            try:
                raw = fetch(cb, anchors, start.timestamp(), end.timestamp())
            except InterruptedError:
                return
            except LookupError:
                counts["skipped"] += 1
                continue
            except BaseException as error:  # noqa: BLE001 - reported by the main thread
                failure.append(error)
                stop.set()
                return
            f = pd.DataFrame({"time": pd.to_datetime([t["time"] for t in raw], utc=True, format="ISO8601"), "price": [float(t["price"]) for t in raw], "size": [float(t["size"]) for t in raw], "taker_buy": [t["side"] == "sell" for t in raw], "id": [t["trade_id"] for t in raw]})
            f = f.drop_duplicates("id").sort_values("id")
            f = f[(f["time"] >= start) & (f["time"] <= end)].drop(columns="id")
            f.insert(0, "ticker", job.ticker)
            with lock:
                frames.append(f)
                lines.append({"ticker": job.ticker, "trades": len(f)})
                counts["windows"] += 1
                counts["trades"] += len(f)
                if len(frames) >= args.flush:
                    flush()

    began = last = time.monotonic()
    threads = [threading.Thread(target=worker, daemon=True) for _ in range(args.workers)]
    for t in threads:
        t.start()
    while any(t.is_alive() for t in threads):
        time.sleep(0.5)
        if time.monotonic() - last > 60:
            last = time.monotonic()
            print(f"{(last - began) / 60:5.1f} min {counts} calls {cb.budget.calls:,} limited {cb.budget.limited} errors {cb.budget.errors}", flush=True)
    with lock:
        flush()
    ANCHORS.write_text(json.dumps(anchors.pairs))
    print(f"finished after {(time.monotonic() - began) / 60:.1f} min: {counts}", flush=True)
    if failure:
        print("stopped by:", repr(failure[0]), flush=True)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
