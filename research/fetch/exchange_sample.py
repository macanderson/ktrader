"""Random sample of trades across *every* Kalshi market, for the "which market?" scan.

Kalshi's archive returns trades of all markets at once when no ticker is given: 1,000 prints
cover a few seconds of the whole exchange.  Pages taken at uniformly random instants are
therefore a random sample of the exchange's order flow, whatever was listed at the time.

Stages (each resumable, run in order)
  slices    one page at each of N random instants between START and END
  series    category and fee type of every series that shows up often enough
  results   settlement of the sampled markets: up to K randomly drawn markets per series
  legs      for sampled parlays: the last trades of every leg just before the parlay traded

Output (git-ignored): ``data/kalshi/exchange/{slices,series,results}``.

Usage: uv run --with httpx --with pandas --with pyarrow --with scipy \
         python research/fetch/exchange_sample.py --stage slices --count 1200 --max-minutes 10
"""

from __future__ import annotations

import argparse
import json
import os
import queue
import signal
import threading
import time
from pathlib import Path

import httpx
import numpy as np
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq

import tapes
from kalshi_15m import whole_lines

OUT = tapes.ROOT / "data/kalshi/exchange"
START = pd.Timestamp("2026-08-01T00:00:00Z")
END = pd.Timestamp("2026-11-16T00:00:00Z")  # everything before this is in the archive
SEED = 20261229


def series_of(ticker: pd.Series) -> pd.Series:
    """Series ticker; numbered parlay shards (KXMVE...0, ...1) are folded together."""
    s = ticker.astype(str).str.split("-", n=1).str[0]
    return s.where(~s.str.startswith("KXMVE"), "KXMVE (parlays)")


def ended_lines(path: Path) -> list[str]:
    """The lines of a file that another run may be writing right now: without the last one while it has no end, and the file stays as it is."""
    return path.read_text().split("\n")[:-1]


def slice_line(at: int, times: pd.Series) -> str:
    """The line of an instant in the ledger of the slices, from the times of its trades."""
    span = (times.max() - times.min()).total_seconds() if len(times) else 0
    return json.dumps({"at": at, "prints": len(times), "seconds": span}) + "\n"


def slices_on_disk(folder: Path) -> set[int]:
    """The instants that are on disk, after those that only a part names have got their line in the ledger."""
    ledger = folder / "ledger.jsonl"
    done = tapes.listed(ledger, "at")
    rows = tapes.unlisted(folder, "at", done)
    if len(rows):
        with ledger.open("a") as h:
            h.writelines(slice_line(int(at), times) for at, times in rows.groupby("at")["time"])
        done |= {int(at) for at in rows["at"].unique()}
    return done


def load_slices() -> pd.DataFrame:
    parts = [pd.read_parquet(p) for p in sorted((OUT / "slices").glob("part-*.parquet"))]
    f = pd.concat([p.assign(ticker=p["ticker"].astype(str)) for p in parts], ignore_index=True)
    f["series"] = series_of(f["ticker"])
    return f


def draw_by_dollars(draws: int, match: str) -> list[str]:
    """Markets of orders drawn with probability proportional to the dollars paid.

    The plain average over such a draw *is* the dollar-weighted average, without one lucky
    six-figure ticket deciding the answer.  Orders drawn more than once keep one row here; the
    analysis repeats the draw (same seed) to restore the weights.
    """
    return list(dict.fromkeys(dollar_draw(draws, match)["ticker"]))


def dollar_draw(draws: int, match: str) -> pd.DataFrame:
    f = load_slices()
    f = f[f["series"].str.contains(match, regex=True)].reset_index(drop=True)
    paid = np.where(f["taker_yes"], f["yes_mills"], 1000 - f["yes_mills"]) / 1000 * f["count"].to_numpy()
    rng = np.random.default_rng(SEED + 2)
    return f.iloc[rng.choice(len(f), size=draws, p=paid / paid.sum())]


