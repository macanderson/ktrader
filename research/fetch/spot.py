"""One-minute candles from Bitstamp, the price history behind the volatility model.

Bitstamp is one of the exchanges behind the settlement index and publishes a candle for every
minute.  A minute without a trade repeats the last price with zero volume.  A candle is stamped
with its opening time, so its close is only known one minute later.

Coinbase would be the deeper source, but its market data terms do not allow building or testing
trading algorithms with its prices.  Please keep it out.

Source: ``GET https://www.bitstamp.net/api/v2/ohlc/<pair>/?step=60&limit=1000&start=..``, public.
Output (git-ignored): ``data/spot/bitstamp_<pair>_1m.parquet`` (ts, open, high, low, close, volume).
Run it again to add what is new.  ``--pair`` takes any coin that Bitstamp trades, such as ``ethusd`` or ``dogeusd``.

Usage: uv run --with httpx --with pandas --with pyarrow python research/fetch/spot.py
"""

from __future__ import annotations

import argparse
import os
import time
from pathlib import Path

import httpx
import pandas as pd

URL = "https://www.bitstamp.net/api/v2/ohlc/{pair}/"
OUT = Path(__file__).resolve().parents[2] / "data/spot"
COLUMNS = ["open", "high", "low", "close", "volume"]
MINUTE = 60


def page(client: httpx.Client, pair: str, start: int) -> pd.DataFrame:
    """Up to 1000 minutes from ``start`` (epoch seconds), oldest first."""
    for attempt in range(8):
        try:
            response = client.get(URL.format(pair=pair), params={"step": MINUTE, "limit": 1000, "start": start})
        except httpx.TransportError:
            time.sleep(min(60, 2**attempt))
            continue
        if response.status_code in (401, 403, 451):
            raise SystemExit(f"Bitstamp refused access ({response.status_code}); not trying to get around it")
        if response.status_code == 200:
            frame = pd.DataFrame(response.json()["data"]["ohlc"], columns=["timestamp", *COLUMNS]).astype("float64")
            frame.insert(0, "ts", pd.to_datetime(frame.pop("timestamp"), unit="s", utc=True).astype("datetime64[ns, UTC]"))
            return frame
        time.sleep(min(60, 2**attempt))
    raise SystemExit("Bitstamp kept failing to answer; run again later")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--start", default="2025-09-01", help="first day, when there is no file yet")
    ap.add_argument("--end", default=None, help="stop before this day, UTC")
    ap.add_argument("--pair", default="btcusd")
    ap.add_argument("--out-dir", type=Path, default=OUT)
    args = ap.parse_args()
    out = args.out_dir / f"bitstamp_{args.pair}_1m.parquet"
    known = pd.read_parquet(out) if out.exists() else None
    first = known["ts"].max() + pd.Timedelta(minutes=1) if known is not None else pd.Timestamp(args.start, tz="UTC")
    now = int(time.time()) // MINUTE * MINUTE  # the minute in progress is never stored
    if args.end:
        now = min(now, int(pd.Timestamp(args.end, tz="UTC").timestamp()))
    frames = []
    with httpx.Client(timeout=30, headers={"User-Agent": "ktrader-research/0.1"}) as client:
        for start in range(int(first.timestamp()), now, 1000 * MINUTE):
            new = page(client, args.pair, start)
            frames.append(new[new["ts"] < pd.Timestamp(now, unit="s", tz="UTC")])  # never cuts what the file already has
            time.sleep(0.5)
    table = pd.concat([*([] if known is None else [known]), *frames], ignore_index=True)
    table = table.drop_duplicates("ts", keep="last").sort_values("ts")
    out.parent.mkdir(parents=True, exist_ok=True)
    table.to_parquet(out.with_suffix(".tmp"), index=False)
    os.replace(out.with_suffix(".tmp"), out)
    missing = int((table["ts"].max() - table["ts"].min()) / pd.Timedelta(minutes=1)) + 1 - len(table)
    print(f"{len(table):,} minutes, {table['ts'].min()} to {table['ts'].max()}, {missing} missing, {(table['volume'] == 0).sum():,} without a trade")


if __name__ == "__main__":
    main()
