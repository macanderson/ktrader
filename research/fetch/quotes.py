"""Download one-minute quotes of past 15-minute Bitcoin windows from Kalshi's archive.

``GET /historical/markets/{ticker}/candlesticks`` is documented, needs no key and answers for every
window that settled before the archive's cut-off.  A call costs 50 rate-limit tokens.  Everyone behind
this internet address shares a bucket of 600 that refills at 200 a second, and every answer says how
many are left, so one call at a time and a short wait get all that is free without being refused much.

Windows are fetched in a fixed random order: whatever has arrived so far is a fair sample of the period.

Output (git-ignored): ``data/kalshi/quotes/part-*.parquet`` with the columns of
``kxbtc15m_candles_1m.parquet``, and ``ledger.jsonl``.  A run can be stopped and resumed at any time.

Usage: uv run --with httpx --with pandas --with pyarrow --with scipy python research/fetch/quotes.py --from 2026-02-20 --to 2026-09-03
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import httpx
import pandas as pd

import kalshi_api
import tapes
from kalshi_15m import atomic_write_parquet, candle_row, rows_to_frame, whole_lines

OUT = tapes.ROOT / "data/kalshi/quotes"
BATCH = 200
ROOM = 100  # tokens that should be in the bucket before the next call: 50 for us, 50 for others
REFILL = 200  # tokens a second


def windows(start: str, end: str) -> pd.DataFrame:
    m = pd.read_parquet(tapes.ROOT / "data/kalshi/kxbtc15m_markets.parquet", columns=["ticker", "open_time", "close_time", "result"])
    m = m[m["result"].isin(["yes", "no"]) & (m["close_time"] - m["open_time"] == pd.Timedelta(minutes=15))]
    m = m[(m["open_time"] >= pd.Timestamp(start, tz="UTC")) & (m["close_time"] <= pd.Timestamp(end, tz="UTC"))]
    return m.sort_values("close_time").sample(frac=1, random_state=15)


def candles(client: httpx.Client, w) -> list[tuple]:
    params = {"start_ts": int(w.open_time.timestamp()), "end_ts": int(w.close_time.timestamp()), "period_interval": 1}
    # Others can empty the bucket for minutes at a time, so this is patient.
    refusals = 0
    for _ in range(1_000):
        try:
            r = client.get(f"{tapes.BASE}/historical/markets/{w.ticker}/candlesticks", params=params)
        except httpx.TransportError:
            time.sleep(1)
            continue
        left = float(r.headers.get("x-ratelimit-remaining", ROOM))
        time.sleep(max(0.0, (ROOM - left) / REFILL))
        if r.status_code == 200:
            return [candle_row(w.ticker, x) for x in r.json().get("candlesticks") or []]
        if r.status_code == 404:
            return []
        if r.status_code != 429 and r.status_code < 500:
            r.raise_for_status()
        refusals += 1
        time.sleep(kalshi_api.wait_after(refusals, r.headers, ROOM))
    raise TimeoutError(w.ticker)


def fetched(out: Path) -> set[str]:
    """The windows that are on disk.

    A part is written before its lines in the ledger.  A kill between the two leaves windows that the ledger lacks: they
    get their lines here, or this run would fetch them again and a reader of all parts would see their quotes twice.
    """
    ledger = out / "ledger.jsonl"
    done = {json.loads(line)["ticker"] for line in whole_lines(ledger)}
    parts = sorted(out.glob("part-*.parquet"))
    if parts:
        counts = pd.read_parquet(parts[-1], columns=["ticker"])["ticker"].value_counts()
        missing = {ticker: int(n) for ticker, n in counts.items() if ticker not in done}
        with ledger.open("a") as f:
            f.writelines(json.dumps({"ticker": ticker, "n": n}) + "\n" for ticker, n in missing.items())
        done |= missing.keys()
    return done


def main() -> None:
    args = argparse.ArgumentParser()
    args.add_argument("--from", dest="start", required=True)
    args.add_argument("--to", dest="end", required=True)
    args.add_argument("--max-minutes", type=float, default=115)
    a = args.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    ledger = OUT / "ledger.jsonl"
    done = fetched(OUT)
    plan = windows(a.start, a.end)
    todo = plan[~plan["ticker"].isin(done)]
    began = time.monotonic()
    with httpx.Client(timeout=30, headers={"User-Agent": tapes.USER_AGENT}) as client:
        for i in range(0, len(todo), BATCH):
            if time.monotonic() - began > 60 * a.max_minutes:
                break
            batch = list(todo.iloc[i : i + BATCH].itertuples())
            answers = [candles(client, w) for w in batch]
            number = 1 + max((int(p.stem[5:]) for p in OUT.glob("part-*.parquet")), default=0)
            atomic_write_parquet(rows_to_frame([row for one in answers for row in one]), OUT / f"part-{number:05d}.parquet")
            with ledger.open("a") as f:
                f.writelines(json.dumps({"ticker": w.ticker, "n": len(one)}) + "\n" for w, one in zip(batch, answers))
            empty = sum(not one for one in answers)
            print(f"{(time.monotonic() - began) / 60:5.1f} min  {i + len(batch):,}/{len(todo):,} windows  empty {empty}", flush=True)


if __name__ == "__main__":
    main()
