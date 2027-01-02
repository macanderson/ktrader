"""Download Kalshi trade tapes for the studies: whole windows, opening minutes and hourly strikes.

Trades of settled markets move to Kalshi's archive after a few weeks.  An archive page of
1,000 trades costs 10 rate-limit tokens against 50 on the live endpoint, so archived markets
are by far the cheapest source of order-flow history.  Every quantity the study needs can be
rebuilt from the tape: who crossed the spread, how large, and at which price each side traded.

Plans (each is a fixed, seeded queue, so stopping early always leaves a valid random sample)
  full     complete tapes of random KXBTC15M windows, April 2026 to 5 December 2026
  opens    the first 120 seconds of KXBTC15M windows: every window that follows a large move
           plus a random set of the others
  hourly   the last 60 minutes of KXBTCD strikes near the money, random hourly events

Nothing on or after the study's holdout dates is ever queued (see ``research/study/common.py``).

Politeness: requests share one token budget (``--tokens`` per second, default 90 of the 200
the public limit refills per IP address).  A 429 pauses every worker until the bucket has had
time to refill.  401, 403 and 451 stop the run.

Output (git-ignored): ``data/kalshi/tapes/<plan>/part-*.parquet`` and ``ledger.jsonl``.  Jobs
are recorded in the ledger only after their part is safely on disk, and a part that a kill left
without its lines gets them from the next run, so a run can be killed and resumed at any time.

Usage: uv run --with httpx --with pandas --with pyarrow --with scipy \
         python research/fetch/tapes.py --plan full --max-minutes 60
"""

from __future__ import annotations

import argparse
import json
import os
import queue
import random
import signal
import sys
import threading
import time
from collections.abc import Callable
from pathlib import Path

import httpx
import numpy as np
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "research/study"))
import common as c  # noqa: E402

sys.path.insert(0, str(Path(__file__).parent))
from kalshi_15m import whole_lines  # noqa: E402

BASE = "https://api.elections.kalshi.com/trade-api/v2"
USER_AGENT = "research-fetch/1.0 (python-httpx)"
OUT = ROOT / "data/kalshi/tapes"
SEED = 20261228
SCHEMA = pa.schema(
    [
        ("ticker", pa.dictionary(pa.int32(), pa.string())),
        ("time", pa.timestamp("us", tz="UTC")),
        ("yes_mills", pa.int16()),  # YES price in tenths of a cent
        ("count", pa.float64()),
        ("taker_yes", pa.bool_()),
        ("block", pa.bool_()),
    ]
)


class Budget:
    """Token bucket shared by all workers, with a common pause after a 429."""

    def __init__(self, tokens_per_second: float) -> None:
        self.rate = tokens_per_second
        self.lock = threading.Lock()
        self.next_at = time.monotonic()
        self.calls = self.limited = self.errors = 0

    def take(self, cost: float) -> None:
        with self.lock:
            now = time.monotonic()
            self.next_at = max(self.next_at, now - 0.5)
            wait = self.next_at - now
            self.next_at += cost / self.rate
            self.calls += 1
        if wait > 0:
            time.sleep(wait)

    def pause(self, seconds: float) -> None:
        with self.lock:
            self.limited += 1
            self.next_at = max(self.next_at, time.monotonic() + seconds)


class Refused(RuntimeError):
    pass


def get(client: httpx.Client, budget: Budget, stop: threading.Event, path: str, params: dict, cost: float) -> dict:
    refusals = 0
    for attempt in range(60):
        if stop.is_set():
            raise InterruptedError
        budget.take(cost)
        try:
            r = client.get(BASE + path, params=params)
        except httpx.HTTPError:
            budget.errors += 1
            time.sleep(min(8.0, 0.5 * 2 ** min(attempt, 4)) * random.uniform(0.7, 1.3))
            continue
        if r.status_code == 200:
            return r.json()
        if r.status_code in (401, 403, 451):
            raise Refused(f"{r.status_code} on {path}")
        if r.status_code == 404:
            return {}
        if r.status_code == 429:
            retry = r.headers.get("retry-after")
            refusals += 1
            budget.pause((float(retry) if retry else min(64, 2 ** (refusals - 1))) * random.uniform(1, 1.5))
            continue
        else:
            budget.errors += 1
        time.sleep(min(4.0, 0.2 * 1.5 ** min(attempt, 7)) * random.uniform(0.6, 1.4))
    raise TimeoutError(path)


