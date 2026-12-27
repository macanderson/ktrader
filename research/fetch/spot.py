#!/usr/bin/env python3
"""Bitcoin spot history for the ktrader research dataset (dataset "D2-spot").

Kalshi's Bitcoin contracts settle against a spot index, so every model and
backtest in this project needs an independent record of where BTC/USD actually
traded.  This script downloads that record from the *documented, public,
unauthenticated* market-data endpoints of three US-accessible exchanges and
stores it as parquet under ``data/spot/`` (git-ignored).

Subcommands
-----------
``coinbase-candles``
    Coinbase Exchange ``GET /products/{product}/candles?granularity=60`` (at most
    300 candles per call).  Output ``data/spot/coinbase_btcusd_1m.parquet`` with
    ``ts`` (candle open time), ``open, high, low, close, volume``.
    Docs: https://docs.cdp.coinbase.com/api-reference/exchange-api/rest-api/products/get-product-candles

``bitstamp-candles``
    Bitstamp ``GET /api/v2/ohlc/{pair}/?step=60&limit=1000&start=..``.  Output
    ``data/spot/bitstamp_btcusd_1m.parquet`` (same columns).
    Docs: https://www.bitstamp.net/api/#tag/Market-info/operation/GetOHLCData

``coinbase-trades``
    Coinbase Exchange ``GET /products/{product}/trades`` walked backwards with the
    ``after`` cursor (``CB-AFTER`` response header, 1000 trades per page) and
    aggregated to 1-second bars, one file per UTC day, most recent day first:
    ``data/spot/coinbase_btcusd_1s/YYYY-MM-DD.parquet``.
    Docs: https://docs.cdp.coinbase.com/api-reference/exchange-api/rest-api/products/get-product-trades

``kraken-trades``
    Kraken ``GET /0/public/Trades?pair=XBTUSD&since=<ns>`` walked forwards through
    each UTC day (most recent day first) and aggregated the same way:
    ``data/spot/kraken_xbtusd_1s/YYYY-MM-DD.parquet``.
    Docs: https://docs.kraken.com/api-reference/market-data/get-recent-trades and
    https://docs.kraken.com/exchange/guides/general/historical-data

``stats``
    Offline sanity report for everything on disk: row counts, first / last
    timestamp, missing intervals, cross-venue price differences, and a
    reconciliation of the 1-second bars against the exchange's own 1-minute
    candles.

All timestamps are UTC and stored as ``datetime64[ns, UTC]``; prices are USD
per BTC and volumes are BTC, both ``float64``.

1-second bar schema
-------------------
Every day file holds exactly 86,400 rows (one per second, including seconds
without a trade) so the raw and the gap-filled series are both available:

==============  ===============================================================
``ts``          start of the second, ``datetime64[ns, UTC]``
``price_last``  price of the last trade in the second; NaN if nothing traded
``vwap``        volume-weighted average trade price; NaN if nothing traded
``volume``      traded base volume (BTC); 0 if nothing traded
``buy_volume``  volume where the TAKER (aggressor) bought
``sell_volume`` volume where the TAKER (aggressor) sold
``trade_count`` number of trades
``price_ffill`` ``price_last`` forward-filled; the first seconds of a day are
                seeded with the last trade of the previous day
==============  ===============================================================

Trade side convention
---------------------
The two venues report *different* sides and both are normalised to the TAKER:

* Coinbase: the ``side`` field is the **maker** order side ("The side of a trade
  indicates the maker order side ... A buy side indicates a down-tick because the
  maker was a buy order").  Taker side = the opposite, so API ``side == "sell"``
  is counted in ``buy_volume``.
* Kraken: the ``b`` / ``s`` flag is the side of the **taker** (triggering) order,
  so ``b`` is counted in ``buy_volume`` unchanged.  The REST reference only
  labels the field ``<buy/sell>``; the WebSocket v2 trade channel, which
  publishes the same prints, defines it as "the side of the taker order", and a
  tick test on the downloaded trades agrees (``b`` prints sit on up-ticks).

``stats`` prints an order-flow check (how often the sign of ``buy_volume -
sell_volume`` agrees with the sign of the price change) that comes out far above
one half for both venues when the normalisation is right, and far below it if a
venue's side were flipped.

Venue quirks worth knowing before modelling
-------------------------------------------
* Coinbase publishes no candle for a minute without a trade, so its 1-minute
  file has holes -- a handful of single minutes and a few exchange outages
  lasting hours.  Reindex and decide how to fill; do not assume a full grid.
* Bitstamp publishes a candle for every minute; one without a trade is flat at
  the previous close with ``volume == 0``, i.e. a stale price, not a quote.
* Both candle feeds stamp a candle with its OPEN time.  ``close`` is the last
  trade of ``[ts, ts + 60s)``, so it is only known at ``ts + 60s``.
* The newest Coinbase candle can lag its minute by tens of seconds; a re-run
  picks it up.  Bitstamp returns the unfinished minute, which is dropped here.
* Coinbase and Kraken number trades consecutively per market, so each day file
  records ``trade_ids_missing`` in its parquet metadata as a completeness check
  (0 means every trade between the first and last id of the day is present).
* Kraken sends trade times as JSON floats; they survive to well under a
  microsecond, not to the nanosecond.

Operational behaviour
---------------------
* Resumable.  Candle files are extended in place (newest data first on a cold
  start; on a re-run the file is first caught up to the present and then
  extended further back).  Trade days that already have a file are skipped.  An
  interrupted Coinbase day (about 1,000 requests) continues from the raw trades
  staged under ``<out-dir>/_partial/<day>/``; an interrupted Kraken day (about
  130 requests) is simply fetched again.
* Polite.  Requests to one host are spaced at no more than ``--rate`` requests
  per second.  The limiter is shared between processes through a lock file in
  the system temp directory, so several subcommands running at the same time
  still stay under the per-host budget together, and it adapts: a throttling
  response slows the process down, successes let it drift back up.
* Robust.  HTTP 429 and 5xx (and network errors) are retried with exponential
  backoff and jitter, honouring ``Retry-After``.  HTTP 401 / 403 / 451 are
  treated as an access restriction: the script reports it and exits with status
  2 -- it never tries to work around one.
* No credentials and no personal data are sent; the only identifying header is
  a generic ``User-Agent``.

Usage
-----
::

    uv run --with httpx --with pandas --with pyarrow python research/fetch/spot.py coinbase-candles
    uv run --with httpx --with pandas --with pyarrow python research/fetch/spot.py bitstamp-candles
    uv run --with httpx --with pandas --with pyarrow python research/fetch/spot.py coinbase-trades --days 21
    uv run --with httpx --with pandas --with pyarrow python research/fetch/spot.py kraken-trades --days 21
    uv run --with httpx --with pandas --with pyarrow python research/fetch/spot.py stats

Dependencies: the standard library, httpx, pandas (with numpy) and pyarrow.
"""

from __future__ import annotations

import argparse
import contextlib
import datetime as dt
import email.utils
import json
import logging
import os
import random
import shutil
import signal
import sys
import tempfile
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
import numpy as np
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq

log = logging.getLogger("spot")

COINBASE_API = "https://api.exchange.coinbase.com"
BITSTAMP_API = "https://www.bitstamp.net/api/v2"
KRAKEN_API = "https://api.kraken.com/0/public"
USER_AGENT = "research-fetch/1.0 (public market data archiver)"

DEFAULT_START = "2025-09-01T00:00:00Z"
DATA_DIR = Path(__file__).resolve().parents[2] / "data" / "spot"

