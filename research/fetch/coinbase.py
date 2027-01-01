"""Coinbase BTC-USD prices: one-minute candles, whole trade windows and one-second bars.

Coinbase trades far more often than Kraken or Bitstamp, so it shows leads and lags below a second.
``study/common.py`` still prices with Bitstamp alone: a study that wants Coinbase opens these files itself.

Output (git-ignored) under ``data/spot``, with the columns of the Bitstamp and Kraken files next to it:
  candles   ``coinbase_btcusd_1m.parquet`` (ts = opening time, open, high, low, close, volume).
            A minute without a trade has no row.
  windows   ``coinbase_windows/part-*.parquet`` (ticker, time, price, size, taker_buy) and ``ledger.jsonl``:
            the windows of ``kraken_windows/ledger.jsonl``, from two minutes before the open to the close.
  seconds   ``coinbase_btcusd_1s/<day>.parquet``: 86,400 rows a UTC day, NaN where nothing traded.

Source: ``https://api.exchange.coinbase.com/products/BTC-USD``, public, no key.  Trades are paged by trade id.
Ids are consecutive, so a few pages find the id of a time.  Coinbase names the MAKER's side: a maker's
"sell" is a taker's buy.  Limit: 10 requests a second for one address, over all runs together.

Run it again to go on where it stopped.
Usage: uv run --with httpx --with pandas --with pyarrow --with scipy python research/fetch/coinbase.py candles
"""

from __future__ import annotations

import argparse
import bisect
import json
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import httpx
import numpy as np
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq

import tapes

URL = "https://api.exchange.coinbase.com/products/BTC-USD"
OUT = tapes.ROOT / "data/spot"
MARKETS = tapes.ROOT / "data/kalshi/kxbtc15m_markets.parquet"
LEAD = pd.Timedelta(seconds=120)
DAY = 86_400
PAGE = 1000  # trades
CANDLES = 300  # candles a request


class Coinbase:
    def __init__(self, rps: float) -> None:
        self.client = httpx.Client(timeout=30, headers={"User-Agent": tapes.USER_AGENT, "Accept": "application/json"})
        self.budget = tapes.Budget(rps)
        self.known: list[tuple[float, int]] = []  # (time, id) of trades seen, sorted
        self.lock = threading.Lock()

    def get(self, path: str, params: dict) -> list:
        for attempt in range(12):
            self.budget.take(1)
            try:
                r = self.client.get(URL + path, params=params)
            except httpx.TransportError:
                time.sleep(min(30.0, 2.0**attempt))
                continue
            if r.status_code == 200:
                return r.json()
            if r.status_code in (401, 403, 451):
                raise tapes.Refused(f"{r.status_code} on {path}")
            if r.status_code != 429 and r.status_code < 500:
                raise RuntimeError(f"coinbase: {r.status_code} on {path}: {r.text[:200]}")
            self.budget.pause(min(30.0, 1.5**attempt))
        raise TimeoutError("coinbase")

    def look(self, last: int | None) -> tuple[float, int, float] | None:
        """Learns from the page of trades that ends with id ``last``: its newest (time, id) and its trades a second."""
        rows = self.get("/trades", {"limit": PAGE, **({"after": last + 1} if last else {})})
        ends = [(pd.Timestamp(r["time"]).timestamp(), int(r["trade_id"])) for r in (rows[0], rows[-1])] if rows else [(0.0, last or 0)]
        with self.lock:
            for end in ends:
                bisect.insort(self.known, end)
        return (*ends[0], len(rows) / max(ends[0][0] - ends[1][0], 1e-3)) if rows else None

    def around(self, when: float) -> tuple[int, int]:
        """Two ids less than a page apart, one traded before ``when`` and one at or after it."""
        if not self.known:
            self.look(None)
        near = None
        for step in range(80):
            with self.lock:
                i = bisect.bisect_left(self.known, (when, 0))
                t0, a = self.known[i - 1] if i else (0.0, 0)
                if i == len(self.known):
                    raise LookupError("later than the newest trade")
                t1, b = self.known[i]
            if b - a < PAGE:
                return a, b
            if step % 4 == 3:  # a plain bisection, so that a burst or an outage cannot make it crawl
                guess = (a + b) / 2
            elif near:  # from the last page on, at that page's own pace
                guess = near[1] + (when - near[0]) * near[2] + PAGE / 2
            elif t0:
                guess = a + (b - a) * (when - t0) / max(t1 - t0, 1e-6) + PAGE / 2
            else:
                guess = b - (t1 - when) * 8
            near = self.look(min(max(int(guess), a + 1), b - 1)) or near
        raise LookupError("could not find the trades of that time")

    def trades(self, start: pd.Timestamp, end: pd.Timestamp, pool: ThreadPoolExecutor | None = None) -> tuple[pd.DataFrame, float]:
        """Every trade in [start, end] and the last price before it."""
        first, last = self.around(start.timestamp())[0], self.around(end.timestamp() + 1e-3)[1]
        cursors = range(last + 1, first, -PAGE)
        rows = [r for page in (pool.map if pool else map)(lambda c: self.get("/trades", {"limit": PAGE, "after": c}), cursors) for r in page]
        f = frame(rows)
        before = f.loc[f["time"] < start, "price"]
        return f[(f["time"] >= start) & (f["time"] <= end)], float(before.iloc[-1])