# --------------------------------------------------------------------------- #
# Queues
# --------------------------------------------------------------------------- #


def windows() -> pd.DataFrame:
    m = pd.read_parquet(ROOT / "data/kalshi/kxbtc15m_markets.parquet")
    m = m[m["result"].isin(["yes", "no"]) & (m["volume"] > 0)]
    m = m[(m["close_time"] > pd.Timestamp("2026-04-01T00:00:00Z")) & (m["close_time"] <= c.HOLDOUT_15M)]
    m = m[(m["close_time"] - m["open_time"]) == pd.Timedelta(minutes=15)]
    return m.sort_values("close_time").reset_index(drop=True)


def plan_full(rng: np.random.Generator) -> pd.DataFrame:
    m = windows()
    m = m.iloc[rng.permutation(len(m))]
    return pd.DataFrame(
        {"ticker": m["ticker"], "start": m["open_time"], "end": m["close_time"], "close": m["close_time"], "volume": m["volume"], "group": "random"}
    )


def plan_opens(rng: np.random.Generator) -> pd.DataFrame:
    m = windows()
    prev_strike = m["strike"].shift(1)
    contiguous = m["open_time"].diff() == pd.Timedelta(minutes=15)
    move = np.log(m["strike"] / prev_strike).where(contiguous)  # last window's official move, known at the open
    scale = move.abs().rolling(96, min_periods=48).median().shift(1) * 1.4826
    big = (move.abs() / scale) >= 1.0
    m["group"] = np.where(big, "after_large_move", "other")
    large, other = m[big], m[~big & move.notna()]
    other = other.iloc[rng.permutation(len(other))[: len(large) // 2]]
    q = pd.concat([large, other])
    q = q.iloc[rng.permutation(len(q))]
    return pd.DataFrame(
        {"ticker": q["ticker"], "start": q["open_time"], "end": q["open_time"] + pd.Timedelta(seconds=120), "close": q["close_time"], "volume": np.nan, "group": q["group"]}
    )


def plan_hourly(rng: np.random.Generator) -> pd.DataFrame:
    """Strikes within about three standard deviations of spot one hour before the close."""
    e = pd.read_parquet(ROOT / "data/kalshi/kxbtcd_events.parquet")
    e = e[(e["open_lead_minutes"] == 60) & e["expiration_value"].notna() & (e["strike_spacing"] == 100)]
    e = e[(e["close_time"] > pd.Timestamp("2026-06-01T00:00:00Z")) & (e["close_time"] <= c.HOLDOUT_HOURLY)]
    e = e.iloc[rng.permutation(len(e))]
    spot = c.load_spot()
    at = c.minute_index(e["close_time"]) - 60
    rows = []
    for ev, i in zip(e.itertuples(index=False), at, strict=True):
        s0 = float(spot.close[i])
        prefix = ev.sample_ticker.rsplit("-T", 1)[0]
        offset = float(ev.sample_ticker.rsplit("-T", 1)[1]) % 100
        base = np.floor((s0 - offset) / 100) * 100 + offset
        for k in range(-6, 8):
            rows.append((f"{prefix}-T{base + 100 * k:.2f}", ev.close_time - pd.Timedelta(minutes=60), ev.close_time, ev.close_time, np.nan, ev.event_ticker))
    return pd.DataFrame(rows, columns=["ticker", "start", "end", "close", "volume", "group"])


PLANS = {"full": plan_full, "opens": plan_opens, "hourly": plan_hourly}


# --------------------------------------------------------------------------- #
# Download
# --------------------------------------------------------------------------- #


def fetch(client: httpx.Client, budget: Budget, stop: threading.Event, job: object, cutoff: pd.Timestamp) -> tuple[list, int]:
    archived = job.close < cutoff
    path, cost = ("/historical/trades", 10) if archived else ("/markets/trades", 50)
    params = {"ticker": job.ticker, "limit": 1000, "min_ts": int(job.start.timestamp()), "max_ts": int(job.end.timestamp())}
    trades, pages, cursor = [], 0, None
    while True:
        body = get(client, budget, stop, path, {**params, **({"cursor": cursor} if cursor else {})}, cost)
        batch = body.get("trades") or []
        trades += batch
        pages += 1
        cursor = body.get("cursor")
        if not cursor or len(batch) < 1000:
            return trades, pages


def to_table(chunks: list[tuple[str, list]]) -> pa.Table:
    tick, when, price, count, yes, block = [], [], [], [], [], []
    for ticker, trades in chunks:
        for t in reversed(trades):
            tick.append(ticker)
            when.append(t["created_time"])
            price.append(round(float(t["yes_price_dollars"]) * 1000))
            count.append(float(t["count_fp"]))
            yes.append((t.get("taker_outcome_side") or t.get("taker_side")) == "yes")
            block.append(bool(t.get("is_block_trade")))
    frame = pd.DataFrame({"ticker": pd.Categorical(tick), "time": pd.to_datetime(when, utc=True, format="ISO8601"), "yes_mills": np.asarray(price, dtype=np.int16), "count": count, "taker_yes": yes, "block": block})
    return pa.Table.from_pandas(frame, schema=SCHEMA, preserve_index=False)


def entry_of(job: object, trades: int, contracts: float, **more: object) -> dict:
    """The line of a job in the ledger."""
    entry = {"ticker": job.ticker, "group": job.group, "close": job.close.isoformat(), "trades": trades, **more, "contracts": round(contracts, 2)}
    if np.isfinite(job.volume):
        entry["complete"] = bool(abs(contracts - job.volume) < 0.01)
    return entry


def listed(ledger: Path, key: str) -> set:
    """What a ledger names.  A last line that a kill cut off is taken out of it."""
    return {json.loads(x)[key] for x in whole_lines(ledger)}


def unlisted(folder: Path, key: str, done: set) -> pd.DataFrame:
    """The rows of the parts on disk that the ledger does not name.

    A part is written before its lines in the ledger.  A kill between the two leaves rows without a line.  They have to
    get one before anything is fetched, or the same trades would be fetched again into a second part and count twice.
    """
    found = []
    for path in sorted(folder.glob("part-*.parquet")):
        keys = pd.read_parquet(path, columns=[key])[key]
        if not keys.isin(done).all():
            part = pd.read_parquet(path)
            if isinstance(keys.dtype, pd.CategoricalDtype):  # it would count the tickers of other parts as empty ones
                part[key] = part[key].astype(str)
            found.append(part[~part[key].isin(done)])
    return pd.concat(found, ignore_index=True) if found else pd.DataFrame()


def fetched(folder: Path, jobs: pd.DataFrame, entry_of: Callable[..., dict]) -> set[str]:
    """The windows that are on disk, after those that only a part names have got their line in the ledger."""
    ledger = folder / "ledger.jsonl"
    done = listed(ledger, "ticker")
    rows = unlisted(folder, "ticker", done)
    if len(rows):
        sums = rows.groupby("ticker")["count"].agg(["size", "sum"])
        known = jobs[jobs["ticker"].isin(sums.index)]
        with ledger.open("a") as handle:
            for job in known.itertuples(index=False):
                trades, contracts = sums.loc[job.ticker]
                handle.write(json.dumps(entry_of(job, int(trades), float(contracts))) + "\n")
        done |= set(known["ticker"])
    return done


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--plan", choices=PLANS, required=True)
    ap.add_argument("--max-minutes", type=float, default=30)
    ap.add_argument("--max-jobs", type=int, default=None)
    ap.add_argument("--tokens", type=float, default=90, help="rate-limit tokens per second to use (public limit: 200)")
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--flush", type=int, default=100, help="jobs per output part")
    ap.add_argument("--archived", action="store_true", help="only windows already in the archive, which cost a fifth as much per page")
    args = ap.parse_args()
    if args.tokens > 150:
        ap.error("--tokens above 150 would crowd out other users of the public API")

    out = OUT / args.plan
    out.mkdir(parents=True, exist_ok=True)
    ledger = out / "ledger.jsonl"
    jobs = PLANS[args.plan](np.random.default_rng(SEED))
    done = fetched(out, jobs, entry_of)
    total = len(jobs)
    jobs = jobs[~jobs["ticker"].isin(done)]

    stop, budget = threading.Event(), Budget(args.tokens)
    for s in (signal.SIGINT, signal.SIGTERM):
        signal.signal(s, lambda *_: stop.set())
    limits = httpx.Limits(max_connections=args.workers, max_keepalive_connections=args.workers)
    client = httpx.Client(timeout=30, limits=limits, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    cutoff = pd.Timestamp(get(client, budget, stop, "/historical/cutoff", {}, 10)["trades_created_ts"])
    if args.archived:
        jobs = jobs[jobs["close"] < cutoff]
    if args.max_jobs:
        jobs = jobs.head(args.max_jobs)
    print(f"{args.plan}: queue {total:,}, done {len(done):,}, this run up to {len(jobs):,}", flush=True)
    work: queue.Queue = queue.Queue()
    for job in jobs.itertuples(index=False):
        work.put(job)
    lock, chunks, lines = threading.Lock(), [], []
    deadline = time.monotonic() + args.max_minutes * 60
    counts = {"jobs": 0, "trades": 0, "parts": 0, "gave up": 0}
    failure: list[BaseException] = []

    def flush() -> None:
        if not chunks:
            return
        name = f"part-{int(time.time() * 1000)}-{counts['parts']:04d}.parquet"
        table, text = to_table(chunks), "".join(json.dumps(x) + "\n" for x in lines)
        pq.write_table(table, out / (name + ".tmp"), compression="zstd")
        os.replace(out / (name + ".tmp"), out / name)
        with ledger.open("a") as handle:
            handle.write(text)
        counts["parts"] += 1
        chunks.clear()
        lines.clear()

    def worker() -> None:
        while not stop.is_set() and time.monotonic() < deadline:
            try:
                job = work.get_nowait()
            except queue.Empty:
                return
            try:
                trades, pages = fetch(client, budget, stop, job, cutoff)
            except InterruptedError:
                return
            except TimeoutError:  # the shared limit never let it through; a later run picks it up again
                with lock:
                    counts["gave up"] += 1
                continue
            except BaseException as error:  # noqa: BLE001 - reported by the main thread
                failure.append(error)
                stop.set()
                return
            size = sum(float(t["count_fp"]) for t in trades)
            entry = entry_of(job, len(trades), size, pages=pages)
            with lock:
                chunks.append((job.ticker, trades))
                lines.append(entry)
                counts["jobs"] += 1
                counts["trades"] += len(trades)
                if len(lines) >= args.flush:
                    flush()

    started = time.monotonic()
    threads = [threading.Thread(target=worker, daemon=True) for _ in range(args.workers)]
    for t in threads:
        t.start()
    last = started
    while any(t.is_alive() for t in threads):
        time.sleep(0.5)
        if time.monotonic() - last > 60:
            last = time.monotonic()
            took = last - started
            print(f"{took / 60:5.1f} min  jobs {counts['jobs']:,}  trades {counts['trades']:,}  calls {budget.calls:,} ({budget.calls / took:.1f}/s)  429s {budget.limited:,}  errors {budget.errors}", flush=True)
    with lock:
        flush()
    took = time.monotonic() - started
    print(f"finished after {took / 60:.1f} min: {counts} calls {budget.calls:,} ({budget.calls / took:.1f}/s) 429s {budget.limited:,} errors {budget.errors}", flush=True)
    if failure:
        print("stopped by:", repr(failure[0]), flush=True)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
