"""Kraken BTC/USD trades for every KXBTC15M window whose complete Kalshi tape is on disk.

With both tapes on one clock the study can ask how quickly Kalshi's prices follow spot, and
what a trader reacting after 0.2, 1, 5 or 15 seconds would have earned.

Why Kraken: it is one of the exchanges behind the settlement index, its feed is one the app can
use live, and its developer guide offers this history for backtesting.  Coinbase trades more, but
its market data terms do not allow building or testing trading algorithms with it, so nothing in
this project may use Coinbase prices.

Source: ``GET https://api.kraken.com/0/public/Trades?pair=XBTUSD&since=<ns>``, oldest first, up to
1000 trades a page, one request a second.

Output (git-ignored): ``data/spot/kraken_windows/part-*.parquet`` (ticker, time, price, size,
taker_buy) and ``ledger.jsonl``.  Each window covers two minutes before the open to the close.
The script follows ``data/kalshi/tapes/full/ledger.jsonl``, so it can run next to ``tapes.py``.

Usage: uv run --with httpx --with pandas --with pyarrow --with scipy \
         python research/fetch/spot_windows.py --max-minutes 60
"""

from __future__ import annotations

import argparse
import json
import os
import signal
import threading
import time

import httpx
import numpy as np
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq

import tapes

URL = "https://api.kraken.com/0/public/Trades"
TAPES = tapes.ROOT / "data/kalshi/tapes/full/ledger.jsonl"
OUT = tapes.ROOT / "data/spot/kraken_windows"
LEAD = pd.Timedelta(seconds=120)
BUSY = ("too many requests", "rate limit", "throttled", "unavailable", "busy")
SCHEMA = pa.schema(
    [
        ("ticker", pa.dictionary(pa.int32(), pa.string())),
        ("time", pa.timestamp("us", tz="UTC")),
        ("price", pa.float64()),
        ("size", pa.float64()),
        ("taker_buy", pa.bool_()),
    ]
)


class Kraken:
    def __init__(self, stop: threading.Event) -> None:
        self.client = httpx.Client(timeout=30, headers={"User-Agent": tapes.USER_AGENT, "Accept": "application/json"})
        self.stop, self.next, self.calls, self.waits = stop, 0.0, 0, 0

    def page(self, since_ns: int) -> tuple[list[list], int]:
        for attempt in range(12):
            if self.stop.wait(max(0.0, self.next - time.monotonic())):
                raise InterruptedError
            self.next = time.monotonic() + 1.05
            self.calls += 1
            try:
                r = self.client.get(URL, params={"pair": "XBTUSD", "since": str(since_ns), "count": 1000})
            except httpx.HTTPError:
                self.stop.wait(min(30.0, 2.0**attempt))
                continue
            if r.status_code in (401, 403, 451):
                raise tapes.Refused(str(r.status_code))
            payload = r.json() if r.status_code == 200 else {"error": ["busy"]}
            problem = "; ".join(payload["error"]).lower()
            if not problem:
                result = payload["result"]
                return next(v for k, v in result.items() if k != "last"), int(result["last"])
            if not any(word in problem for word in BUSY):
                raise RuntimeError(f"kraken: {problem}")
            self.waits += 1
            self.stop.wait(min(60.0, 5.0 * 1.6**attempt))
        raise TimeoutError("kraken")

    def window(self, start: pd.Timestamp, end: pd.Timestamp) -> pd.DataFrame:
        """All trades in [start, end]."""
        cursor, rows = start.value - 1, {}
        while True:
            batch, last = self.page(cursor)
            rows.update({r[6]: r for r in batch})
            if len(batch) < 1000 or last > end.value or last == cursor:
                break
            cursor = last
        f = pd.DataFrame(
            {
                "time": pd.to_datetime(np.array([r[2] for r in rows.values()], dtype="float64"), unit="s", utc=True).floor("us"),
                "price": [float(r[0]) for r in rows.values()],
                "size": [float(r[1]) for r in rows.values()],
                "taker_buy": [r[3] == "b" for r in rows.values()],  # the flag names the taker's side
                "id": list(rows),
            }
        ).sort_values("id")
        return f[(f["time"] >= start) & (f["time"] <= end)].drop(columns="id")


def tickers(path) -> list[str]:
    return [json.loads(line)["ticker"] for line in path.read_text().splitlines()] if path.exists() else []


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--max-minutes", type=float, default=30)
    ap.add_argument("--flush", type=int, default=10, help="windows per file")
    args = ap.parse_args()

    OUT.mkdir(parents=True, exist_ok=True)
    ledger = OUT / "ledger.jsonl"
    plan = tapes.plan_full(np.random.default_rng(tapes.SEED)).set_index("ticker")
    done = set(tickers(ledger))
    stop = threading.Event()
    for s in (signal.SIGINT, signal.SIGTERM):
        signal.signal(s, lambda *_: stop.set())
    kraken = Kraken(stop)
    frames: list[pd.DataFrame] = []
    lines: list[dict] = []
    parts = trades = 0

    def flush() -> None:
        nonlocal parts
        if not frames:
            return
        name = f"part-{int(time.time() * 1000)}-{parts:04d}.parquet"
        table = pd.concat(frames, ignore_index=True)
        table["ticker"] = table["ticker"].astype("category")
        pq.write_table(pa.Table.from_pandas(table, schema=SCHEMA, preserve_index=False), OUT / (name + ".tmp"), compression="zstd")
        os.replace(OUT / (name + ".tmp"), OUT / name)
        with ledger.open("a") as handle:
            handle.write("".join(json.dumps(x) + "\n" for x in lines))
        parts += 1
        frames.clear()
        lines.clear()

    began = last = time.monotonic()
    status = 0
    try:
        while not stop.is_set() and time.monotonic() - began < args.max_minutes * 60:
            todo = [t for t in tickers(TAPES) if t not in done and t in plan.index]
            if not todo:
                flush()
                stop.wait(20)
            for ticker in todo:
                if time.monotonic() - began > args.max_minutes * 60:
                    break
                job = plan.loc[ticker]
                f = kraken.window(job["start"] - LEAD, job["end"])
                f.insert(0, "ticker", ticker)
                frames.append(f)
                lines.append({"ticker": ticker, "trades": len(f)})
                done.add(ticker)
                trades += len(f)
                if len(frames) >= args.flush:
                    flush()
                if time.monotonic() - last > 60:
                    last = time.monotonic()
                    print(f"{(last - began) / 60:5.1f} min  windows {len(done):,}  trades {trades:,}  calls {kraken.calls:,}  told to wait {kraken.waits}", flush=True)
    except InterruptedError:
        pass
    except (tapes.Refused, RuntimeError, TimeoutError) as error:
        print("stopped by:", repr(error), flush=True)
        status = 1
    flush()
    print(f"finished after {(time.monotonic() - began) / 60:.1f} min: {len(done):,} windows on disk", flush=True)
    return status


if __name__ == "__main__":
    raise SystemExit(main())
