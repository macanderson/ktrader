"""Download the official index behind Kalshi's crypto contracts, one value a second, for any coin.

``GET /live_data/events/{event_ticker}`` is documented, needs no key and costs 10 tokens.  An hourly event of a coin
returns the three hours up to its close, a 15-minute event the hour up to its close: the trailing 60-second average of
the CF Benchmarks index that the contracts settle on.  ``average.py`` explains the numbers for Bitcoin, and the same
holds for every coin:

  * ``ts`` is the label of the value plus one second: the first moment at which the value can be known.
  * The last point of a finished event is overwritten with the official result, so it is dropped.
  * Every value times 60 is a whole number of the index's smallest step, ``10 ** -dec`` dollars.  ``n`` is that whole
    number, so the average in dollars is ``n / 60 / 10 ** dec``.  A value that is not whole averages fewer than 60
    readings (the first minute after an interruption) and is dropped.

Output (git-ignored): ``data/kalshi/index/<COIN>/YYYY-MM.parquet`` with ``ts`` (seconds), ``n`` and ``dec``, one file a
month, sorted, each second once, and ``ledger.jsonl`` with one line a month: seconds found, seconds missing, values
dropped.  Newest month first.  A finished month is not asked for again; the month that is running is.

Usage: uv run --with httpx --with pandas --with pyarrow python research/fetch/official_index.py --coins ETH ZEC --from 2025-09
"""

from __future__ import annotations

import argparse
import json
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq

from kalshi_api import Kalshi

ROOT = Path(__file__).resolve().parents[2]
EASTERN = ZoneInfo("America/New_York")
QUARTERS = {"ZEC", "NEAR"}  # coins without hourly events: their 15-minute events hold one hour each


def ticker(coin: str, close: pd.Timestamp) -> str:
    local = close.tz_convert(EASTERN)
    again = "EST" if local.fold else ""  # the hour that the clock change in autumn repeats
    if coin in QUARTERS:
        return f"KX{coin}15M-{local.strftime('%y%b%d%H%M').upper()}{again}"
    return f"KX{coin}D-{local.strftime('%y%b%d%H').upper()}{again}"


def points(answer: dict | None) -> np.ndarray:
    """Seconds and values of one chart, without the last point."""
    details = ((answer or {}).get("live_data") or {}).get("details") or {}
    rows = [(p["t"] // 1000 + 1, p["v"]) for p in details.get("timeseries") or [] if p["t"] < details["maturity_ts_ms"]]
    return np.array(rows, float).reshape(-1, 2)


def decimals(value: np.ndarray) -> int:
    """The index's number of decimals: the fewest with which nearly every value is a whole number of steps."""
    sample = value[:: max(1, len(value) // 200_000)] * 60
    for dec in range(9):
        if whole(sample, dec).mean() > 0.985:
            return dec
    raise ValueError("no number of decimals fits")


def whole(sixty: np.ndarray, dec: int) -> np.ndarray:
    steps = sixty * 10.0**dec
    return np.abs(steps - steps.round()) < np.maximum(2e-3, np.abs(steps) * 1e-10)


def month(api: Kalshi, pool: ThreadPoolExecutor, coin: str, start: pd.Timestamp, end: pd.Timestamp) -> tuple[pd.DataFrame, dict]:
    hours = 1 if coin in QUARTERS else 3
    shifts = (0, 15, -15, 30) if coin in QUARTERS else (0, 60, -60, 120, -120)  # minutes: another event covers most of a hole

    def chart(close: pd.Timestamp) -> np.ndarray:
        for shift in shifts:
            found = points(api.get(f"/live_data/events/{ticker(coin, close + pd.Timedelta(minutes=shift))}"))
            if len(found):
                return found
        return np.empty((0, 2))

    closes = pd.date_range(start + pd.Timedelta(hours=hours), end, freq=f"{hours}h")
    charts = list(pool.map(chart, closes))
    d = pd.DataFrame(np.concatenate(charts), columns=["ts", "v"])
    d["ts"] = d["ts"].astype("int64")
    d = d[(d["ts"] > start.timestamp()) & (d["ts"] <= end.timestamp())].drop_duplicates("ts").sort_values("ts")
    line = {"month": f"{start:%Y-%m}", "to": end.isoformat(), "charts": len(closes), "empty": sum(not len(c) for c in charts)}
    seconds = int((end - start).total_seconds())
    if d.empty:
        return d, {**line, "rows": 0, "missing": seconds}
    dec = decimals(d["v"].to_numpy())
    good = whole(d["v"].to_numpy() * 60, dec)
    out = pd.DataFrame({"ts": d["ts"], "n": (d["v"] * 60 * 10.0**dec).round().astype("int64"), "dec": np.int8(dec)})[good]
    return out, {**line, "dec": dec, "rows": len(out), "missing": seconds - len(out), "dropped": int((~good).sum())}


def before_the_index(line: dict) -> bool:
    """Whether a whole month has so few readings that no earlier month is worth asking for."""
    return line["rows"] < 0.02 * (line["rows"] + line["missing"])


def save(frame: pd.DataFrame, path: Path) -> None:
    schema = pa.schema([("ts", pa.int64()), ("n", pa.int64()), ("dec", pa.int8())])
    table = pa.Table.from_pandas(frame, schema=schema, preserve_index=False)
    part = path.with_suffix(".tmp")
    encoding = {"ts": "DELTA_BINARY_PACKED", "n": "DELTA_BINARY_PACKED"}
    pq.write_table(table, part, compression="zstd", compression_level=9, use_dictionary=["dec"], column_encoding=encoding)
    part.replace(path)


def main() -> None:
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("--coins", nargs="+", required=True)
    a.add_argument("--from", dest="start", default="2025-09", help="first month, YYYY-MM")
    a.add_argument("--to", dest="last", default=None, help="last month, YYYY-MM (default: the running one)")
    a.add_argument("--out-dir", type=Path, default=ROOT / "data/kalshi/index")
    a.add_argument("--workers", type=int, default=4)
    o = a.parse_args()
    now = pd.Timestamp.now(tz="UTC").floor("h") - pd.Timedelta(minutes=10)
    now = now.floor("h")
    api = Kalshi(connections=o.workers)
    months = pd.period_range(o.start, o.last or f"{now:%Y-%m}", freq="M")[::-1]
    with ThreadPoolExecutor(o.workers) as pool:
        for coin in o.coins:
            out = o.out_dir / coin
            out.mkdir(parents=True, exist_ok=True)
            ledger = out / "ledger.jsonl"
            lines = {x["month"]: x for x in map(json.loads, ledger.read_text().splitlines())} if ledger.exists() else {}
            for m in months:
                start = pd.Timestamp(m.start_time, tz="UTC")
                end = min(start + pd.DateOffset(months=1), now)
                if pd.Timestamp(lines.get(str(m), {}).get("to", "1970-01-01T00Z")) >= end:
                    if before_the_index(lines[str(m)]) and end < now:
                        break
                    continue
                began = time.monotonic()
                frame, line = month(api, pool, coin, start, end)
                if len(frame):
                    save(frame, out / f"{m}.parquet")
                lines[str(m)] = line
                ledger.write_text("".join(json.dumps(lines[k]) + "\n" for k in sorted(lines)))
                print(coin, json.dumps(line), f"{time.monotonic() - began:.0f} s, {api.told()}", flush=True)
                if before_the_index(line) and end < now:
                    print(coin, f"has no index before {m}: stopped", flush=True)
                    break


if __name__ == "__main__":
    main()