def draw_results(per_series: int, match: str) -> list[str]:
    """Up to ``per_series`` distinct markets per matching series, in one shuffled queue.

    Drawing *prints* at random and keeping their markets weights each market by how much it
    trades, which is what matters to somebody who trades there.
    """
    f = load_slices()
    f = f[f["series"].str.contains(match, regex=True)]
    rng = np.random.default_rng(SEED + 1)
    f = f.iloc[rng.permutation(len(f))].drop_duplicates("ticker")
    f["turn"] = f.groupby("series").cumcount()
    f = f[f["turn"] < per_series]
    return f.sort_values("turn", kind="stable")["ticker"].tolist()


def leg_jobs(parlays: int, max_legs: int) -> list[tuple[str, str, int]]:
    """(parlay, leg, unix second of the parlay's first sampled print), for parlays of at most ``max_legs``."""
    rows = [json.loads(x) for f in (OUT / "results").glob("parlays*.jsonl") for x in ended_lines(f)]
    rows = [r for r in rows if r["result"] in ("yes", "no") and 0 < len(r.get("mve_selected_legs") or []) <= max_legs][:parlays]
    first = load_slices().query("series == 'KXMVE (parlays)'").sort_values("time").drop_duplicates("ticker").set_index("ticker")["time"]
    return [(r["ticker"], leg["market_ticker"], int(first[r["ticker"]].timestamp())) for r in rows for leg in r["mve_selected_legs"]]


