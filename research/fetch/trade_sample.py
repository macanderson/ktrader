"""Random sample of complete KXBTC15M trade tapes, for the trade-flow ("whale") study.

Why a sample: one 15-minute market prints about 50,000 trades, so every window of
a month would take days to download under the public rate limit.  A flow signal is
judged on *independent outcomes*, one per window, so many windows spread over
months are worth far more than a few contiguous days.

Design
  * Population: every settled KXBTC15M market in ``kxbtc15m_markets.parquet`` that
    closed in one of the two periods below and traded at all.
  * Two strata, interleaved one for one: ``recent`` (after ``RECENT_START``, 17
    November 2026) and ``older`` (1 April 2026 up to ``RECENT_START``). Both stop at
    the weeks held back for a test (``END``, from ``sealed.py``), so ``recent`` is not
    the newest days.
  * Within a stratum the order is a fixed random permutation (seeded), so the set
    of markets on disk is a simple random sample *wherever the run is stopped*.
    Never sort the queue by size, date or outcome: that would break this property.
  * Every tape is stored.  ``complete`` in the ledger says whether its trade sizes add
    up to the market's reported volume, and a reader has to keep only those.

Output (git-ignored): ``data/kalshi/trades_sample/KXBTC15M/<ticker>.parquet`` with
``created_time, yes_price, count, taker_yes`` and ``_ledger.jsonl`` with one line per
market in the order it was drawn.

Usage: uv run --with httpx --with pandas --with pyarrow --with scipy \
         python research/fetch/trade_sample.py --max-minutes 115
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import signal
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq

sys.path.insert(0, str(Path(__file__).resolve().parent))
import kalshi_trades as kt  # noqa: E402
from kalshi_15m import whole_lines  # noqa: E402
from sealed import SEALED  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
MARKETS = ROOT / "data/kalshi/kxbtc15m_markets.parquet"
OUT = ROOT / "data/kalshi/trades_sample/KXBTC15M"
SEED = 20261227
RECENT_START = pd.Timestamp("2026-11-17T00:00:00Z")
OLDER_START = pd.Timestamp("2026-04-01T00:00:00Z")
END = SEALED["KXBTC15M"]

SCHEMA = pa.schema(
    [
        ("created_time", pa.timestamp("us", tz="UTC")),
        ("yes_price", pa.float32()),
        ("count", pa.float64()),
        ("taker_yes", pa.bool_()),
    ]
)
log = logging.getLogger("trade_sample")


def draw_order(markets: pd.DataFrame, seed: int = SEED) -> pd.DataFrame:
    """The full sampling queue: two seeded permutations, interleaved one for one."""
    base = markets[markets["result"].isin(["yes", "no"]) & (markets["volume"] > 0)].sort_values("ticker")
    close = base["close_time"]
    strata = {
        "recent": base[(close > RECENT_START) & (close <= END)],
        "older": base[(close > OLDER_START) & (close <= RECENT_START)],
    }
    rng = np.random.default_rng(seed)
    parts = []
    for offset, (name, frame) in enumerate(strata.items()):
        shuffled = frame.iloc[rng.permutation(len(frame))].copy()
        shuffled["stratum"] = name
        shuffled["stratum_size"] = len(frame)
        shuffled["rank"] = np.arange(len(frame)) * 2 + offset
        parts.append(shuffled)
    return pd.concat(parts).sort_values("rank").reset_index(drop=True)


def store(frame: pd.DataFrame, path: Path) -> None:
    slim = pd.DataFrame(
        {
            "created_time": frame["created_time"],
            "yes_price": frame["yes_price"].astype("float32"),
            "count": frame["count"],
            "taker_yes": frame["taker_side"].eq("yes"),
        }
    ).sort_values("created_time", kind="stable")
    tmp = path.with_name(path.name + ".tmp")
    pq.write_table(pa.Table.from_pandas(slim, schema=SCHEMA, preserve_index=False), tmp, compression="zstd")
    os.replace(tmp, path)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--rps", type=float, default=3.0, help="maximum requests per second (<= 3)")
    parser.add_argument("--max-minutes", type=float, default=115.0)
    parser.add_argument("--max-markets", type=int, default=None)
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)sZ %(levelname)s %(message)s", stream=sys.stdout)
    logging.Formatter.converter = time.gmtime
    logging.getLogger("httpx").setLevel(logging.WARNING)

    OUT.mkdir(parents=True, exist_ok=True)
    ledger_path = OUT / "_ledger.jsonl"
    done = {json.loads(line)["ticker"] for line in whole_lines(ledger_path)}
    queue = draw_order(pd.read_parquet(MARKETS, filters=[("close_time", "<=", END)]))
    todo = queue[~queue["ticker"].isin(done)]
    log.info("queue %d markets (%s), %d done", len(queue), queue["stratum"].value_counts().to_dict(), len(done))

    client = kt.PoliteClient(rps=args.rps, backoff_base=0.4, backoff_cap=8.0)
    client.deadline = time.monotonic() + args.max_minutes * 60
    for signum in (signal.SIGINT, signal.SIGTERM):
        signal.signal(signum, lambda *_: setattr(client, "stop_flag", True))

    fetched = 0
    try:
        cutoffs = kt.get_cutoffs(client)
        for row in todo.itertuples(index=False):
            client.check_deadline()
            if args.max_markets is not None and fetched >= args.max_markets:
                break
            start, end = row.open_time.to_pydatetime(), row.close_time.to_pydatetime()
            raw, pages = kt.fetch_market_trades(client, row.ticker, start, end, cutoffs)
            frame = kt.trades_to_frame(raw)
            total = float(frame["count"].sum())
            complete = abs(total - float(row.volume)) < 0.01
            store(frame, OUT / f"{row.ticker}.parquet")
            entry = {
                "ticker": row.ticker,
                "stratum": row.stratum,
                "stratum_size": int(row.stratum_size),
                "rank": int(row.rank),
                "close_time": row.close_time.isoformat(),
                "trades": len(frame),
                "pages": pages,
                "volume_api": float(row.volume),
                "volume_trades": round(total, 2),
                "complete": complete,
            }
            with ledger_path.open("a") as handle:
                handle.write(json.dumps(entry) + "\n")
            fetched += 1
            if not complete:
                log.warning("%s: trades sum to %.2f, API volume %.2f", row.ticker, total, row.volume)
            if fetched % 25 == 0:
                log.info("%d markets this run, %s", fetched, client.summary())
    except kt.StopRequested as stop:
        log.info("stopped: %s", stop)
    finally:
        log.info("fetched %d markets, http: %s", fetched, client.summary())
        client.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