NS = 1_000_000_000
MINUTE = 60
MAX_RETRY_AFTER = 900.0  # seconds; a longer Retry-After ends the run instead of being slept through
SECONDS_PER_DAY = 86_400
CANDLE_COLUMNS = ["ts", "open", "high", "low", "close", "volume"]
BAR_COLUMNS = ["ts", "price_last", "vwap", "volume", "buy_volume", "sell_volume", "trade_count", "price_ffill"]
TRADE_COLUMNS = ["trade_id", "time_ns", "price", "size", "taker_buy"]

COINBASE_SIDE_NOTE = (
    "Coinbase 'side' is the MAKER order side; normalised here to the TAKER: "
    "API side=sell -> buy_volume, API side=buy -> sell_volume"
)
KRAKEN_SIDE_NOTE = (
    "Kraken 'b'/'s' is the side of the TAKER (triggering) order; used unchanged: b -> buy_volume, s -> sell_volume"
)


# --------------------------------------------------------------------------- #
# HTTP plumbing: shared per-host rate limiter, retries, access-control handling
# --------------------------------------------------------------------------- #


class AccessDenied(RuntimeError):
    """The host answered 401 / 403 / 451: an access control we must respect."""


class HttpError(RuntimeError):
    """A response that retrying will not fix."""


class RateLimiter:
    """Space request starts at least ``1 / rate`` seconds apart for one host.

    The next free slot is kept in a small lock file in the system temp directory
    so that separate processes of this script (for example ``coinbase-candles``
    and ``coinbase-trades``) share one budget instead of each spending its own.
    Where ``fcntl`` is unavailable the limiter degrades to a per-process one.

    ``rate`` is a ceiling, not a target: every throttling response widens this
    process's spacing by a quarter (up to 4x) and every success narrows it again
    by 2%.  An occasional 429 (a few per hundred requests, typical when other
    clients share the address) therefore costs almost nothing, while a host that
    throttles one request in ten or more is automatically given a lot more room.
    """

    def __init__(self, host: str, rate: float) -> None:
        if rate <= 0:
            raise ValueError("rate must be positive")
        self.base_interval = 1.0 / rate
        self.interval = self.base_interval
        self._local_next = 0.0
        self._fd: int | None = None
        try:
            import fcntl  # noqa: F401  (POSIX only)

            path = Path(tempfile.gettempdir()) / f"ktrader-fetch-{host}.ratelimit"
            self._fd = os.open(path, os.O_RDWR | os.O_CREAT, 0o644)
        except (ImportError, OSError):
            self._fd = None

    def _reserve(self, push: float) -> float:
        """Reserve the next slot (or push the shared clock ``push`` seconds out)."""
        now = time.time()
        if self._fd is None:
            slot = max(now, self._local_next)
            self._local_next = max(slot + self.interval, now + push)
            return slot
        import fcntl

        fcntl.flock(self._fd, fcntl.LOCK_EX)
        try:
            try:
                shared = float(os.pread(self._fd, 64, 0).decode().strip() or 0.0)
            except ValueError:
                shared = 0.0
            # A slot further out than any pause we would honour is a corrupt file.
            if shared - now > MAX_RETRY_AFTER + 300:
                shared = 0.0
            slot = max(now, shared)
            new = max(slot + self.interval, now + push)
            os.ftruncate(self._fd, 0)
            os.pwrite(self._fd, repr(new).encode(), 0)
        finally:
            fcntl.flock(self._fd, fcntl.LOCK_UN)
        return slot

    def wait(self) -> None:
        """Block until this process may start its next request."""
        delay = self._reserve(0.0) - time.time()
        if delay > 0:
            time.sleep(delay)

    def penalize(self, seconds: float) -> None:
        """Make every process sharing this host pause for ``seconds``."""
        self._reserve(max(0.0, seconds))

    def slow_down(self) -> None:
        """The host throttled us: space this process's requests further apart."""
        self.interval = min(self.interval * 1.25, self.base_interval * 4)

    def speed_up(self) -> None:
        """A request succeeded: drift back towards the configured rate."""
        if self.interval > self.base_interval:
            self.interval = max(self.base_interval, self.interval * 0.98)


def _retry_after_seconds(response: httpx.Response) -> float | None:
    value = response.headers.get("retry-after")
    if not value:
        return None
    try:
        return max(0.0, float(value))
    except ValueError:
        pass
    try:
        when = email.utils.parsedate_to_datetime(value)
    except (TypeError, ValueError):
        return None
    return max(0.0, (when - dt.datetime.now(dt.timezone.utc)).total_seconds())


class Http:
    """A small GET-only client: rate limited, retried, restriction aware."""

    def __init__(self, base_url: str, rate: float, timeout: float = 30.0, max_retries: int = 8) -> None:
        self.client = httpx.Client(
            base_url=base_url,
            timeout=timeout,
            headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
        )
        self.host = httpx.URL(base_url).host
        self.limiter = RateLimiter(self.host, rate)
        self.max_retries = max_retries
        self.requests = 0
        self.retries = 0

    def backoff(self, attempt: int, reason: str, retry_after: float | None = None) -> None:
        """Sleep (through the shared limiter) before retry number ``attempt``."""
        if attempt > self.max_retries:
            raise HttpError(f"{self.host}: giving up after {self.max_retries} retries ({reason})")
        if retry_after is not None and retry_after > MAX_RETRY_AFTER:
            raise HttpError(
                f"{self.host}: asked to wait {retry_after:.0f}s ({reason}); stopping here -- re-run later to continue"
            )
        delay = min(120.0, 2.0 ** (attempt - 1)) * (0.5 + random.random())
        if retry_after is not None:
            delay = max(delay, retry_after)
        self.retries += 1
        log.warning("%s: %s -- retry %d/%d in %.1fs", self.host, reason, attempt, self.max_retries, delay)
        self.limiter.penalize(delay)

    def get(self, path: str, params: dict[str, Any] | None = None) -> httpx.Response:
        attempt = 0
        while True:
            self.limiter.wait()
            self.requests += 1
            try:
                response = self.client.get(path, params=params)
            except httpx.TransportError as exc:
                attempt += 1
                self.backoff(attempt, f"{type(exc).__name__}: {exc}")
                continue
            status = response.status_code
            if status == 200:
                self.limiter.speed_up()
                return response
            if status in (401, 403, 451):
                raise AccessDenied(
                    f"{self.host} answered HTTP {status} for {response.request.url.path}: "
                    f"{response.text[:200]!r}. This is an access restriction; not retrying."
                )
            if status == 429 or status >= 500:
                attempt += 1
                if status == 429:
                    self.limiter.slow_down()
                detail = " ".join(response.text[:120].split())
                self.backoff(attempt, f"HTTP {status} {detail!r}", _retry_after_seconds(response))
                continue
            raise HttpError(f"{self.host} answered HTTP {status} for {response.request.url}: {response.text[:300]!r}")

    def close(self) -> None:
        self.client.close()


class Stopper:
    """Turns SIGINT / SIGTERM and an optional time budget into a clean stop."""

    def __init__(self, max_minutes: float | None = None) -> None:
        self._deadline = time.monotonic() + max_minutes * 60 if max_minutes else None
        self._signalled = False
        for signum in (signal.SIGINT, signal.SIGTERM):
            # Not possible outside the main thread; the time budget still works.
            with contextlib.suppress(ValueError, OSError):
                signal.signal(signum, self._handle)

    def _handle(self, signum: int, _frame: Any) -> None:
        log.warning("received signal %d: finishing the current request, then saving and stopping", signum)
        self._signalled = True

    @property
    def stop(self) -> bool:
        return self._signalled or (self._deadline is not None and time.monotonic() >= self._deadline)


# --------------------------------------------------------------------------- #
# Time and parquet helpers
# --------------------------------------------------------------------------- #