def frame(rows: list[dict]) -> pd.DataFrame:
    f = pd.DataFrame(
        {
            "id": np.array([r["trade_id"] for r in rows], dtype="int64"),
            "time": pd.to_datetime([r["time"] for r in rows], utc=True, format="ISO8601").as_unit("ns"),
            "price": [float(r["price"]) for r in rows],
            "size": [float(r["size"]) for r in rows],
            "taker_buy": [r["side"] == "sell" for r in rows],  # the maker sold, so the taker bought
        }
    )
    return f.drop_duplicates("id").sort_values("id", ignore_index=True)


def seconds(day: pd.Timestamp, f: pd.DataFrame, before: float) -> pd.DataFrame:
    """One row for each second of a day.  ``price_ffill`` starts with the last price of the day before."""
    f = f.sort_values(["time", "id"])
    s = ((f["time"] - day) // pd.Timedelta(seconds=1)).to_numpy()
    price, size, buy = f["price"].to_numpy(), f["size"].to_numpy(), f["taker_buy"].to_numpy(dtype=bool)
    total = {k: np.bincount(s, weights=w, minlength=DAY) for k, w in (("all", size), ("buy", size * buy), ("sell", size * ~buy), ("usd", size * price))}
    last = pd.Series(price).groupby(s).last().reindex(range(DAY))
    with np.errstate(invalid="ignore", divide="ignore"):
        vwap = np.where(total["all"] > 0, total["usd"] / total["all"], last)
    return pd.DataFrame(
        {
            "ts": pd.date_range(day, periods=DAY, freq="s").as_unit("ns"),
            "price_last": last.to_numpy(),
            "vwap": vwap,
            "volume": total["all"],
            "buy_volume": total["buy"],
            "sell_volume": total["sell"],
            "trade_count": np.bincount(s, minlength=DAY).astype("int64"),
            "price_ffill": last.ffill().fillna(before).to_numpy(),
        }
    )


def save(f: pd.DataFrame, path: Path, **notes: object) -> None:
    table = pa.Table.from_pandas(f, preserve_index=False)
    table = table.replace_schema_metadata({**(table.schema.metadata or {}), **{k: str(v) for k, v in notes.items()}})
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    pq.write_table(table, tmp, compression="zstd")
    os.replace(tmp, path)


def candles(cb: Coinbase, pool: ThreadPoolExecutor, args: argparse.Namespace) -> None:
    out = OUT / "coinbase_btcusd_1m.parquet"
    known = [pd.read_parquet(out)] if out.exists() else []
    start = known[0]["ts"].max() + pd.Timedelta(minutes=1) if known else pd.Timestamp(args.start, tz="UTC")
    end = min(pd.Timestamp(args.end, tz="UTC"), pd.Timestamp.now("UTC").floor("min") - pd.Timedelta(minutes=2))

    def page(at: pd.Timestamp) -> list:
        to = min(at + pd.Timedelta(minutes=CANDLES), end) - pd.Timedelta(minutes=1)
        return cb.get("/candles", {"granularity": 60, "start": at.isoformat(), "end": to.isoformat()})

    rows = [r for got in pool.map(page, pd.date_range(start, end, freq=f"{CANDLES}min", inclusive="left")) for r in got]
    new = pd.DataFrame(rows, columns=["ts", "low", "high", "open", "close", "volume"]).astype("float64")
    new["ts"] = pd.to_datetime(new["ts"], unit="s", utc=True).astype("datetime64[ns, UTC]")
    new = new[(new["ts"] >= start) & (new["ts"] < end)][["ts", "open", "high", "low", "close", "volume"]]
    table = pd.concat([*known, new], ignore_index=True).drop_duplicates("ts").sort_values("ts", ignore_index=True)
    save(table, out, source=URL + "/candles?granularity=60")
    span = int((table["ts"].max() - table["ts"].min()) / pd.Timedelta(minutes=1)) + 1
    print(f"{len(table):,} minutes, {table['ts'].min()} to {table['ts'].max()}, {span - len(table):,} without a trade")


def windows(cb: Coinbase, pool: ThreadPoolExecutor, args: argparse.Namespace) -> None:
    out = OUT / "coinbase_windows"
    out.mkdir(parents=True, exist_ok=True)
    ledger = out / "ledger.jsonl"
    done = set(tickers(ledger))
    times = pd.read_parquet(MARKETS, columns=["ticker", "open_time", "close_time"]).set_index("ticker")
    todo = [t for t in tickers(OUT / "kraken_windows/ledger.jsonl") if t not in done]

    def one(ticker: str) -> pd.DataFrame:
        job = times.loc[ticker]
        f, _ = cb.trades(job["open_time"] - LEAD, job["close_time"])
        f = f.drop(columns="id").astype({"time": "datetime64[us, UTC]"})
        f.insert(0, "ticker", ticker)
        return f

    for n, i in enumerate(range(0, len(todo), 50)):
        batch = todo[i : i + 50]
        frames = list(pool.map(one, batch))  # one without a trade (an outage) is in the ledger only
        table = pd.concat(frames, ignore_index=True)
        save(table.astype({"ticker": "category"}), out / f"part-{int(time.time() * 1000)}-{n:04d}.parquet")
        with ledger.open("a") as handle:
            handle.write("".join(json.dumps({"ticker": t, "trades": len(f)}) + "\n" for t, f in zip(batch, frames, strict=True)))
        print(f"{len(done) + i + len(frames):,} windows, {cb.budget.calls:,} requests", flush=True)


def tickers(path: Path) -> list[str]:
    return [json.loads(line)["ticker"] for line in path.read_text().splitlines()] if path.exists() else []


def bars(cb: Coinbase, pool: ThreadPoolExecutor, args: argparse.Namespace) -> None:
    for day in pd.date_range(args.start, args.end, freq="D", tz="UTC", inclusive="left"):
        out = OUT / f"coinbase_btcusd_1s/{day:%Y-%m-%d}.parquet"
        if out.exists():
            continue
        f, before = cb.trades(day, day + pd.Timedelta(days=1) - pd.Timedelta(1, "ns"), pool)
        missing = int(f["id"].iloc[-1] - f["id"].iloc[0]) + 1 - len(f)
        save(seconds(day, f, before), out, source=URL + "/trades", trades=len(f), trade_ids_missing=missing)
        print(f"{day:%Y-%m-%d}: {len(f):,} trades, {missing} ids missing", flush=True)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("what", choices=["candles", "windows", "seconds"])
    ap.add_argument("--start", default="2025-09-01", help="first UTC day of candles or seconds")
    ap.add_argument("--end", default="2100-01-01", help="stop before this UTC day")
    ap.add_argument("--rps", type=float, default=8.0)
    args = ap.parse_args()
    with ThreadPoolExecutor(8) as pool:
        {"candles": candles, "windows": windows, "seconds": bars}[args.what](Coinbase(args.rps), pool, args)


if __name__ == "__main__":
    main()
