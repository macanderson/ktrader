#!/usr/bin/env python3
"""Download the history of Kalshi's 15-minute Bitcoin up/down markets (series ``KXBTC15M``).

What is fetched
===============
Every ``KXBTC15M`` market asks "will the 60-second average of CF Benchmarks' BRTI just
before the close be at least the 60-second average just before the open?".  One market
opens every 15 minutes, so there are 96 per day.  This script builds two tables from
Kalshi's **public, unauthenticated** REST API (``https://api.elections.kalshi.com/trade-api/v2``,
documented at https://docs.kalshi.com):

``<out-dir>/kxbtc15m_markets.parquet`` - one row per settled market
    ticker, event_ticker, series_ticker, status, result (yes/no), strike_type, strike and
    strike_source (cleaned price to beat, see below), floor_strike (the price to beat as
    reported), cap_strike, expiration_value (the settled BRTI average), settlement_value,
    last_price, volume, open_interest, open_time, close_time, expected_expiration_time,
    latest_expiration_time, settlement_ts, created_time, updated_time, can_close_early,
    settlement_timer_seconds, price_level_structure, yes_sub_title, strike_from_subtitle,
    rules_primary and ``source`` (which listing served the row).

``<out-dir>/kxbtc15m_candles_1m.parquet`` - one row per market per minute
    ticker, end_period_ts (inclusive end of the minute), yes_bid_{open,high,low,close},
    yes_ask_{open,high,low,close}, price_{open,high,low,close,mean,previous} (traded YES
    price, NaN in minutes without a trade), volume and open_interest (contracts).

Timestamps are timezone-aware ``datetime64[ns, UTC]``; prices are dollars (0-1) and sizes are
contracts, both ``float64``.  A summary of sanity statistics is printed at the end of every
run and saved to ``<out-dir>/kxbtc15m_summary.json``.

Where it comes from
===================
Kalshi splits its data into a *live* tier and a *historical* archive.
``GET /historical/cutoff`` publishes the boundary (``market_settled_ts``):

=====================  ==========================================  ===========================================
data                   settled on/after the cutoff (live)          settled before the cutoff (archive)
=====================  ==========================================  ===========================================
market list            ``GET /markets?series_ticker=&status=settled``  ``GET /historical/markets?series_ticker=``
1-minute candlesticks  ``GET /markets/candlesticks`` (batch)       ``GET /historical/markets/{ticker}/candlesticks``
=====================  ==========================================  ===========================================

Both listings are cursor-paginated, 1000 markets per page, newest first.  The batch
candlestick endpoint takes up to 100 tickers but caps ``tickers x minutes-in-range`` at
10,000 periods, which works out to 25 consecutive 15-minute markets per request.  The
archive has no batch endpoint, so archived markets cost one request each; that is why a
full backfill is slow (about 2 markets per second, i.e. roughly four hours for a year of
history) and why this script downloads newest-first and can be resumed.

Things worth knowing about the data
===================================
* A market normally has 16 candles: 15 inside its life (``open_time`` < end_period_ts <=
  ``close_time``) plus one for the minute after the close, where the book has been cleared
  (bid 0 / ask 1) and ``open_interest`` holds the final value.  Filter with
  ``end_period_ts <= close_time`` when you only want tradable minutes.
* The two tiers use different field names (``close_dollars`` / ``volume_fp`` in the live
  tier, ``close`` / ``volume`` in the archive).  Both are normalised to the columns above.
* Archived market rows report ``open_interest`` as 0; use the last candle instead.
* ``floor_strike`` is missing on some early markets and a couple of rows carry a value
  that is off by a factor of 10,000.  The strike can still be read from ``yes_sub_title``
  ("Price to beat: $86,360.79", parsed into ``strike_from_subtitle``) or taken from the
  previous window's ``expiration_value``; the ``strike`` column applies that repair and
  ``strike_source`` says where each value came from.  ``expiration_value`` itself is empty
  on markets from the first weeks of the product; ``result`` is always present.
* Records are copied to the archive before they leave the live tier, so the two listings
  overlap for a while.  Rows are de-duplicated by ticker and the live row wins.
* Tickers encode the close time in US Eastern time (``KXBTC15M-26DEC271445-45`` closes at
  14:45 ET); the hour repeated at the end of daylight saving time carries an ``EST`` tag
  (``KXBTC15M-26NOV010100EST-00``).  Always join on ``open_time`` / ``close_time`` (UTC)
  rather than parsing tickers.
* The series is not gap-free: the first week traded limited hours and there is a weekly
  maintenance window on Thursdays (no markets closing 08:15-10:00 UTC).

Politeness and resuming
=======================
Requests are sent one at a time and paced to ``--rps`` requests per second (default 2, hard
cap 3).  HTTP 429 and 5xx responses are retried with exponential backoff and jitter, and a
``Retry-After`` header is honoured.  Unauthenticated callers share one token bucket per IP
address (market listings cost 100 tokens, candlestick calls 50), so expect 429s when other
clients run from the same address.  401 / 403 / 451 answers stop the run; nothing is ever
worked around.

Progress is checkpointed under ``<out-dir>/_kxbtc15m_state/`` (raw market rows, pagination
cursors, candle part files and a ledger of finished markets).  Re-running the same command
continues where the previous run stopped and also picks up newly settled markets.  Use
``--max-minutes`` to stop cleanly after a wall-clock budget; the parquet files are always
rebuilt from the checkpoints before the script exits, so an interrupted run still leaves
usable output.  Deleting the state directory forces a full re-download.

Usage
=====
::

    uv run --with httpx --with pandas --with pyarrow python research/fetch/kalshi_15m.py
    uv run ... kalshi_15m.py --days 180              # candles for the last 180 days only
    uv run ... kalshi_15m.py --max-minutes 60        # stop cleanly after an hour, resume later
    uv run ... kalshi_15m.py --skip-candles          # market table only
    uv run ... kalshi_15m.py --stats-only            # recompute the summary from disk

Dependencies: Python 3.10+, httpx, pandas, pyarrow (plus the standard library).
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import logging
import math
import os
import random
import signal
import sys
import time
from collections.abc import Callable
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Any

import httpx
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq

DEFAULT_BASE_URL = "https://api.elections.kalshi.com/trade-api/v2"
DEFAULT_SERIES = "KXBTC15M"
USER_AGENT = "research-fetch/1.0 (python-httpx)"

MAX_RPS = 3.0  # hard ceiling on the request rate, whatever --rps says
PAGE_LIMIT = 1000  # maximum page size of the market listings
BATCH_MAX_TICKERS = 100  # documented cap of GET /markets/candlesticks
BATCH_MAX_PERIODS = 10_000  # documented cap: tickers x minutes in the requested range
POST_CLOSE_PAD_S = 60  # also keep the candle for the minute after the close
FRESH_GRACE_S = 180  # leave markets that closed moments ago to the next run (candles lag a little)
ACCESS_DENIED = (401, 403, 451)

# Raw market fields kept in the checkpoint (everything the parquet schema is built from).
MARKET_FIELDS = (
    "ticker",
    "event_ticker",
    "market_type",
    "status",
    "result",
    "strike_type",
    "floor_strike",
    "cap_strike",
    "expiration_value",
    "settlement_value_dollars",
    "last_price_dollars",
    "volume_fp",
    "open_interest_fp",
    "open_time",
    "close_time",
    "expected_expiration_time",
    "latest_expiration_time",
    "settlement_ts",
    "created_time",
    "updated_time",
    "can_close_early",
    "settlement_timer_seconds",
    "price_level_structure",
    "yes_sub_title",
    "rules_primary",
)

CANDLE_COLUMNS = (
    "ticker",
    "end_period_ts",
    "yes_bid_open",
    "yes_bid_high",
    "yes_bid_low",
    "yes_bid_close",
    "yes_ask_open",
    "yes_ask_high",
    "yes_ask_low",
    "yes_ask_close",
    "price_open",
    "price_high",
    "price_low",
    "price_close",
    "price_mean",
    "price_previous",
    "volume",
    "open_interest",
)

log = logging.getLogger("kalshi_15m")


# --------------------------------------------------------------------------------------
# HTTP client: pacing, retries, backoff
# --------------------------------------------------------------------------------------


class AccessDenied(RuntimeError):
    """The host answered 401 / 403 / 451.  The run stops; access controls are never bypassed."""


class Interrupted(RuntimeError):
    """A stop was requested (signal or time budget) while a request was being retried."""


class ApiError(RuntimeError):
    """A non-retryable HTTP error (or a retryable one that kept failing)."""

    def __init__(self, status: int, url: str, body: str) -> None:
        super().__init__(f"HTTP {status} for {url}: {body[:300]}")
        self.status = status
        self.body = body


class KalshiClient:
    """Sequential JSON-over-HTTPS client that paces requests and backs off on 429 / 5xx."""

    def __init__(
        self,
        base_url: str,
        rps: float,
        *,
        timeout: float = 30.0,
        max_retries: int = 8,
        backoff_base: float = 1.0,
        backoff_max: float = 30.0,
        rate_limit_patience: float = 900.0,
        should_stop: Callable[[], bool] | None = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.min_interval = 1.0 / min(max(rps, 0.05), MAX_RPS)
        self.max_retries = max_retries
        self.backoff_base = backoff_base
        self.backoff_max = backoff_max
        self.rate_limit_patience = rate_limit_patience
        self.should_stop = should_stop or (lambda: False)
        self._http = httpx.Client(
            timeout=timeout,
            headers={"Accept": "application/json", "User-Agent": USER_AGENT},
        )
        self._next_slot = 0.0
        self.requests = 0
        self.ok = 0
        self.rate_limited = 0
        self.server_errors = 0
        self.costs: dict[str, str] = {}  # endpoint label -> token cost reported by the API

    def close(self) -> None:
        self._http.close()

    def _pace(self) -> None:
        """Sleep until the next request slot (slots are ``min_interval`` apart)."""
        now = time.monotonic()
        if now < self._next_slot:
            time.sleep(self._next_slot - now)
            now = time.monotonic()
        self._next_slot = now + self.min_interval

    def _backoff(self, attempt: int, retry_after: float | None) -> float:
        delay = min(self.backoff_max, self.backoff_base * (2.0 ** min(attempt, 30)))
        delay *= random.uniform(0.75, 1.25)  # jitter, so parallel clients do not synchronise
        if retry_after is not None:
            delay = max(delay, retry_after)
        return delay

    def _sleep_before_retry(self, delay: float) -> None:
        """Back off, but give up immediately when a stop was requested."""
        if self.should_stop():
            raise Interrupted("stop requested while retrying")
        time.sleep(delay)

    @staticmethod
    def _retry_after(response: httpx.Response) -> float | None:
        value = response.headers.get("retry-after")
        if not value:
            return None
        try:
            return max(0.0, float(value))
        except ValueError:
            pass
        try:
            when = parsedate_to_datetime(value)
            return max(0.0, (when - dt.datetime.now(dt.timezone.utc)).total_seconds())
        except (TypeError, ValueError):
            return None

    def get_json(self, path: str, params: dict[str, Any] | None = None, *, label: str = "") -> Any:
        """GET ``path`` and return the decoded JSON body.

        Retries 429 (for up to ``rate_limit_patience`` seconds) and 5xx / transport errors
        (up to ``max_retries`` times) with exponential backoff.  Raises ``AccessDenied`` on
        401 / 403 / 451, ``Interrupted`` when a stop is requested between retries and
        ``ApiError`` on any other failure.
        """
        url = f"{self.base_url}{path}"
        errors = 0  # 5xx and transport failures
        throttles = 0  # consecutive 429s
        first_throttle: float | None = None
        last_notice = time.monotonic()
        while True:
            self._pace()
            self.requests += 1
            try:
                response = self._http.get(url, params=params)
            except httpx.TransportError as exc:
                errors += 1
                if errors > self.max_retries:
                    raise ApiError(0, url, f"transport error: {exc!r}") from exc
                delay = self._backoff(errors - 1, None)
                log.warning("transport error on %s (%r); retry %d in %.1fs", path, exc, errors, delay)
                self._sleep_before_retry(delay)
                continue

            status = response.status_code
            cost = response.headers.get("x-ratelimit-cost")
            if cost and label and self.costs.get(label) != cost:
                self.costs[label] = cost
                log.info("endpoint cost: %s = %s tokens per request", label, cost)

            if status == 200:
                self.ok += 1
                return response.json()
            if status in ACCESS_DENIED:
                raise AccessDenied(f"HTTP {status} for {url}: {response.text[:300]}")
            if status == 429:
                self.rate_limited += 1
                now = time.monotonic()
                first_throttle = first_throttle or now
                if now - first_throttle > self.rate_limit_patience:
                    raise ApiError(status, url, "rate limited for too long; giving up for now")
                delay = self._backoff(throttles, self._retry_after(response))
                throttles += 1
                log.debug(
                    "429 on %s (tokens left %s, cost %s); attempt %d, sleeping %.1fs",
                    path, response.headers.get("x-ratelimit-remaining"), cost, throttles, delay,
                )
                if now - last_notice > 60:
                    last_notice = now
                    log.info(
                        "still rate limited on %s: %d attempts over %.0fs (request costs %s tokens, %s in the bucket)",
                        label or path, throttles, now - first_throttle, cost, response.headers.get("x-ratelimit-remaining"),
                    )
                self._sleep_before_retry(delay)
                continue
            if 500 <= status < 600:
                self.server_errors += 1
                errors += 1
                if errors > self.max_retries:
                    raise ApiError(status, url, response.text)
                delay = self._backoff(errors - 1, self._retry_after(response))
                log.warning("HTTP %d on %s; retry %d in %.1fs", status, path, errors, delay)
                self._sleep_before_retry(delay)
                continue
            raise ApiError(status, url, response.text)


# --------------------------------------------------------------------------------------
# Small helpers
# --------------------------------------------------------------------------------------


def parse_ts(value: str | None) -> float:
    """ISO-8601 string -> Unix seconds (NaN when missing)."""
    if not value:
        return math.nan
    return dt.datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()


def to_utc_ns(values: Any) -> pd.Series:
    """ISO-8601 strings -> tz-aware ``datetime64[ns, UTC]`` (missing -> NaT)."""
    series = pd.to_datetime(pd.Series(values, dtype="object"), utc=True, errors="coerce", format="ISO8601")
    return series.dt.as_unit("ns")


def to_float(values: Any) -> pd.Series:
    """Fixed-point strings / numbers -> ``float64`` ('' and None -> NaN)."""
    return pd.to_numeric(pd.Series(values, dtype="object"), errors="coerce").astype("float64")


def atomic_write_parquet(frame: pd.DataFrame, path: Path) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    frame.to_parquet(tmp, engine="pyarrow", compression="zstd", index=False)
    os.replace(tmp, path)


def atomic_write_json(obj: Any, path: Path) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(obj, indent=2, sort_keys=True, default=str) + "\n")
    os.replace(tmp, path)


class Stopper:
    """True once the wall-clock budget is used up or SIGINT / SIGTERM arrived."""

    def __init__(self, max_minutes: float | None) -> None:
        self.started = time.monotonic()
        self.deadline = self.started + max_minutes * 60 if max_minutes else None
        self.signalled = False
        self.reason = ""

    def install(self) -> None:
        def handler(signum: int, _frame: Any) -> None:
            if self.signalled:  # second signal: do not wait for the clean shutdown
                raise KeyboardInterrupt
            self.signalled = True
            self.reason = f"signal {signal.Signals(signum).name}"

        signal.signal(signal.SIGINT, handler)
        signal.signal(signal.SIGTERM, handler)

    def __call__(self) -> bool:
        if self.signalled:
            return True
        if self.deadline is not None and time.monotonic() >= self.deadline:
            self.reason = "time budget (--max-minutes) used up"
            return True
        return False


class Paths:
    def __init__(self, out_dir: Path, series: str) -> None:
        stem = series.lower()
        self.out_dir = out_dir
        self.markets = out_dir / f"{stem}_markets.parquet"
        self.candles = out_dir / f"{stem}_candles_1m.parquet"
        self.summary = out_dir / f"{stem}_summary.json"
        self.state_dir = out_dir / f"_{stem}_state"
        self.state = self.state_dir / "state.json"
        self.markets_raw = self.state_dir / "markets_raw.jsonl"
        self.parts_dir = self.state_dir / "candle_parts"
        self.ledger = self.state_dir / "candles_ledger.jsonl"

    def ensure(self) -> None:
        self.parts_dir.mkdir(parents=True, exist_ok=True)


# --------------------------------------------------------------------------------------
# Stage 1: market listings
# --------------------------------------------------------------------------------------


def whole_lines(path: Path) -> list[str]:
    """The lines of a file that only grows.  A last line that a kill cut off is taken out, or the next one would be glued to it."""
    if not path.exists():
        return []
    raw = path.read_bytes()
    end = raw.rfind(b"\n") + 1
    if end < len(raw):
        os.truncate(path, end)
    return raw[:end].decode().splitlines()


class MarketStore:
    """Append-only JSONL checkpoint of slimmed market rows, de-duplicated by ticker."""

    def __init__(self, path: Path) -> None:
        self.path = path
        self.rows: dict[str, dict[str, Any]] = {}
        for line in whole_lines(path):
            if not line.strip():
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError:  # glued to a torn line by a version before `whole_lines`
                continue
            self._merge(row)

    def _merge(self, row: dict[str, Any]) -> bool:
        """Keep ``row`` unless a live-tier row for the same ticker is already stored."""
        old = self.rows.get(row["ticker"])
        if old is not None and old.get("source") == "live" and row.get("source") != "live":
            return False
        self.rows[row["ticker"]] = row
        return True

    def add(self, markets: list[dict[str, Any]], source: str) -> int:
        """Store one listing page; returns how many tickers were not known before."""
        fresh = 0
        with self.path.open("a") as handle:
            for market in markets:
                row = {key: market.get(key) for key in MARKET_FIELDS}
                row["source"] = source
                known = row["ticker"] in self.rows
                fresh += not known
                if (not known or self.rows[row["ticker"]] != row) and self._merge(row):
                    handle.write(json.dumps(row, separators=(",", ":")) + "\n")
        return fresh


def load_state(paths: Paths, series: str) -> dict[str, Any]:
    state: dict[str, Any] = {}
    if paths.state.exists():
        try:
            state = json.loads(paths.state.read_text())
        except json.JSONDecodeError:
            log.warning("state file %s is unreadable; starting the listing from scratch", paths.state)
    state.setdefault("series", series)
    tiers = state.setdefault("tiers", {})
    for tier in ("live", "historical"):
        tiers.setdefault(tier, {"cursor": "", "complete": False, "pages": 0})
    return state


LISTINGS = {
    "live": ("/markets", {"status": "settled"}),
    "historical": ("/historical/markets", {}),
}


def walk_listing(
    client: KalshiClient,
    store: MarketStore,
    state: dict[str, Any],
    paths: Paths,
    stop: Stopper,
    tier: str,
    cursor: str,
    stop_at_known: bool,
) -> None:
    """Follow one market listing from ``cursor`` ("" = newest page) towards older markets.

    Every page is checkpointed before the next one is requested.  With ``stop_at_known``
    the walk ends at the first page that holds no unknown ticker (an incremental refresh);
    without it the walk only ends when the listing does.
    """
    path, extra = LISTINGS[tier]
    params = {"series_ticker": state["series"], "limit": PAGE_LIMIT, **extra}
    info = state["tiers"][tier]
    seen: set[str] = set()
    while not stop():
        query = dict(params, cursor=cursor) if cursor else params
        data = client.get_json(path, query, label=f"{tier} market listing")
        markets = data.get("markets") or []
        fresh = store.add(markets, tier)
        next_cursor = data.get("cursor") or ""
        info["pages"] = info.get("pages", 0) + 1
        if markets:
            log.info(
                "%s listing: page of %d (%d new), close_time %s .. %s, %d markets known",
                tier, len(markets), fresh,
                markets[-1].get("close_time"), markets[0].get("close_time"), len(store.rows),
            )
        # An undecodable cursor silently returns page one again; never loop on it.
        if next_cursor and next_cursor in seen:
            log.warning("%s listing: the API returned a cursor twice; ending the walk here", tier)
        finished = not next_cursor or not markets or next_cursor in seen
        if finished:
            info.update(cursor="", complete=True)
        elif not info["complete"]:
            info["cursor"] = next_cursor  # where an interrupted first walk resumes
        atomic_write_json(state, paths.state)
        if finished or (stop_at_known and fresh == 0):
            return
        seen.add(next_cursor)
        cursor = next_cursor


def sync_markets(
    client: KalshiClient,
    store: MarketStore,
    state: dict[str, Any],
    paths: Paths,
    stop: Stopper,
    tiers: tuple[str, ...],
) -> None:
    """Bring the checkpointed list of settled markets up to date for the given tiers."""
    for tier in tiers:
        info = state["tiers"][tier]
        if info["cursor"] and not info["complete"]:
            log.info("%s listing: resuming an unfinished walk", tier)
            walk_listing(client, store, state, paths, stop, tier, info["cursor"], stop_at_known=False)
        if not stop():
            # First run: walk to the end.  Later runs: stop at the first page with nothing new, unless the run before
            # was broken off on the way there: its first pages are stored, but the ones behind them are not.
            stop_at_known = info["complete"] and not info.get("refreshing")
            info["refreshing"] = info["complete"]
            walk_listing(client, store, state, paths, stop, tier, "", stop_at_known=stop_at_known)
        if not stop():
            info["refreshing"] = False
            info["listed_at"] = dt.datetime.now(dt.timezone.utc).isoformat()
            atomic_write_json(state, paths.state)


def build_markets_frame(store: MarketStore, series: str) -> pd.DataFrame:
    raw = pd.DataFrame(list(store.rows.values()), columns=[*MARKET_FIELDS, "source"])
    if raw.empty:
        return raw
    strike_text = raw["yes_sub_title"].astype("string").str.extract(r"\$\s*([0-9][0-9,]*(?:\.[0-9]+)?)", expand=False)
    frame = pd.DataFrame(
        {
            "ticker": raw["ticker"].astype("string"),
            "event_ticker": raw["event_ticker"].astype("string"),
            "series_ticker": pd.Series(series, index=raw.index, dtype="string"),
            "status": raw["status"].astype("string"),
            "result": raw["result"].astype("string"),
            "strike_type": raw["strike_type"].astype("string"),
            "floor_strike": to_float(raw["floor_strike"]),
            "cap_strike": to_float(raw["cap_strike"]),
            "expiration_value": to_float(raw["expiration_value"]),
            "settlement_value": to_float(raw["settlement_value_dollars"]),
            "last_price": to_float(raw["last_price_dollars"]),
            "volume": to_float(raw["volume_fp"]),
            "open_interest": to_float(raw["open_interest_fp"]),
            "open_time": to_utc_ns(raw["open_time"]),
            "close_time": to_utc_ns(raw["close_time"]),
            "expected_expiration_time": to_utc_ns(raw["expected_expiration_time"]),
            "latest_expiration_time": to_utc_ns(raw["latest_expiration_time"]),
            "settlement_ts": to_utc_ns(raw["settlement_ts"]),
            "created_time": to_utc_ns(raw["created_time"]),
            "updated_time": to_utc_ns(raw["updated_time"]),
            "can_close_early": raw["can_close_early"].astype("boolean"),
            "settlement_timer_seconds": to_float(raw["settlement_timer_seconds"]),
            "price_level_structure": raw["price_level_structure"].astype("string"),
            "yes_sub_title": raw["yes_sub_title"].astype("string"),
            "strike_from_subtitle": to_float(strike_text.str.replace(",", "", regex=False)),
            "rules_primary": raw["rules_primary"].astype("string"),
            "source": raw["source"].astype("string"),
        }
    )
    frame = frame.sort_values(["close_time", "ticker"], kind="stable").reset_index(drop=True)
    return add_clean_strike(frame)


def add_clean_strike(frame: pd.DataFrame) -> pd.DataFrame:
    """Add ``strike`` (best estimate of the price to beat) and ``strike_source``.

    ``floor_strike`` is authoritative but is missing on some early markets and wrong by a
    factor of 10,000 on a couple of others.  Preference order:

    1. ``floor_strike`` when it is within 1.5 cents of the subtitle price (or there is no
       subtitle price to compare with);
    2. the price printed in ``yes_sub_title`` (can be one cent below the true value on
       markets before April 2026);
    3. the ``expiration_value`` of the market that closed exactly when this one opened
       (the price to beat *is* the previous window's settlement average).
    """
    floor, subtitle = frame["floor_strike"], frame["strike_from_subtitle"]
    suspect = floor.notna() & subtitle.notna() & ((floor - subtitle).abs() > 0.015)
    contiguous = frame["open_time"] == frame["close_time"].shift(1)
    previous = frame["expiration_value"].shift(1).where(contiguous)
    use_floor = floor.notna() & ~suspect
    use_subtitle = ~use_floor & subtitle.notna()
    use_previous = ~use_floor & ~use_subtitle & previous.notna()
    strike = floor.where(use_floor).fillna(subtitle.where(use_subtitle)).fillna(previous.where(use_previous))
    source = pd.Series(pd.NA, index=frame.index, dtype="string")
    source[use_floor] = "floor_strike"
    source[use_subtitle] = "subtitle"
    source[use_previous] = "previous_expiration_value"
    position = frame.columns.get_loc("floor_strike")
    frame.insert(position, "strike", strike.astype("float64"))
    frame.insert(position + 1, "strike_source", source)
    return frame


# --------------------------------------------------------------------------------------
# Stage 2: one-minute candlesticks
# --------------------------------------------------------------------------------------


def _number(obj: dict[str, Any] | None, key: str, suffix: str) -> float:
    """Read ``key`` from a candle object in either tier's spelling (``close_dollars`` or ``close``)."""
    if not obj:
        return math.nan
    value = obj.get(key + suffix)
    if value is None:
        value = obj.get(key)
    if value is None or value == "":
        return math.nan
    return float(value)


def candle_row(ticker: str, candle: dict[str, Any]) -> tuple:
    bid, ask, price = candle.get("yes_bid"), candle.get("yes_ask"), candle.get("price")
    return (
        ticker,
        int(candle["end_period_ts"]),
        *(_number(bid, k, "_dollars") for k in ("open", "high", "low", "close")),
        *(_number(ask, k, "_dollars") for k in ("open", "high", "low", "close")),
        *(_number(price, k, "_dollars") for k in ("open", "high", "low", "close", "mean", "previous")),
        _number(candle, "volume", "_fp"),
        _number(candle, "open_interest", "_fp"),
    )


def rows_to_frame(rows: list[tuple]) -> pd.DataFrame:
    frame = pd.DataFrame(rows, columns=list(CANDLE_COLUMNS))
    frame["ticker"] = frame["ticker"].astype("string")
    frame["end_period_ts"] = pd.to_datetime(frame["end_period_ts"].astype("int64"), unit="s", utc=True).dt.as_unit("ns")
    for column in CANDLE_COLUMNS[2:]:
        frame[column] = frame[column].astype("float64")
    return frame


class CandleStore:
    """Candle checkpoints: parquet part files plus a ledger of the markets already fetched."""

    def __init__(self, paths: Paths) -> None:
        self.paths = paths
        self.done: dict[str, int] = {}  # ticker -> number of candles stored
        if paths.ledger.exists():
            with paths.ledger.open() as handle:
                for line in handle:
                    try:
                        entry = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    self.done[entry["ticker"]] = entry["n"]
        numbers = [int(p.stem.split("-")[1]) for p in paths.parts_dir.glob("part-*.parquet")]
        self._seq = max(numbers, default=0)
        self._rows: list[tuple] = []
        self._entries: list[dict[str, Any]] = []
        self.new_markets = 0
        self.new_candles = 0

    def add(self, ticker: str, rows: list[tuple], source: str) -> None:
        self._rows.extend(rows)
        self._entries.append({"ticker": ticker, "n": len(rows), "src": source})
        self.new_markets += 1
        self.new_candles += len(rows)

    @property
    def pending(self) -> int:
        return len(self._entries)

    def flush(self) -> None:
        """Write buffered candles to a new part file, then record the markets in the ledger."""
        if not self._entries:
            return
        part = ""
        if self._rows:
            self._seq += 1
            part = f"part-{self._seq:06d}.parquet"
            atomic_write_parquet(rows_to_frame(self._rows), self.paths.parts_dir / part)
        with self.paths.ledger.open("a") as handle:
            for entry in self._entries:
                entry["part"] = part
                handle.write(json.dumps(entry, separators=(",", ":")) + "\n")
                self.done[entry["ticker"]] = entry["n"]
        self._rows, self._entries = [], []

    def consolidate(self, markets: pd.DataFrame) -> pd.DataFrame | None:
        """Merge all part files into the final parquet (de-duplicated, sorted by time)."""
        parts = sorted(self.paths.parts_dir.glob("part-*.parquet"))
        if not parts:
            return None
        frame = pa.concat_tables([pq.read_table(p) for p in parts], promote_options="permissive").to_pandas()
        frame["ticker"] = frame["ticker"].astype("string")
        frame["end_period_ts"] = frame["end_period_ts"].dt.as_unit("ns")
        frame = frame.drop_duplicates(["ticker", "end_period_ts"], keep="last")
        close = markets.set_index("ticker")["close_time"]
        frame = (
            frame.assign(_close=frame["ticker"].map(close))
            .sort_values(["_close", "ticker", "end_period_ts"], kind="stable")
            .drop(columns="_close")
            .reset_index(drop=True)
        )
        atomic_write_parquet(frame[list(CANDLE_COLUMNS)], self.paths.candles)
        return frame


def plan_batches(todo: list[dict[str, Any]], start: int) -> list[dict[str, Any]]:
    """Longest run of markets from ``todo[start:]`` that fits the batch endpoint's caps."""
    chunk: list[dict[str, Any]] = []
    lo = hi = 0.0
    for market in todo[start : start + BATCH_MAX_TICKERS]:
        new_lo = min(lo, market["open_ts"]) if chunk else market["open_ts"]
        new_hi = max(hi, market["close_ts"]) if chunk else market["close_ts"]
        minutes = math.ceil((new_hi + POST_CLOSE_PAD_S - new_lo) / 60) + 1
        if chunk and minutes * (len(chunk) + 1) > BATCH_MAX_PERIODS:
            break
        chunk.append(market)
        lo, hi = new_lo, new_hi
    return chunk


def in_life(market: dict[str, Any], candles: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Candles whose period ends in [open_time, close_time + 60 s], oldest first."""
    lo, hi = market["open_ts"], market["close_ts"] + POST_CLOSE_PAD_S
    kept = [c for c in candles if lo <= c["end_period_ts"] <= hi]
    return sorted(kept, key=lambda c: c["end_period_ts"])


def fetch_batch(client: KalshiClient, chunk: list[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    """Live-tier candles for up to 25 consecutive markets in one request."""
    params = {
        "market_tickers": ",".join(m["ticker"] for m in chunk),
        "start_ts": int(min(m["open_ts"] for m in chunk)),
        "end_ts": int(max(m["close_ts"] for m in chunk)) + POST_CLOSE_PAD_S,
        "period_interval": 1,
    }
    try:
        data = client.get_json("/markets/candlesticks", params, label="batch candlesticks")
    except ApiError as exc:
        if exc.status == 400 and len(chunk) > 1:  # over the period cap after all: split
            half = len(chunk) // 2
            return {**fetch_batch(client, chunk[:half]), **fetch_batch(client, chunk[half:])}
        raise
    return {entry["market_ticker"]: entry.get("candlesticks") or [] for entry in data.get("markets") or []}


def fetch_archived(client: KalshiClient, market: dict[str, Any]) -> list[dict[str, Any]] | None:
    """Archive candles for one market (``None`` when the archive does not know the ticker)."""
    params = {
        "start_ts": int(market["open_ts"]),
        "end_ts": int(market["close_ts"]) + POST_CLOSE_PAD_S,
        "period_interval": 1,
    }
    try:
        data = client.get_json(
            f"/historical/markets/{market['ticker']}/candlesticks", params, label="historical candlesticks"
        )
    except ApiError as exc:
        if exc.status == 404:
            return None
        raise
    return data.get("candlesticks") or []


def sync_candles(
    client: KalshiClient,
    markets: pd.DataFrame,
    store: CandleStore,
    cutoff_ts: float,
    args: argparse.Namespace,
    stop: Stopper,
    only_live: bool = False,
) -> None:
    """Fetch 1-minute candles for every selected market that is not in the ledger, newest first."""
    selected = markets.dropna(subset=["open_time", "close_time"])
    if only_live:
        selected = selected[selected["source"] == "live"]
    now = pd.Timestamp.now(tz="UTC")
    selected = selected[selected["close_time"] <= now - pd.Timedelta(seconds=FRESH_GRACE_S)]
    if args.days:
        selected = selected[selected["close_time"] >= now - pd.Timedelta(days=args.days)]
    if args.since:
        selected = selected[selected["close_time"] >= pd.Timestamp(args.since, tz="UTC")]
    if args.until:
        selected = selected[selected["close_time"] < pd.Timestamp(args.until, tz="UTC") + pd.Timedelta(days=1)]
    selected = selected.sort_values("close_time", ascending=False)

    skip = {t for t, n in store.done.items() if n > 0 or not args.retry_empty}
    todo = [
        {
            "ticker": ticker,
            "open_ts": open_time.timestamp(),
            "close_ts": close_time.timestamp(),
            "archived": bool(settled.timestamp() < cutoff_ts) if pd.notna(settled) else source == "historical",
        }
        for ticker, open_time, close_time, settled, source in zip(
            selected["ticker"],
            selected["open_time"],
            selected["close_time"],
            selected["settlement_ts"],
            selected["source"],
            strict=True,
        )
        if ticker not in skip
    ]
    log.info(
        "candles: %d markets selected, %d already done, %d to fetch (newest first)",
        len(selected), len(selected) - len(todo), len(todo),
    )
    if not todo:
        return

    # The batch endpoint only serves the live tier (plus a short overlap behind the cutoff).
    # Use it until two consecutive archived chunks come back empty, then go one by one.
    use_batch = not todo[0]["archived"] or todo[0]["close_ts"] >= cutoff_ts - 7 * 86400
    empty_chunks = 0
    started = last_flush = last_log = time.monotonic()
    index = 0

    def take(market: dict[str, Any], candles: list[dict[str, Any]] | None, source: str) -> None:
        rows = [candle_row(market["ticker"], c) for c in in_life(market, candles or [])]
        store.add(market["ticker"], rows, source if rows else "none")

    while index < len(todo) and not stop():
        if use_batch:
            chunk = plan_batches(todo, index)
            found = fetch_batch(client, chunk)
            for market in chunk:
                if market["ticker"] in found:
                    take(market, found[market["ticker"]], "batch")
                elif not stop():  # left out of the batch answer: ask the archive
                    take(market, fetch_archived(client, market), "historical")
            index += len(chunk)
            if not found and all(m["archived"] for m in chunk):
                empty_chunks += 1
                if empty_chunks >= 2:
                    log.info("batch endpoint no longer serves these markets; switching to the archive endpoint")
                    use_batch = False
            else:
                empty_chunks = 0
        else:
            market = todo[index]
            take(market, fetch_archived(client, market), "historical")
            index += 1

        now_m = time.monotonic()
        if store.pending >= args.flush_every or now_m - last_flush > 60:
            store.flush()
            last_flush = now_m
        if now_m - last_log > 30 or index >= len(todo):
            last_log = now_m
            elapsed = now_m - started
            rate = index / elapsed if elapsed > 0 else 0.0
            eta = (len(todo) - index) / rate / 60 if rate > 0 else math.inf
            oldest = dt.datetime.fromtimestamp(todo[min(index, len(todo)) - 1]["close_ts"], dt.timezone.utc)
            log.info(
                "candles: %d/%d markets (%.1f%%), %d candles, back to %s | %.2f markets/s, ETA %.0f min | "
                "requests %d (ok %d, 429 %d, 5xx %d)",
                index, len(todo), 100 * index / len(todo), store.new_candles, oldest.strftime("%Y-%m-%d %H:%M"),
                rate, eta, client.requests, client.ok, client.rate_limited, client.server_errors,
            )
    store.flush()


# --------------------------------------------------------------------------------------
# Sanity statistics
# --------------------------------------------------------------------------------------


def summarise(
    markets: pd.DataFrame, candles: pd.DataFrame | None, state: dict[str, Any], ledger: dict[str, int]
) -> dict[str, Any]:
    """Compute the sanity statistics that are printed and saved after every run."""
    summary: dict[str, Any] = {"generated_at": dt.datetime.now(dt.timezone.utc).isoformat()}
    summary["candle_requests_done"] = {
        "markets_requested": len(ledger),
        "markets_that_returned_no_candles": sum(1 for n in ledger.values() if n == 0),
    }
    summary["historical_cutoff"] = state.get("cutoff", {})
    summary["market_listing_complete"] = {t: bool(v.get("complete")) for t, v in state.get("tiers", {}).items()}
    n = len(markets)
    summary["markets"] = n
    if not n:
        return summary
    decided = markets[markets["result"].isin(["yes", "no"])]
    month = markets["close_time"].dt.strftime("%Y-%m")
    day = markets["close_time"].dt.strftime("%Y-%m-%d")
    per_day = day.value_counts()
    strike = markets["strike"]
    checkable = markets[markets["expiration_value"].notna() & strike.notna() & markets["result"].isin(["yes", "no"])]
    implied = (checkable["expiration_value"] >= strike[checkable.index]).map({True: "yes", False: "no"})
    summary.update(
        {
            "first_close_time": markets["close_time"].min().isoformat(),
            "last_close_time": markets["close_time"].max().isoformat(),
            "by_source": markets["source"].value_counts().to_dict(),
            "by_status": markets["status"].value_counts().to_dict(),
            "by_result": markets["result"].fillna("").value_counts().to_dict(),
            "share_yes": round(float((decided["result"] == "yes").mean()), 5) if len(decided) else None,
            "share_missing_expiration_value": round(float(markets["expiration_value"].isna().mean()), 5),
            "share_missing_floor_strike": round(float(markets["floor_strike"].isna().mean()), 5),
            "share_missing_strike": round(float(strike.isna().mean()), 5),
            "strike_source": markets["strike_source"].fillna("missing").value_counts().to_dict(),
            "result_matches_expiration_vs_strike": {
                "checked": int(len(checkable)),
                "agree": int((implied == checkable["result"]).sum()),
            },
            "calendar_days": int(per_day.size),
            "days_with_96_markets": int((per_day == 96).sum()),
            "median_volume_by_month": {k: round(float(v), 2) for k, v in markets.groupby(month)["volume"].median().items()},
            "markets_by_month": markets.groupby(month).size().to_dict(),
            "share_yes_by_month": {
                k: round(float(v), 4)
                for k, v in (decided["result"] == "yes").groupby(month[decided.index]).mean().items()
            },
            "missing_expiration_value_by_month": (
                markets["expiration_value"].isna().groupby(month).sum().astype(int).to_dict()
            ),
        }
    )
    if candles is None or candles.empty:
        summary["candles"] = 0
        return summary
    per_market = candles.groupby("ticker", observed=True).size()
    covered = markets[markets["ticker"].isin(per_market.index)]
    covered_month = covered["close_time"].dt.strftime("%Y-%m")
    in_life_rows = candles.merge(markets[["ticker", "open_time", "close_time"]], on="ticker", how="left")
    in_life_rows = in_life_rows[in_life_rows["end_period_ts"] <= in_life_rows["close_time"]]
    summary.update(
        {
            "candles": int(len(candles)),
            "candle_first_end_period_ts": candles["end_period_ts"].min().isoformat(),
            "candle_last_end_period_ts": candles["end_period_ts"].max().isoformat(),
            "markets_with_candles": int(per_market.size),
            "markets_with_candles_first_close": covered["close_time"].min().isoformat(),
            "markets_with_candles_last_close": covered["close_time"].max().isoformat(),
            "markets_with_candles_by_month": covered.groupby(covered_month).size().to_dict(),
            "candles_per_market_distribution": {int(k): int(v) for k, v in per_market.value_counts().sort_index().items()},
            "in_life_candles_per_market_distribution": {
                int(k): int(v)
                for k, v in in_life_rows.groupby("ticker", observed=True).size().value_counts().sort_index().items()
            },
            "share_candles_with_trade": round(float(candles["price_close"].notna().mean()), 5),
            "candle_volume_vs_market_volume_ratio": round(
                float(candles.groupby("ticker", observed=True)["volume"].sum().sum() / max(covered["volume"].sum(), 1e-9)), 5
            ),
        }
    )
    return summary


def print_summary(summary: dict[str, Any]) -> None:
    lines = ["", "=" * 78, "KXBTC15M sanity statistics", "=" * 78]
    for key, value in summary.items():
        if isinstance(value, dict) and len(value) > 6:
            lines.append(f"{key}:")
            items = list(value.items())
            for start in range(0, len(items), 4):
                lines.append("    " + "   ".join(f"{k}: {v}" for k, v in items[start : start + 4]))
        else:
            lines.append(f"{key}: {value}")
    lines.append("=" * 78)
    print("\n".join(lines), flush=True)


# --------------------------------------------------------------------------------------
# Command line
# --------------------------------------------------------------------------------------


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Download settled Kalshi KXBTC15M markets and their 1-minute candlesticks (resumable).",
        formatter_class=argparse.ArgumentDefaultsHelpFormatter,
    )
    parser.add_argument("--out-dir", type=Path, default=Path("data/kalshi"), help="output directory")
    parser.add_argument("--series", default=DEFAULT_SERIES, help="Kalshi series ticker")
    parser.add_argument("--base-url", default=DEFAULT_BASE_URL, help="Kalshi trade API base URL")
    parser.add_argument("--rps", type=float, default=2.0, help=f"maximum requests per second (capped at {MAX_RPS:g})")
    parser.add_argument("--max-minutes", type=float, default=None, help="stop cleanly after this many minutes")
    parser.add_argument("--days", type=float, default=None, help="only fetch candles for markets closed in the last N days")
    parser.add_argument(
        "--since", default=None, metavar="YYYY-MM-DD", help="only candles for markets closing on/after this UTC date"
    )
    parser.add_argument(
        "--until", default=None, metavar="YYYY-MM-DD", help="only candles for markets closing on/before this UTC date"
    )
    parser.add_argument("--skip-markets", action="store_true", help="reuse the checkpointed market list")
    parser.add_argument("--skip-candles", action="store_true", help="only refresh the market table")
    parser.add_argument(
        "--stats-only", action="store_true", help="no network: rebuild outputs from checkpoints and print statistics"
    )
    parser.add_argument("--retry-empty", action="store_true", help="re-request markets that returned no candles earlier")
    parser.add_argument("--flush-every", type=int, default=200, help="checkpoint candles after this many markets")
    parser.add_argument("--max-retries", type=int, default=8, help="retries for 5xx / network errors per request")
    parser.add_argument(
        "--backoff-base", type=float, default=1.0, help="first backoff delay in seconds (doubles each retry)"
    )
    parser.add_argument("--backoff-max", type=float, default=30.0, help="longest backoff delay in seconds")
    parser.add_argument("--timeout", type=float, default=30.0, help="HTTP timeout in seconds")
    parser.add_argument("-v", "--verbose", action="store_true", help="debug logging (every 429)")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(message)s",
        datefmt="%Y-%m-%dT%H:%M:%SZ",
    )
    logging.Formatter.converter = time.gmtime
    logging.getLogger("httpx").setLevel(logging.WARNING)
    logging.getLogger("httpcore").setLevel(logging.WARNING)

    paths = Paths(args.out_dir, args.series)
    paths.ensure()
    stop = Stopper(args.max_minutes)
    stop.install()
    state = load_state(paths, args.series)
    market_store = MarketStore(paths.markets_raw)
    candle_store = CandleStore(paths)
    client = KalshiClient(
        args.base_url,
        args.rps,
        timeout=args.timeout,
        max_retries=args.max_retries,
        backoff_base=args.backoff_base,
        backoff_max=args.backoff_max,
        should_stop=stop,
    )
    exit_code = 0
    markets = build_markets_frame(market_store, args.series)
    if not markets.empty:  # keeps the parquet in step with the checkpoint, also for --stats-only
        atomic_write_parquet(markets, paths.markets)
    # Most recent data first: list the live tier and fetch its candles (cheap, batched),
    # then list the archive and work backwards through it one market at a time.
    passes: list[tuple[str, ...]] = [("live",), ("historical",)]
    if args.stats_only:
        passes = []
    elif args.skip_markets:
        passes = [()]  # one candle pass over the checkpointed market list, no listing calls
    try:
        if passes and (not args.skip_markets or "cutoff" not in state):
            state["cutoff"] = client.get_json("/historical/cutoff", label="historical cutoff")
            atomic_write_json(state, paths.state)
            log.info(
                "historical cutoff: markets settled before %s are archive-only", state["cutoff"].get("market_settled_ts")
            )
        for tiers in passes:
            if stop():
                break
            if tiers:
                try:
                    sync_markets(client, market_store, state, paths, stop, tiers)
                finally:
                    markets = build_markets_frame(market_store, args.series)
                    if not markets.empty:
                        atomic_write_parquet(markets, paths.markets)
                        log.info("wrote %s (%d markets)", paths.markets, len(markets))
            if not args.skip_candles and not markets.empty and not stop():
                cutoff_ts = parse_ts(state["cutoff"].get("market_settled_ts"))
                try:
                    sync_candles(client, markets, candle_store, cutoff_ts, args, stop, only_live=tiers == ("live",))
                finally:
                    candle_store.flush()
    except Interrupted:
        pass
    except AccessDenied as exc:
        log.error("access denied, stopping (not retried, not worked around): %s", exc)
        exit_code = 2
    except ApiError as exc:
        log.error("giving up for now, re-run to resume: %s", exc)
        exit_code = 1
    finally:
        client.close()

    if stop():
        log.info("stopped early: %s; re-run the same command to continue", stop.reason)
    candles = candle_store.consolidate(markets) if not markets.empty else None
    if candles is not None:
        log.info("wrote %s (%d candles, %d markets)", paths.candles, len(candles), candles["ticker"].nunique())
    summary = summarise(markets, candles, state, candle_store.done)
    summary["requests"] = {
        "sent": client.requests, "ok": client.ok, "rate_limited_429": client.rate_limited,
        "server_errors_5xx": client.server_errors, "token_cost_by_endpoint": client.costs,
    }
    atomic_write_json(summary, paths.summary)
    print_summary(summary)
    return exit_code


if __name__ == "__main__":
    sys.exit(main())