def parse_time(text: str) -> int:
    """ISO 8601 (naive values are taken as UTC) or epoch seconds -> epoch seconds."""
    try:
        return int(float(text))
    except ValueError:
        pass
    stamp = pd.Timestamp(text)
    stamp = stamp.tz_localize("UTC") if stamp.tzinfo is None else stamp.tz_convert("UTC")
    return int(stamp.timestamp())


def iso(epoch_seconds: int) -> str:
    return dt.datetime.fromtimestamp(epoch_seconds, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def utc_index(ns: np.ndarray) -> pd.DatetimeIndex:
    """Epoch nanoseconds -> ``datetime64[ns, UTC]`` (explicit unit on purpose)."""
    return pd.DatetimeIndex(np.asarray(ns, dtype="int64").astype("datetime64[ns]"), tz="UTC")


def epoch_seconds(series: pd.Series) -> np.ndarray:
    """A tz-aware timestamp column -> int64 epoch seconds."""
    return ((series - pd.Timestamp(0, tz="UTC")) // pd.Timedelta(seconds=1)).to_numpy(dtype="int64")


def day_bounds_ns(day: dt.date) -> tuple[int, int]:
    start = int(dt.datetime(day.year, day.month, day.day, tzinfo=dt.timezone.utc).timestamp()) * NS
    return start, start + SECONDS_PER_DAY * NS


def write_parquet(frame: pd.DataFrame, path: Path, metadata: dict[str, Any] | None = None) -> None:
    """Write atomically (temp file + rename) so readers never see a torn file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    table = pa.Table.from_pandas(frame, preserve_index=False)
    if metadata:
        merged = dict(table.schema.metadata or {})
        merged.update({str(k).encode(): str(v).encode() for k, v in metadata.items()})
        table = table.replace_schema_metadata(merged)
    tmp = path.with_name(path.name + ".tmp")
    pq.write_table(table, tmp, compression="zstd")
    tmp.replace(path)


def parquet_metadata(path: Path) -> dict[str, str]:
    raw = pq.read_schema(path).metadata or {}
    return {k.decode(): v.decode() for k, v in raw.items() if k != b"pandas"}


# --------------------------------------------------------------------------- #
# 1-minute candles (Coinbase, Bitstamp)
# --------------------------------------------------------------------------- #


def _empty_candles() -> pd.DataFrame:
    frame = pd.DataFrame({name: np.empty(0, dtype="float64") for name in CANDLE_COLUMNS})
    frame["ts"] = frame["ts"].astype("int64")
    return frame


def load_candles(path: Path) -> pd.DataFrame:
    """Read a candle file back into the working layout (``ts`` as epoch seconds)."""
    if not path.exists():
        return _empty_candles()
    frame = pd.read_parquet(path, columns=CANDLE_COLUMNS)
    frame["ts"] = epoch_seconds(frame["ts"])
    return frame


def save_candles(frame: pd.DataFrame, path: Path, metadata: dict[str, Any]) -> pd.DataFrame:
    frame = frame.drop_duplicates("ts", keep="last").sort_values("ts", ignore_index=True)
    out = frame[CANDLE_COLUMNS].astype({name: "float64" for name in CANDLE_COLUMNS[1:]})
    out["ts"] = utc_index(frame["ts"].to_numpy(dtype="int64") * NS)
    write_parquet(out, path, {**metadata, "written_at": iso(int(time.time()))})
    return frame


def coinbase_candle_window(http: Http, product: str, w0: int, w1: int) -> pd.DataFrame:
    """Candles whose open time lies in ``[w0, w1)``; at most 300 minutes per call.

    The API takes inclusive ``start`` / ``end`` bounds and returns rows of
    ``[time, low, high, open, close, volume]``, newest first.  Minutes without a
    trade have no candle.
    """
    params = {"granularity": MINUTE, "start": iso(w0), "end": iso(w1 - MINUTE)}
    rows = http.get(f"/products/{product}/candles", params).json()
    if not rows:
        return _empty_candles()
    data = np.asarray(rows, dtype="float64")
    frame = pd.DataFrame(
        {
            "ts": data[:, 0].astype("int64"),
            "open": data[:, 3],
            "high": data[:, 2],
            "low": data[:, 1],
            "close": data[:, 4],
            "volume": data[:, 5],
        }
    )
    return frame[(frame["ts"] >= w0) & (frame["ts"] < w1)]


def bitstamp_candle_window(http: Http, pair: str, w0: int, w1: int) -> pd.DataFrame:
    """Candles whose open time lies in ``[w0, w1)``; at most 1000 minutes per call.

    ``start`` is inclusive and the response is ascending from it, so each call
    returns the ``limit`` candles beginning at ``w0``.
    """
    limit = (w1 - w0) // MINUTE
    rows = http.get(f"/ohlc/{pair}/", {"step": MINUTE, "limit": limit, "start": w0}).json()["data"]["ohlc"]
    if not rows:
        return _empty_candles()
    frame = pd.DataFrame(
        {
            "ts": np.array([int(r["timestamp"]) for r in rows], dtype="int64"),
            "open": [float(r["open"]) for r in rows],
            "high": [float(r["high"]) for r in rows],
            "low": [float(r["low"]) for r in rows],
            "close": [float(r["close"]) for r in rows],
            "volume": [float(r["volume"]) for r in rows],
        }
    )
    return frame[(frame["ts"] >= w0) & (frame["ts"] < w1)]


def _windows_backward(start: int, end: int, span: int) -> list[tuple[int, int]]:
    """Split ``[start, end)`` into windows of ``span`` seconds, newest first."""
    out, hi = [], end
    while hi > start:
        lo = max(start, hi - span)
        out.append((lo, hi))
        hi = lo
    return out


def run_candles(
    *,
    label: str,
    out_path: Path,
    start: int,
    end: int,
    window_minutes: int,
    fetch_window: Callable[[int, int], pd.DataFrame],
    checkpoint_every: int,
    metadata: dict[str, Any],
    stopper: Stopper,
) -> int:
    """Make ``out_path`` cover ``[start, end)``, continuing from what it holds.

    The covered range on disk is always one contiguous block: a cold start
    fetches newest-first (so an interrupted run keeps the most recent period), a
    re-run first walks forward from the last stored candle to ``end`` and then
    walks further back from the first stored candle to ``start``.
    """
    have = load_candles(out_path)
    span = window_minutes * MINUTE
    if len(have):
        lo, hi = int(have["ts"].min()), int(have["ts"].max())
        log.info("%s: resuming, %d candles on disk covering %s .. %s", label, len(have), iso(lo), iso(hi))
        forward = list(reversed(_windows_backward(hi + MINUTE, end, span))) if hi + MINUTE < end else []
        windows = forward + (_windows_backward(start, lo, span) if lo > start else [])
    else:
        windows = _windows_backward(start, end, span)
    if not windows:
        log.info("%s: nothing to do, %s already covers %s .. %s", label, out_path, iso(start), iso(end))
        return 0
    log.info("%s: %d requests to make for %s .. %s", label, len(windows), iso(start), iso(end))

    pending: list[pd.DataFrame] = []
    began = time.monotonic()
    empty = 0
    for index, (w0, w1) in enumerate(windows, start=1):
        if stopper.stop:
            log.warning("%s: stopping early at window %d/%d", label, index, len(windows))
            break
        frame = fetch_window(w0, w1)
        if len(frame):
            pending.append(frame)
        else:
            empty += 1
            log.warning("%s: no candles returned for %s .. %s", label, iso(w0), iso(w1))
        if index % checkpoint_every == 0 or index == len(windows):
            have = save_candles(pd.concat([have, *pending], ignore_index=True), out_path, metadata)
            pending = []
            elapsed = time.monotonic() - began
            eta = elapsed / index * (len(windows) - index)
            log.info(
                "%s: %d/%d windows, %d candles on disk (%s .. %s), %.2f req/s, ETA %.0fs",
                label,
                index,
                len(windows),
                len(have),
                iso(int(have["ts"].min())) if len(have) else "-",
                iso(int(have["ts"].max())) if len(have) else "-",
                index / max(elapsed, 1e-9),
                eta,
            )
    if pending:
        have = save_candles(pd.concat([have, *pending], ignore_index=True), out_path, metadata)
    log.info("%s: done, %d candles in %s (%d empty windows)", label, len(have), out_path, empty)
    return 0


def cmd_coinbase_candles(args: argparse.Namespace) -> int:
    http = Http(COINBASE_API, args.rate, args.timeout)
    start, end = _candle_range(args)
    return run_candles(
        label=f"coinbase {args.product} 1m",
        out_path=Path(args.out),
        start=start,
        end=end,
        window_minutes=300,
        fetch_window=lambda w0, w1: coinbase_candle_window(http, args.product, w0, w1),
        checkpoint_every=args.checkpoint_every,
        metadata={
            "source": f"{COINBASE_API}/products/{args.product}/candles?granularity=60",
            "ts": "candle open time (UTC); minutes without a trade have no row",
            "volume": "base currency (BTC)",
        },
        stopper=Stopper(args.max_minutes),
    )


def cmd_bitstamp_candles(args: argparse.Namespace) -> int:
    http = Http(BITSTAMP_API, args.rate, args.timeout)
    start, end = _candle_range(args)
    return run_candles(
        label=f"bitstamp {args.pair} 1m",
        out_path=Path(args.out),
        start=start,
        end=end,
        window_minutes=1000,
        fetch_window=lambda w0, w1: bitstamp_candle_window(http, args.pair, w0, w1),
        checkpoint_every=args.checkpoint_every,
        metadata={
            "source": f"{BITSTAMP_API}/ohlc/{args.pair}/?step=60",
            "ts": "candle open time (UTC)",
            "volume": "base currency (BTC)",
        },
        stopper=Stopper(args.max_minutes),
    )


def _candle_range(args: argparse.Namespace) -> tuple[int, int]:
    """``[start, end)`` in epoch seconds, on minute boundaries, completed candles only."""
    start = parse_time(args.start) // MINUTE * MINUTE
    now_floor = int(time.time()) // MINUTE * MINUTE
    end = min(parse_time(args.end) // MINUTE * MINUTE, now_floor) if args.end else now_floor
    if end <= start:
        raise SystemExit(f"empty range: start {iso(start)} is not before end {iso(end)}")
    return start, end


# --------------------------------------------------------------------------- #
# Trades -> 1-second bars (Coinbase, Kraken)
# --------------------------------------------------------------------------- #


def bars_1s(day: dt.date, trades: pd.DataFrame, seed_price: float | None) -> pd.DataFrame:
    """Aggregate one UTC day of trades into a dense grid of 86,400 one-second bars.

    ``trades`` needs ``trade_id, time_ns, price, size, taker_buy``.  ``seed_price``
    is the last trade price before the day began and fills ``price_ffill`` for
    the seconds before the day's first trade.
    """
    start_ns, end_ns = day_bounds_ns(day)
    trades = trades[(trades["time_ns"] >= start_ns) & (trades["time_ns"] < end_ns)]
    order = np.lexsort((trades["trade_id"].to_numpy(), trades["time_ns"].to_numpy()))
    second = ((trades["time_ns"].to_numpy()[order] - start_ns) // NS).astype("int64")
    price = trades["price"].to_numpy(dtype="float64")[order]
    size = trades["size"].to_numpy(dtype="float64")[order]
    taker_buy = trades["taker_buy"].to_numpy(dtype=bool)[order]

    n = SECONDS_PER_DAY
    volume = np.bincount(second, weights=size, minlength=n)
    buy_volume = np.bincount(second, weights=np.where(taker_buy, size, 0.0), minlength=n)
    sell_volume = np.bincount(second, weights=np.where(taker_buy, 0.0, size), minlength=n)
    notional = np.bincount(second, weights=price * size, minlength=n)
    count = np.bincount(second, minlength=n).astype("int64")

    last = np.full(n, np.nan)
    if len(second):
        # Rows are time-ordered, so the final row of each run of equal seconds
        # is that second's last trade.
        run_end = np.flatnonzero(np.diff(second, append=second[-1] + 1) != 0)
        last[second[run_end]] = price[run_end]
    with np.errstate(invalid="ignore", divide="ignore"):
        vwap = np.where(volume > 0, notional / volume, last)
    filled = pd.Series(last).ffill().to_numpy()
    if seed_price is not None:
        filled = np.where(np.isnan(filled), float(seed_price), filled)

    return pd.DataFrame(
        {
            "ts": utc_index(start_ns + np.arange(n, dtype="int64") * NS),
            "price_last": last,
            "vwap": vwap,
            "volume": volume,
            "buy_volume": buy_volume,
            "sell_volume": sell_volume,
            "trade_count": count,
            "price_ffill": filled,
        }
    )[BAR_COLUMNS]


def concat_trades(frames: list[pd.DataFrame]) -> pd.DataFrame:
    """Concatenate trade frames; an empty list gives an empty, correctly typed frame."""
    if frames:
        return pd.concat(frames, ignore_index=True)[TRADE_COLUMNS]
    dtypes = {"trade_id": "int64", "time_ns": "int64", "price": "float64", "size": "float64", "taker_buy": "bool"}
    return pd.DataFrame({name: np.empty(0, dtype=dtype) for name, dtype in dtypes.items()})


def write_trade_day(
    out_dir: Path, day: dt.date, frames: list[pd.DataFrame], seed_price: float | None, metadata: dict[str, Any]
) -> dict[str, Any]:
    """Deduplicate a day's trades, aggregate them and write ``<day>.parquet``."""
    trades = concat_trades(frames)
    start_ns, end_ns = day_bounds_ns(day)
    trades = trades[(trades["time_ns"] >= start_ns) & (trades["time_ns"] < end_ns)]
    trades = trades.drop_duplicates("trade_id").sort_values("trade_id", ignore_index=True)
    bars = bars_1s(day, trades, seed_price)
    n = len(trades)
    first_id = int(trades["trade_id"].iloc[0]) if n else -1
    last_id = int(trades["trade_id"].iloc[-1]) if n else -1
    info = {
        "day": day.isoformat(),
        "trades": n,
        "first_trade_id": first_id,
        "last_trade_id": last_id,
        # Both venues number trades consecutively, so a non-zero value here
        # means trades are missing from the download.
        "trade_ids_missing": (last_id - first_id + 1 - n) if n else 0,
        "seconds_with_trades": int((bars["trade_count"] > 0).sum()),
        "seed_price": "" if seed_price is None else repr(float(seed_price)),
    }
    write_parquet(
        bars, out_dir / f"{day.isoformat()}.parquet", {**metadata, **info, "written_at": iso(int(time.time()))}
    )
    log.info(
        "%s: wrote %d trades in %d active seconds (ids %d..%d, %d ids missing, volume %.3f BTC, taker-buy share %.3f)",
        day,
        n,
        info["seconds_with_trades"],
        first_id,
        last_id,
        info["trade_ids_missing"],
        float(bars["volume"].sum()),
        float(bars["buy_volume"].sum() / max(bars["volume"].sum(), 1e-12)),
    )
    return info


def target_days(end_day: str | None, days: int) -> list[dt.date]:
    """The ``days`` most recent full UTC days ending at ``end_day`` (default: yesterday), newest first."""
    last = dt.date.fromisoformat(end_day) if end_day else dt.datetime.now(dt.timezone.utc).date() - dt.timedelta(days=1)
    if last >= dt.datetime.now(dt.timezone.utc).date():
        raise SystemExit(f"--end-day {last} is not a completed UTC day yet")
    return [last - dt.timedelta(days=i) for i in range(days)]


# ------------------------------- Coinbase ---------------------------------- #


def coinbase_trade_page(
    http: Http, product: str, after: int | None, limit: int = 1000
) -> tuple[list[dict], int | None]:
    """One page of trades older than cursor ``after`` (newest first) and the next cursor."""
    params: dict[str, Any] = {"limit": limit}
    if after is not None:
        params["after"] = after
    response = http.get(f"/products/{product}/trades", params)
    cursor = response.headers.get("cb-after")
    return response.json(), int(cursor) if cursor else None


def coinbase_trades_frame(rows: list[dict]) -> pd.DataFrame:
    """Raw API rows -> working layout, with the maker ``side`` flipped to the taker."""
    times = pd.to_datetime([r["time"] for r in rows], utc=True, format="ISO8601")
    return pd.DataFrame(
        {
            "trade_id": np.array([r["trade_id"] for r in rows], dtype="int64"),
            "time_ns": np.asarray(times.as_unit("ns").asi8, dtype="int64"),
            "price": np.array([float(r["price"]) for r in rows], dtype="float64"),
            "size": np.array([float(r["size"]) for r in rows], dtype="float64"),
            # API side is the MAKER side: a resting sell that got lifted is a taker BUY.
            "taker_buy": np.array([r["side"] == "sell" for r in rows], dtype=bool),
        }
    )[TRADE_COLUMNS]


def coinbase_locate_cursor(http: Http, product: str, target_ns: int) -> int | None:
    """Find an ``after`` cursor that starts a backward walk just past ``target_ns``.

    Coinbase trade ids are consecutive integers and double as the pagination
    cursor, so the id at a point in time can be bracketed with a handful of
    ``limit=1`` requests instead of paging through everything newer.  Returns a
    trade id whose time is at or after the target and that is at most one page
    above the last trade before the target, or ``None`` when the target is newer
    than the latest trade (start from the first page).
    """

    def probe(after: int | None) -> tuple[int, int] | None:
        rows, _ = coinbase_trade_page(http, product, after, limit=1)
        if not rows:
            return None
        stamp = pd.Timestamp(rows[0]["time"])
        return int(rows[0]["trade_id"]), int(stamp.as_unit("ns").value)

    hi = probe(None)
    if hi is None:
        raise HttpError(f"coinbase {product}: the trades endpoint returned no trades")
    if hi[1] < target_ns:
        return None
    # Walk back in growing strides until a trade older than the target is found.
    # ``lo`` is (id, time); time ``None`` means "no trade exists at or below this id".
    stride = max(2_000, int((hi[1] - target_ns) / NS * 15))
    lo: tuple[int, int | None] | None = None
    while lo is None:
        guess = max(hi[0] - stride, 0)
        found = probe(guess + 1) if guess >= 1 else None
        if found is None:
            lo = (guess, None)
        elif found[1] < target_ns:
            lo = found
        else:
            hi, stride = found, stride * 2
    # Narrow lo.time < target <= hi.time until both ends fit in one page.  The
    # boundary id is estimated by interpolation and probed a little above, then a
    # little below, so that an accurate estimate closes the bracket from both
    # sides in two requests; every third step is a plain bisection so that
    # bursty flow (or an exchange outage) cannot make the search crawl.
    step = 0
    while hi[0] - lo[0] > 900:
        if lo[1] is None or step % 3 == 2:
            mid = (lo[0] + hi[0]) // 2
        else:
            fraction = (target_ns - lo[1]) / max(1, hi[1] - lo[1])
            estimate = lo[0] + int(fraction * (hi[0] - lo[0]))
            mid = estimate + 400 if step % 3 == 0 else estimate - 400
        mid = min(max(mid, lo[0] + 1), hi[0] - 1)
        found = probe(mid + 1)
        if found is None or found[0] <= lo[0]:
            lo = (mid, lo[1])  # no trade ids in (lo, mid]
        elif found[1] < target_ns:
            lo = found
        else:
            hi = found
        step += 1
    return hi[0]


def _load_parts(part_dir: Path) -> pd.DataFrame | None:
    files = sorted(part_dir.glob("part-*.parquet")) if part_dir.is_dir() else []
    if not files:
        return None
    return concat_trades([pd.read_parquet(f) for f in files])


def _stage_part(part_dir: Path, frames: list[pd.DataFrame]) -> None:
    """Persist fetched-but-unfinished trades so an interrupted day can resume."""
    if not frames:
        return
    part = concat_trades(frames)
    name = f"part-{int(part['trade_id'].min())}-{int(part['trade_id'].max())}.parquet"
    write_parquet(part, part_dir / name)


def cmd_coinbase_trades(args: argparse.Namespace) -> int:
    out_dir = Path(args.out_dir)
    days = target_days(args.end_day, args.days)
    pending = [d for d in days if not (out_dir / f"{d.isoformat()}.parquet").exists()]
    log.info(
        "coinbase %s trades: %d target days %s .. %s, %d already on disk, %d to fetch",
        args.product,
        len(days),
        days[-1],
        days[0],
        len(days) - len(pending),
        len(pending),
    )
    if not pending:
        return 0
    http = Http(COINBASE_API, args.rate, args.timeout)
    stopper = Stopper(args.max_minutes)
    metadata = {
        "source": f"{COINBASE_API}/products/{args.product}/trades",
        "side_convention": COINBASE_SIDE_NOTE,
        "volume": "base currency (BTC)",
    }
    began = time.monotonic()
    pages = 0
    # After a day is finished the walk is already positioned inside the previous
    # day: (that day, cursor, rows of the boundary page that belong to it).
    positioned: tuple[dt.date, int, pd.DataFrame] | None = None

    for day in pending:
        if stopper.stop:
            break
        start_ns, end_ns = day_bounds_ns(day)
        part_dir = out_dir / "_partial" / day.isoformat()
        memory: list[pd.DataFrame] = []  # every trade of this day seen so far
        unstaged: list[pd.DataFrame] = []  # the subset not yet written to part files
        staged = _load_parts(part_dir)
        cursor: int | None
        if staged is not None:
            memory.append(staged)
            cursor = int(staged["trade_id"].min())
            log.info("%s: resuming with %d staged trades, cursor %d", day, len(staged), cursor)
        elif positioned is not None and positioned[0] == day:
            cursor = positioned[1]
            carried = positioned[2]
            carried = carried[(carried["time_ns"] >= start_ns) & (carried["time_ns"] < end_ns)]
            if len(carried):
                memory.append(carried)
                unstaged.append(carried)
        else:
            cursor = coinbase_locate_cursor(http, args.product, end_ns)
            log.info("%s: located start cursor %s for %s", day, cursor, iso(end_ns // NS))
        positioned = None

        finished = False
        while True:  # always at least one page, so even a tiny time budget makes progress
            rows, next_cursor = coinbase_trade_page(http, args.product, cursor)
            pages += 1
            if not rows:
                log.warning("%s: reached the start of the trade history", day)
                write_trade_day(out_dir, day, memory, None, metadata)
                finished = True
                break
            page = coinbase_trades_frame(rows)
            in_day = page[(page["time_ns"] >= start_ns) & (page["time_ns"] < end_ns)]
            older = page[page["time_ns"] < start_ns]
            if len(in_day):
                memory.append(in_day)
                unstaged.append(in_day)
            if len(older):
                seed_price = float(older.loc[older["trade_id"].idxmax(), "price"])
                write_trade_day(out_dir, day, memory, seed_price, metadata)
                shutil.rmtree(part_dir, ignore_errors=True)
                finished = True
                if next_cursor is not None:
                    positioned = (day - dt.timedelta(days=1), next_cursor, older)
                break
            if next_cursor is None:
                log.warning("%s: no CB-AFTER cursor returned; cannot page further", day)
                break
            cursor = next_cursor
            if len(unstaged) >= args.stage_pages:
                _stage_part(part_dir, unstaged)
                unstaged = []
            if pages % args.log_every == 0:
                oldest_ns = int(page["time_ns"].min())
                share = min(1.0, max(0.0, (end_ns - oldest_ns) / (SECONDS_PER_DAY * NS)))
                elapsed = time.monotonic() - began
                log.info(
                    "%s: %5.1f%% of the day, at %s, %d trades buffered, %d pages total (%.2f req/s, %d retries)",
                    day,
                    100 * share,
                    iso(oldest_ns // NS),
                    sum(len(f) for f in memory),
                    pages,
                    http.requests / max(elapsed, 1e-9),
                    http.retries,
                )
            if stopper.stop:
                break
        if not finished:
            _stage_part(part_dir, unstaged)
            log.warning("%s: stopped before the day was complete; staged trades kept in %s", day, part_dir)
            break

    done = [d for d in days if (out_dir / f"{d.isoformat()}.parquet").exists()]
    log.info(
        "coinbase %s trades: %d of %d target days on disk (%s), %d requests this run",
        args.product,
        len(done),
        len(days),
        f"{done[-1]} .. {done[0]}" if done else "none",
        http.requests,
    )
    return 0


# -------------------------------- Kraken ----------------------------------- #


def kraken_trades_page(http: Http, pair: str, since_ns: int) -> tuple[list[list], int]:
    """Up to 1000 trades at or after ``since_ns`` (oldest first) and the ``last`` cursor.

    Kraken reports throttling inside a 200 response (``EGeneral:Too many
    requests``, ``EAPI:Rate limit exceeded``, ``EService: Throttled: <time>``),
    so that is retried here.  ``last`` is passed back unchanged as the next
    ``since``; the next page then repeats at least the last trade, which the
    caller drops by trade id.
    """
    attempt = 0
    while True:
        payload = http.get("/Trades", {"pair": pair, "since": str(since_ns), "count": 1000}).json()
        errors = payload.get("error") or []
        if not errors:
            result = payload["result"]
            rows = next((v for k, v in result.items() if k != "last"), [])
            return rows, int(result["last"])
        text = "; ".join(errors)
        lowered = text.lower()
        if any(word in lowered for word in ("too many requests", "rate limit", "throttled", "unavailable", "busy")):
            wait = 5.0
            if "throttled:" in lowered:  # "EService: Throttled: <unix timestamp to retry after>"
                with contextlib.suppress(ValueError):
                    wait = max(wait, float(lowered.rsplit("throttled:", 1)[1].split(";")[0]) - time.time())
            attempt += 1
            http.limiter.slow_down()
            http.backoff(attempt, f"API error {text}", retry_after=wait)
            continue
        raise HttpError(f"kraken answered an error for pair {pair}: {text}")


def kraken_trades_frame(rows: list[list]) -> pd.DataFrame:
    """Raw ``[price, volume, time, b/s, m/l, misc, trade_id]`` rows -> working layout."""
    return pd.DataFrame(
        {
            "trade_id": np.array([r[6] for r in rows], dtype="int64"),
            "time_ns": np.round(np.array([r[2] for r in rows], dtype="float64") * NS).astype("int64"),
            "price": np.array([float(r[0]) for r in rows], dtype="float64"),
            "size": np.array([float(r[1]) for r in rows], dtype="float64"),
            # API flag is already the TAKER side.
            "taker_buy": np.array([r[3] == "b" for r in rows], dtype=bool),
        }
    )[TRADE_COLUMNS]


def cmd_kraken_trades(args: argparse.Namespace) -> int:
    out_dir = Path(args.out_dir)
    days = target_days(args.end_day, args.days)
    pending = [d for d in days if not (out_dir / f"{d.isoformat()}.parquet").exists()]
    log.info(
        "kraken %s trades: %d target days %s .. %s, %d already on disk, %d to fetch",
        args.pair,
        len(days),
        days[-1],
        days[0],
        len(days) - len(pending),
        len(pending),
    )
    if not pending:
        return 0
    http = Http(KRAKEN_API, args.rate, args.timeout)
    stopper = Stopper(args.max_minutes)
    metadata = {
        "source": f"{KRAKEN_API}/Trades?pair={args.pair}",
        "side_convention": KRAKEN_SIDE_NOTE,
        "volume": "base currency (BTC)",
    }
    began = time.monotonic()
    lookback_ns = args.seed_lookback_seconds * NS

    for day in pending:
        if stopper.stop:
            break
        start_ns, end_ns = day_bounds_ns(day)
        # Start a little before midnight to pick up the previous day's last
        # trade, which seeds the forward fill.
        since = start_ns - lookback_ns
        frames: list[pd.DataFrame] = []
        seed_price: float | None = None
        complete = False
        calls = 0
        while not stopper.stop:
            rows, last = kraken_trades_page(http, args.pair, since)
            calls += 1
            if not rows:
                # A finished day always ends with a page that reaches past
                # midnight, so an empty page means the listing is not available
                # right now -- never that the day is complete.
                log.warning("%s: empty page at since=%d", day, since)
                break
            page = kraken_trades_frame(rows)
            before = page[page["time_ns"] < start_ns]
            if len(before):
                seed_price = float(before.loc[before["trade_id"].idxmax(), "price"])
            frames.append(page[(page["time_ns"] >= start_ns) & (page["time_ns"] < end_ns)])
            newest_ns = int(page["time_ns"].max())
            if newest_ns >= end_ns:
                complete = True
                break
            if last <= since:
                log.warning("%s: cursor did not advance past %d; stopping this day", day, since)
                break
            since = last
            if calls % args.log_every == 0:
                elapsed = time.monotonic() - began
                log.info(
                    "%s: %5.1f%% of the day, at %s, %d trades buffered (%.2f req/s, %d retries)",
                    day,
                    100 * min(1.0, max(0.0, (newest_ns - start_ns) / (SECONDS_PER_DAY * NS))),
                    iso(newest_ns // NS),
                    sum(len(f) for f in frames),
                    http.requests / max(elapsed, 1e-9),
                    http.retries,
                )
        if not complete:
            log.warning("%s: stopped before the day was complete; it will be refetched on the next run", day)
            break
        if seed_price is None:
            log.warning(
                "%s: no trade in the %ds before midnight; leading price_ffill stays NaN",
                day,
                args.seed_lookback_seconds,
            )
        write_trade_day(out_dir, day, frames, seed_price, metadata)

    done = [d for d in days if (out_dir / f"{d.isoformat()}.parquet").exists()]
    log.info(
        "kraken %s trades: %d of %d target days on disk (%s), %d requests this run",
        args.pair,
        len(done),
        len(days),
        f"{done[-1]} .. {done[0]}" if done else "none",
        http.requests,
    )
    return 0


# --------------------------------------------------------------------------- #
# Offline sanity statistics
# --------------------------------------------------------------------------- #


def _grid_gaps(seconds: np.ndarray, step: int, top: int = 5) -> dict[str, Any]:
    """Missing grid points between the first and last timestamp of a series.

    ``largest_gaps`` lists the ``top`` longest holes as "<first missing stamp> x <points>".
    """
    if len(seconds) < 2:
        return {"missing": 0, "gaps": 0, "largest_gaps": []}
    ordered = np.sort(seconds)
    holes = np.diff(ordered) // step - 1
    where = np.flatnonzero(holes > 0)
    worst = where[np.argsort(-holes[where], kind="stable")][:top]
    return {
        "missing": int(holes[where].sum()),
        "gaps": int(len(where)),
        "largest_gaps": [f"{iso(int(ordered[i] + step))} x {int(holes[i])}" for i in worst],
    }


def _longest_quiet_run(bars: pd.DataFrame) -> str:
    """The longest stretch of consecutive seconds without a trade, as "<start> x <seconds>"."""
    quiet = (bars["trade_count"].to_numpy() == 0).astype("int8")
    edges = np.flatnonzero(np.diff(np.concatenate(([0], quiet, [0]))))
    starts, lengths = edges[::2], edges[1::2] - edges[::2]
    if not len(lengths):
        return "none"
    longest = int(np.argmax(lengths))
    return f"{iso(int(epoch_seconds(bars['ts'].iloc[[starts[longest]]])[0]))} x {int(lengths[longest])}"


def _abs_diff_summary(a: pd.Series, b: pd.Series) -> dict[str, Any]:
    """Summary of ``a - b`` for two aligned price series (USD and basis points)."""
    diff = (a - b).dropna()
    if diff.empty:
        return {"n": 0}
    mid = (a + b).loc[diff.index] / 2
    bps = diff / mid * 1e4
    return {
        "n": int(len(diff)),
        "mean_abs_usd": round(float(diff.abs().mean()), 4),
        "median_abs_usd": round(float(diff.abs().median()), 4),
        "p99_abs_usd": round(float(diff.abs().quantile(0.99)), 4),
        "max_abs_usd": round(float(diff.abs().max()), 4),
        "mean_signed_usd": round(float(diff.mean()), 4),
        "mean_abs_bps": round(float(bps.abs().mean()), 4),
        "p99_abs_bps": round(float(bps.abs().quantile(0.99)), 4),
    }


def candle_file_stats(path: Path) -> tuple[dict[str, Any], pd.DataFrame | None]:
    if not path.exists():
        return {"path": str(path), "exists": False}, None
    frame = pd.read_parquet(path)
    seconds = epoch_seconds(frame["ts"])
    ohlc = frame[["open", "high", "low", "close"]]
    stats = {
        "path": str(path),
        "rows": int(len(frame)),
        "first": iso(int(seconds.min())),
        "last": iso(int(seconds.max())),
        "ts_dtype": str(frame["ts"].dtype),
        "duplicates": int(frame["ts"].duplicated().sum()),
        "sorted": bool(frame["ts"].is_monotonic_increasing),
        **{f"{k}_minutes": v for k, v in _grid_gaps(seconds, MINUTE).items()},
        "nan_values": int(frame[CANDLE_COLUMNS[1:]].isna().sum().sum()),
        "zero_volume_rows": int((frame["volume"] == 0).sum()),
        "ohlc_inconsistent_rows": int(
            ((frame["high"] < ohlc.max(axis=1)) | (frame["low"] > ohlc.min(axis=1)) | (ohlc <= 0).any(axis=1)).sum()
        ),
        "close_min": float(frame["close"].min()),
        "close_max": float(frame["close"].max()),
    }
    return stats, frame.set_index("ts")


def bar_dir_stats(directory: Path) -> tuple[dict[str, Any], pd.DataFrame | None]:
    files = sorted(directory.glob("????-??-??.parquet")) if directory.is_dir() else []
    if not files:
        return {"path": str(directory), "exists": False}, None
    frames, per_day, ids_missing = [], [], 0
    for file in files:
        frame = pd.read_parquet(file)
        meta = parquet_metadata(file)
        ids_missing += int(meta.get("trade_ids_missing", 0) or 0)
        frames.append(frame)
        per_day.append(
            {
                "day": file.stem,
                "rows": int(len(frame)),
                "trades": int(frame["trade_count"].sum()),
                "empty_seconds": int((frame["trade_count"] == 0).sum()),
                "volume_btc": round(float(frame["volume"].sum()), 3),
                "taker_buy_share": round(float(frame["buy_volume"].sum() / max(frame["volume"].sum(), 1e-12)), 4),
                "ffill_nan": int(frame["price_ffill"].isna().sum()),
                "trade_ids_missing": int(meta.get("trade_ids_missing", 0) or 0),
            }
        )
    bars = pd.concat(frames, ignore_index=True)
    seconds = epoch_seconds(bars["ts"])
    have_days = [dt.date.fromisoformat(f.stem) for f in files]
    expected_days = (have_days[-1] - have_days[0]).days + 1
    traded = bars[bars["trade_count"] > 0]
    # Order-flow check of the taker-side normalisation: net taker buying in a
    # second should go with the price ticking up from the previous traded second.
    move = np.sign(traded["price_last"].diff())
    flow = np.sign(traded["buy_volume"] - traded["sell_volume"])
    decided = (move != 0) & (flow != 0) & move.notna()
    stats = {
        "path": str(directory),
        "files": len(files),
        "days": f"{files[0].stem} .. {files[-1].stem}",
        "missing_days_inside_range": expected_days - len(files),
        "rows": int(len(bars)),
        "first": iso(int(seconds.min())),
        "last": iso(int(seconds.max())),
        "ts_dtype": str(bars["ts"].dtype),
        "days_not_86400_rows": int(sum(d["rows"] != SECONDS_PER_DAY for d in per_day)),
        "missing_seconds_in_grid": _grid_gaps(seconds, 1)["missing"] - (expected_days - len(files)) * SECONDS_PER_DAY,
        "trades": int(bars["trade_count"].sum()),
        "seconds_without_trade": int((bars["trade_count"] == 0).sum()),
        "seconds_without_trade_share": round(float((bars["trade_count"] == 0).mean()), 4),
        "longest_run_without_trade": _longest_quiet_run(bars),
        "price_ffill_nan": int(bars["price_ffill"].isna().sum()),
        "trade_ids_missing": ids_missing,
        "volume_identity_max_error": float((bars["volume"] - bars["buy_volume"] - bars["sell_volume"]).abs().max()),
        "taker_buy_share": round(float(bars["buy_volume"].sum() / max(bars["volume"].sum(), 1e-12)), 4),
        "flow_matches_price_move_share": round(float((move[decided] == flow[decided]).mean()), 4)
        if decided.any()
        else None,
        "per_day": per_day,
    }
    return stats, bars.set_index("ts")


def reconcile_bars_with_candles(bars: pd.DataFrame, candles: pd.DataFrame) -> dict[str, Any]:
    """Rebuild 1-minute candles from 1-second bars and compare with the exchange's own."""
    traded = bars[bars["trade_count"] > 0]
    minute = traded.index.floor("min")
    rebuilt = pd.DataFrame(
        {"close": traded["price_last"].groupby(minute).last(), "volume": traded["volume"].groupby(minute).sum()}
    )
    covered = candles[candles.index.floor("D").isin(bars.index.floor("D").unique())]
    joined = rebuilt.join(covered[["close", "volume"]], how="outer", lsuffix="_bars", rsuffix="_candle")
    both = joined.dropna()
    if both.empty:
        return {"minutes_compared": 0}
    return {
        "minutes_compared": int(len(both)),
        "minutes_only_in_bars": int(joined["close_candle"].isna().sum()),
        "minutes_only_in_candles": int(joined["close_bars"].isna().sum()),
        "close_exact_match_share": round(float((both["close_bars"] - both["close_candle"]).abs().lt(0.005).mean()), 5),
        "close_mean_abs_diff_usd": round(float((both["close_bars"] - both["close_candle"]).abs().mean()), 5),
        "volume_total_ratio_bars_over_candles": round(
            float(both["volume_bars"].sum() / both["volume_candle"].sum()), 6
        ),
        "volume_match_share_1e-6": round(float((both["volume_bars"] - both["volume_candle"]).abs().lt(1e-6).mean()), 5),
    }


def cmd_stats(args: argparse.Namespace) -> int:
    root = Path(args.data_dir)
    report: dict[str, Any] = {}
    cb_stats, cb = candle_file_stats(root / "coinbase_btcusd_1m.parquet")
    bs_stats, bs = candle_file_stats(root / "bitstamp_btcusd_1m.parquet")
    report["coinbase_btcusd_1m"], report["bitstamp_btcusd_1m"] = cb_stats, bs_stats
    if cb is not None and bs is not None:
        both = cb[["close"]].join(bs[["close"]], how="inner", lsuffix="_cb", rsuffix="_bs")
        summary = _abs_diff_summary(both["close_cb"], both["close_bs"])
        returns = np.log(both).diff().dropna()
        summary["minutes_only_coinbase"] = int(len(cb.index.difference(bs.index)))
        summary["minutes_only_bitstamp"] = int(len(bs.index.difference(cb.index)))
        summary["corr_1m_log_returns"] = round(float(returns["close_cb"].corr(returns["close_bs"])), 4)
        report["coinbase_vs_bitstamp_1m_close"] = summary

    cb1_stats, cb1 = bar_dir_stats(root / "coinbase_btcusd_1s")
    kr1_stats, kr1 = bar_dir_stats(root / "kraken_xbtusd_1s")
    report["coinbase_btcusd_1s"], report["kraken_xbtusd_1s"] = cb1_stats, kr1_stats
    if cb1 is not None and cb is not None:
        report["coinbase_1s_bars_vs_coinbase_1m_candles"] = reconcile_bars_with_candles(cb1, cb)
    if cb1 is not None and kr1 is not None:
        both = cb1[["price_last", "price_ffill"]].join(
            kr1[["price_last", "price_ffill"]], how="inner", lsuffix="_cb", rsuffix="_kr"
        )
        days = [stamp.date().isoformat() for stamp in both.index.floor("D").unique().sort_values()]
        report["coinbase_vs_kraken_1s"] = {
            "common_days": f"{days[0]} .. {days[-1]} ({len(days)} days)" if days else "none",
            "forward_filled_price": _abs_diff_summary(both["price_ffill_cb"], both["price_ffill_kr"]),
            "seconds_where_both_traded": _abs_diff_summary(both["price_last_cb"], both["price_last_kr"]),
        }

    for name, section in report.items():
        print(f"\n== {name}")
        for key, value in section.items():
            if key == "per_day":
                print("  per_day:")
                for row in value:
                    print("    " + "  ".join(f"{k}={v}" for k, v in row.items()))
            elif isinstance(value, dict):
                print(f"  {key}: " + "  ".join(f"{k}={v}" for k, v in value.items()))
            else:
                print(f"  {key}: {value}")
    if args.json_out:
        Path(args.json_out).write_text(json.dumps(report, indent=2) + "\n")
        print(f"\nwrote {args.json_out}")
    return 0


# --------------------------------------------------------------------------- #
# Command line
# --------------------------------------------------------------------------- #


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Download Bitcoin spot history from public exchange APIs (see the module docstring).",
        formatter_class=argparse.ArgumentDefaultsHelpFormatter,
    )
    parser.add_argument("-v", "--verbose", action="store_true", help="also log every HTTP request")
    sub = parser.add_subparsers(dest="command", required=True)

    def command(name: str, summary: str, func: Callable[[argparse.Namespace], int]) -> argparse.ArgumentParser:
        p = sub.add_parser(
            name, help=summary, description=summary, formatter_class=argparse.ArgumentDefaultsHelpFormatter
        )
        p.set_defaults(func=func)
        return p

    def common(p: argparse.ArgumentParser, rate: float) -> None:
        p.add_argument(
            "--rate", type=float, default=rate, help="max requests per second to this host (shared between processes)"
        )
        p.add_argument("--timeout", type=float, default=30.0, help="HTTP timeout in seconds")
        p.add_argument(
            "--max-minutes", type=float, default=None, help="stop cleanly after this many minutes (re-run to continue)"
        )

    def candles(p: argparse.ArgumentParser, out: Path) -> None:
        p.add_argument("--start", default=DEFAULT_START, help="first candle open time (ISO 8601 or epoch seconds, UTC)")
        p.add_argument(
            "--end", default=None, help="exclusive end (default: now; the unfinished minute is never stored)"
        )
        p.add_argument("--out", default=str(out), help="output parquet file")
        p.add_argument("--checkpoint-every", type=int, default=40, help="rewrite the output file every N requests")

    def trades(p: argparse.ArgumentParser, out: Path) -> None:
        p.add_argument("--days", type=int, default=21, help="number of full UTC days to fetch, most recent first")
        p.add_argument("--end-day", default=None, help="most recent day to fetch, YYYY-MM-DD (default: yesterday, UTC)")
        p.add_argument("--out-dir", default=str(out), help="output directory, one parquet per UTC day")
        p.add_argument("--log-every", type=int, default=100, help="log progress every N requests")

    p = command("coinbase-candles", "Coinbase Exchange 1-minute candles", cmd_coinbase_candles)
    p.add_argument("--product", default="BTC-USD")
    candles(p, DATA_DIR / "coinbase_btcusd_1m.parquet")
    common(p, 2.8)

    p = command("bitstamp-candles", "Bitstamp 1-minute OHLC", cmd_bitstamp_candles)
    p.add_argument("--pair", default="btcusd")
    candles(p, DATA_DIR / "bitstamp_btcusd_1m.parquet")
    common(p, 2.0)

    p = command("coinbase-trades", "Coinbase Exchange trades -> 1-second bars per UTC day", cmd_coinbase_trades)
    p.add_argument("--product", default="BTC-USD")
    trades(p, DATA_DIR / "coinbase_btcusd_1s")
    p.add_argument(
        "--stage-pages", type=int, default=100, help="stage raw trades to disk every N pages so a day can resume"
    )
    common(p, 2.8)

    p = command("kraken-trades", "Kraken trades -> 1-second bars per UTC day", cmd_kraken_trades)
    p.add_argument("--pair", default="XBTUSD")
    trades(p, DATA_DIR / "kraken_xbtusd_1s")
    p.add_argument(
        "--seed-lookback-seconds",
        type=int,
        default=600,
        help="how far before midnight to look for the forward-fill seed",
    )
    common(p, 1.0)  # Kraken's guidance for bulk Trades collection is 1-2 seconds between calls

    p = command("stats", "offline sanity statistics for the files on disk", cmd_stats)
    p.add_argument("--data-dir", default=str(DATA_DIR), help="directory holding the spot dataset")
    p.add_argument("--json-out", default=None, help="also write the report as JSON to this path")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(message)s",
        datefmt="%Y-%m-%dT%H:%M:%SZ",
        stream=sys.stderr,
    )
    logging.Formatter.converter = time.gmtime
    logging.getLogger("httpx").setLevel(logging.INFO if args.verbose else logging.WARNING)
    try:
        return args.func(args)
    except AccessDenied as exc:
        log.error("access restricted, stopping without retrying: %s", exc)
        return 2
    except HttpError as exc:
        log.error("%s", exc)
        return 1


if __name__ == "__main__":
    sys.exit(main())