def run(jobs: list, handle, sink, minutes: float, workers: int, stop: threading.Event, budget: tapes.Budget) -> None:
    work: queue.Queue = queue.Queue()
    for j in jobs:
        work.put(j)
    lock, buffer, failure = threading.Lock(), [], []
    deadline, count = time.monotonic() + minutes * 60, [0]

    def worker() -> None:
        while not stop.is_set() and time.monotonic() < deadline:
            try:
                job = work.get_nowait()
            except queue.Empty:
                return
            try:
                item = handle(job)
            except InterruptedError:
                return
            except BaseException as error:  # noqa: BLE001 - reported by the main thread
                failure.append(error)
                stop.set()
                return
            with lock:
                buffer.append(item)
                count[0] += 1
                if len(buffer) >= 100:
                    sink(buffer)
                    buffer.clear()

    began = last = time.monotonic()
    threads = [threading.Thread(target=worker, daemon=True) for _ in range(workers)]
    for t in threads:
        t.start()
    while any(t.is_alive() for t in threads):
        time.sleep(0.25)
        if time.monotonic() - last > 60:
            last = time.monotonic()
            print(f"{(last - began) / 60:5.1f} min  {count[0]:,}/{len(jobs):,}  calls {budget.calls / (last - began):.1f}/s  429s {budget.limited:,}", flush=True)
    with lock:
        if buffer:
            sink(buffer)
    print(f"finished after {(time.monotonic() - began) / 60:.1f} min: {count[0]:,} of {len(jobs):,}", flush=True)
    if failure:
        raise failure[0]


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--stage", choices=["slices", "series", "results", "legs"], required=True)
    ap.add_argument("--count", type=int, default=1200, help="slices: number of instants; results: markets per series")
    ap.add_argument("--match", default="", help="results: only series matching this pattern")
    ap.add_argument("--by-dollars", action="store_true", help="results: draw orders in proportion to dollars paid")
    ap.add_argument("--max-legs", type=int, default=8, help="legs: skip longer parlays")
    ap.add_argument("--tag", default="main", help="series, results: output file name")
    ap.add_argument("--min-prints", type=int, default=40, help="series: ignore series with fewer sampled prints")
    ap.add_argument("--max-minutes", type=float, default=30)
    ap.add_argument("--tokens", type=float, default=80)
    ap.add_argument("--workers", type=int, default=8)
    args = ap.parse_args()
    if args.tokens > 150:
        ap.error("--tokens above 150 would crowd out other users of the public API")
    stop, budget = threading.Event(), tapes.Budget(args.tokens)
    for s in (signal.SIGINT, signal.SIGTERM):
        signal.signal(s, lambda *_: stop.set())
    client = httpx.Client(timeout=30, headers={"User-Agent": tapes.USER_AGENT, "Accept": "application/json"})
    folder = OUT / args.stage
    folder.mkdir(parents=True, exist_ok=True)

    if args.stage == "slices":
        ledger = folder / "ledger.jsonl"
        done = slices_on_disk(folder)
        rng = np.random.default_rng(SEED)
        instants = rng.integers(int(START.timestamp()), int(END.timestamp()), size=20_000)[: args.count]
        jobs = [int(t) for t in instants if int(t) not in done]

        def handle(at: int):
            body = tapes.get(client, budget, stop, "/historical/trades", {"limit": 1000, "min_ts": at - 120, "max_ts": at}, 10)
            return at, body.get("trades") or []

        def sink(items: list) -> None:
            rows = [(t["ticker"], t["created_time"], round(float(t["yes_price_dollars"]) * 1000), float(t["count_fp"]), (t.get("taker_outcome_side") or t["taker_side"]) == "yes", bool(t.get("is_block_trade")), at) for at, trades in items for t in trades]
            f = pd.DataFrame(rows, columns=["ticker", "time", "yes_mills", "count", "taker_yes", "block", "at"])
            f["time"] = pd.to_datetime(f["time"], utc=True, format="ISO8601")
            name = folder / f"part-{int(time.time() * 1000)}.parquet"
            pq.write_table(pa.Table.from_pandas(f, preserve_index=False), str(name) + ".tmp", compression="zstd")
            os.replace(str(name) + ".tmp", name)
            with ledger.open("a") as h:
                h.writelines(slice_line(at, f.loc[f["at"] == at, "time"]) for at, _ in items)

    elif args.stage == "legs":
        store = folder / f"{args.tag}.jsonl"
        whole_lines(store)
        seen = {(x["parlay"], x["leg"]) for f in folder.glob("*.jsonl") for x in map(json.loads, ended_lines(f))}
        jobs = [j for j in leg_jobs(args.count, args.max_legs) if j[:2] not in seen]

        def handle(job: tuple):
            parlay, leg, at = job
            # prints strictly before the parlay's own second: nothing here can postdate its price
            body = tapes.get(client, budget, stop, "/historical/trades", {"ticker": leg, "limit": 60, "min_ts": at - 7 * 86400, "max_ts": at - 1}, 10)
            prints = [(t["created_time"], round(float(t["yes_price_dollars"]) * 1000), float(t["count_fp"]), (t.get("taker_outcome_side") or t["taker_side"]) == "yes") for t in body.get("trades") or []]
            return {"parlay": parlay, "leg": leg, "at": at, "prints": prints}

        def sink(items: list) -> None:
            with store.open("a") as h:
                h.write("".join(json.dumps(x) + "\n" for x in items))

    else:
        store = folder / f"{args.tag}.jsonl"  # parallel runs need separate tags
        whole_lines(store)
        seen = {json.loads(x)["ticker"] for f in folder.glob("*.jsonl") for x in ended_lines(f)}
        if args.stage == "series":
            n = load_slices()["series"].value_counts()
            names = [s for s in n[n >= args.min_prints].index if not s.startswith("KXMVE")]
            path, key, keep = "/series/{}", "series", ("title", "category", "frequency", "fee_type", "fee_multiplier", "tags")
        else:
            names = (draw_by_dollars if args.by_dollars else draw_results)(args.count, args.match)
            path, key, keep = "/historical/markets/{}", "market", ("event_ticker", "title", "yes_sub_title", "result", "settlement_value_dollars", "open_time", "close_time", "volume_fp", "market_type", "strike_type", "mve_selected_legs", "allowed_leg_misses")
        jobs = [t for t in names if t not in seen]

        def handle(ticker: str):
            body = tapes.get(client, budget, stop, path.format(ticker), {}, 10)
            found = body.get(key) or {}
            return {"ticker": ticker, "found": bool(found), **{k: found.get(k) for k in keep}}

        def sink(items: list) -> None:
            with store.open("a") as h:
                h.write("".join(json.dumps(x) + "\n" for x in items))

    print(f"{args.stage}: {len(jobs):,} to fetch", flush=True)
    run(jobs, handle, sink, args.max_minutes, args.workers, stop, budget)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
