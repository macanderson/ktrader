#!/usr/bin/env python3
"""Download Kalshi's public trade tape for a market series, one parquet file per UTC day.

What is fetched
---------------
Every public trade (anonymous time-and-sales print) of every market of one
Kalshi series, for a range of full UTC days.  It was written for the Bitcoin
contracts -- ``KXBTC15M`` (15-minute up/down markets), ``KXBTCD`` (hourly
price-threshold ladders) and ``KXBTC`` (hourly range buckets) -- but works for
any series ticker.

Where from
----------
Kalshi's public, unauthenticated REST API (``https://api.elections.kalshi.com/trade-api/v2``,
documented at https://docs.kalshi.com):

* ``GET /historical/cutoff``   the timestamp that separates the "live" tier
  from the archive.  Trades filled before ``trades_created_ts`` are only served
  by ``GET /historical/trades``; newer ones by ``GET /markets/trades``.  Both
  take the same parameters and return the same objects, so every request is
  routed by the cutoff and the results are de-duplicated on ``trade_id``.
* ``GET /markets`` (and ``GET /historical/markets`` for archived markets)
  the list of the series' markets with their open/close times and lifetime
  volume.
* ``GET /markets/trades`` / ``GET /historical/trades``   the trades themselves.
* ``GET /series/{series}/markets/{ticker}/candlesticks``   only for
  ``verify``: 1-minute bid/ask candles to check the meaning of ``taker_side``.

Why one request stream per market
---------------------------------
The trades endpoints can be filtered by ``ticker`` (one market) and by
``min_ts`` / ``max_ts``; there is no series or event filter.  An unfiltered
time-window query returns the whole exchange's tape (sports, politics, every
crypto series: about 160 prints per second when this was written, of which
KXBTC15M was roughly a quarter and KXBTCD about 2 %), so the efficient route
is: list the series' markets, keep those whose lifetime volume is non-zero
and whose trading interval overlaps the day, and page each one with
``ticker=...&min_ts=<day start>&max_ts=<day end>&limit=1000`` until the
returned cursor is empty.  1000 is the documented maximum page size, and a
request costs the same rate-limit tokens whatever its page size.  Pages come
newest trade first.

Output
------
``<out>/<SERIES>/YYYY-MM-DD.parquet``   every trade of the series created on
that UTC day, sorted by time::

    trade_id            string   exchange trade id
    ticker              string   market ticker
    created_time        timestamp[ns, UTC]   execution time
    yes_price           float64  dollars per contract, YES leg
    no_price            float64  dollars per contract, NO leg (1 - yes_price)
    count               float64  contracts (fractional sizes are allowed)
    taker_side          string   "yes" | "no"  (see below)
    taker_price         float64  yes_price if taker_side == "yes" else no_price
    taker_notional_usd  float64  count * taker_price
    is_block_trade      bool     negotiated off-book (RFQ / block) print

``taker_side`` is the API's ``taker_outcome_side`` (the legacy ``taker_side``
field carries the same value and is used as a fallback): the outcome the
liquidity-taking order became longer.  "yes" means the aggressor lifted the
YES ask -- it bought YES, or equivalently sold NO it already held; "no" means
it hit the YES bid -- bought NO or sold YES.  The print does not say which of
the two it was, so ``taker_price`` is the economically equivalent purchase
price of that outcome and ``taker_notional_usd`` the premium at risk.  Run the
``verify`` sub-command to check this against the quotes on your own data.

``<out>/<SERIES>/_manifest.json`` records, for every day file, whether it is
complete, the interval it covers, the row and contract totals, and a
reconciliation of the downloaded contracts against the exchange's own
per-market ``volume`` (they agree to the cent when nothing is missing).

Resume and partial days
-----------------------
``<out>/_staging/<SERIES>/<day>/`` holds one parquet file per finished market
of a day that is still in progress, plus a short-lived cache of the market
listing; this is what makes a re-run continue where the previous one stopped.
A busy 15-minute Bitcoin market prints 50,000-100,000 trades, i.e. 50-100
requests, so a day can take hours.  When a run stops early (``--max-minutes``,
Ctrl-C, repeated API errors) it still writes the day file, as a *partial
snapshot*: markets are read newest close first, so the tape is already
complete from the latest close time of a missing market to the end of the
day; the snapshot contains exactly that interval and is marked
``"complete": false`` with its ``coverage_start`` in the manifest (and in the
parquet key-value metadata).  The next run resumes from the staging files and
replaces the snapshot; the staging directory is removed once the day is
complete.

Politeness
----------
Requests are sequential and paced (``--rps``, at most 3 per second).  The
public endpoints are metered per IP address with a token bucket; when this was
written the bucket held 600 tokens and refilled at 200 tokens/s, a trades page
cost 50 tokens and a ``/markets`` page 100, i.e. at most four trades pages per
second for everything behind one IP address.  The client reads the
``X-RateLimit-*`` headers and waits for the bucket instead of provoking a 429,
honours ``Retry-After``, and retries 429 / 5xx / network errors with
exponential backoff and jitter (``--backoff-cap``, ``--max-retries``).
401 / 403 / 451 are never retried.  Budget roughly one request per 1000
trades plus one per traded market: a day of KXBTC15M was about 5,000 requests,
a day of KXBTCD about 1,100.

Usage
-----
::

    uv run --with httpx --with pandas --with pyarrow --with scipy python research/fetch/kalshi_trades.py \\
        fetch --series KXBTC15M --start 2026-12-03 --end 2026-12-05
    ... fetch --series KXBTCD --start 2026-12-14 --end 2026-12-16
    ... stats --series KXBTC15M KXBTCD
    ... verify --series KXBTC15M

Days are processed most recent first.  ``--days N`` means the N most recent
*full* UTC days (today is never included).  Days that ``sealed.py`` holds back for
a test are neither fetched nor read by ``stats`` and ``verify``.  Re-running the same command skips
complete days and finished markets.  Exit status: 0 done, 3 stopped early
(time budget or signal), 4 access denied, 5 API error after retries.
"""

from __future__ import annotations

import argparse
import datetime as dt
import email.utils
import json
import logging
import os
import random
import shutil
import signal
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx
import numpy as np
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq

sys.path.insert(0, str(Path(__file__).resolve().parent))
from sealed import SEALED  # noqa: E402

API_BASE = "https://api.elections.kalshi.com/trade-api/v2"
USER_AGENT = "research-fetch/1.0 (python-httpx)"
PAGE_LIMIT = 1000  # documented maximum for /markets, /markets/trades, /historical/trades
MAX_RPS = 3.0
UTC = dt.timezone.utc
ONE_DAY = dt.timedelta(days=1)

TRADE_SCHEMA = pa.schema(
    [
        ("trade_id", pa.string()),
        ("ticker", pa.string()),
        ("created_time", pa.timestamp("ns", tz="UTC")),
        ("yes_price", pa.float64()),
        ("no_price", pa.float64()),
        ("count", pa.float64()),
        ("taker_side", pa.string()),
        ("taker_price", pa.float64()),
        ("taker_notional_usd", pa.float64()),
        ("is_block_trade", pa.bool_()),
    ]
)

log = logging.getLogger("kalshi_trades")


# --------------------------------------------------------------------------- #
# HTTP
# --------------------------------------------------------------------------- #


class AccessDenied(RuntimeError):
    """The host answered 401 / 403 / 451: stop, never work around it."""


class ApiError(RuntimeError):
    """A non-retryable API error, or a retryable one that kept failing."""


class StopRequested(Exception):
    """Raised between requests when the time budget is spent or a signal arrived."""


class PoliteClient:
    """Sequential JSON GET client: paced, header-aware, with bounded retries."""

    def __init__(
        self,
        base_url: str = API_BASE,
        rps: float = 2.0,
        timeout: float = 30.0,
        max_retries: int = 20,
        backoff_base: float = 1.0,
        backoff_cap: float = 30.0,
    ) -> None:
        if not 0 < rps <= MAX_RPS:
            raise ValueError(f"rps must be in (0, {MAX_RPS}]")
        self._http = httpx.Client(
            base_url=base_url,
            timeout=timeout,
            headers={"Accept": "application/json", "User-Agent": USER_AGENT},
        )
        self._min_interval = 1.0 / rps
        self._next_slot = 0.0
        self.max_retries = max_retries
        self.backoff_base = backoff_base
        self.backoff_cap = backoff_cap
        self.deadline: float | None = None  # time.monotonic() value
        self.stop_flag = False
        self.started = time.monotonic()
        self.n_requests = 0
        self.n_ok = 0
        self.n_429 = 0
        self.n_5xx = 0
        self.n_transport = 0

    def close(self) -> None:
        self._http.close()

    # -- pacing --------------------------------------------------------------

    def check_stop(self) -> None:
        """Abort between two requests once a stop signal has arrived."""
        if self.stop_flag:
            raise StopRequested("signal received")

    def check_deadline(self) -> None:
        """Called between two markets, so that a time budget never wastes a half-read market."""
        self.check_stop()
        if self.deadline is not None and time.monotonic() >= self.deadline:
            raise StopRequested("time budget (--max-minutes) spent")

    def _sleep_until(self, when: float) -> None:
        while True:
            self.check_stop()
            remaining = when - time.monotonic()
            if remaining <= 0:
                return
            time.sleep(min(remaining, 1.0))

    def _push_slot(self, seconds: float) -> None:
        self._next_slot = max(self._next_slot, time.monotonic() + seconds)

    @staticmethod
    def _bucket_wait(headers: httpx.Headers) -> float:
        """Seconds until the token bucket can pay for one more request like this one."""
        try:
            cost = float(headers["x-ratelimit-cost"])
            limit = float(headers["x-ratelimit-limit"])
            remaining = float(headers["x-ratelimit-remaining"])
            reset = float(headers["x-ratelimit-reset"])
        except (KeyError, ValueError):
            return 0.0
        if remaining >= cost or reset <= 0 or limit <= remaining:
            return 0.0
        refill_per_s = (limit - remaining) / reset
        return (cost - remaining) / refill_per_s

    @staticmethod
    def _retry_after(headers: httpx.Headers) -> float | None:
        value = headers.get("retry-after")
        if not value:
            return None
        try:
            return max(0.0, float(value))
        except ValueError:
            pass
        try:
            when = email.utils.parsedate_to_datetime(value)
            return max(0.0, (when - dt.datetime.now(UTC)).total_seconds())
        except (TypeError, ValueError):
            return None

    def _backoff(self, attempt: int, base: float | None = None) -> float:
        """Exponential backoff with jitter: ``base * 2**(attempt-1)``, capped at ``backoff_cap``."""
        delay = min(self.backoff_cap, (self.backoff_base if base is None else base) * 2 ** (attempt - 1))
        return delay * (1.0 + 0.25 * random.random())

    # -- requests ------------------------------------------------------------

    def get_json(self, path: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        attempt = 0
        while True:
            self._sleep_until(self._next_slot)
            self._next_slot = time.monotonic() + self._min_interval
            self.n_requests += 1
            try:
                resp = self._http.get(path, params=params)
            except httpx.TransportError as exc:
                self.n_transport += 1
                attempt += 1
                if attempt > self.max_retries:
                    raise ApiError(f"GET {path}: transport error after {attempt} attempts: {exc!r}") from exc
                wait = self._backoff(attempt)
                log.warning("GET %s: %r; retry %d/%d in %.1fs", path, exc, attempt, self.max_retries, wait)
                self._push_slot(wait)
                continue

            status = resp.status_code
            if status == 200:
                try:
                    data = resp.json()
                except ValueError:
                    data = None
                if isinstance(data, dict):
                    self.n_ok += 1
                    # If the shared bucket cannot pay for the next request yet, wait for it
                    # here rather than provoking a 429.
                    self._push_slot(self._bucket_wait(resp.headers))
                    return data
                reason = "200 with a non-JSON body"
            elif status in (401, 403, 451):
                raise AccessDenied(f"GET {path} -> HTTP {status}: {resp.text[:300]!r}")
            elif status == 429:
                self.n_429 += 1
                reason = "429 too many requests"
            elif status >= 500:
                self.n_5xx += 1
                reason = f"HTTP {status}"
            else:
                raise ApiError(f"GET {path} params={params} -> HTTP {status}: {resp.text[:300]!r}")

            attempt += 1
            if attempt > self.max_retries:
                raise ApiError(f"GET {path}: {reason}, giving up after {attempt} attempts")
            retry_after = self._retry_after(resp.headers)
            bucket_wait = self._bucket_wait(resp.headers)
            if retry_after is not None:
                wait = retry_after + 0.25 * random.random()
            elif status == 429 and bucket_wait > 0:
                # A token-bucket rejection says how long the refill takes (typically well under a
                # second); start the exponential backoff from there instead of from a full second.
                wait = self._backoff(attempt, base=max(bucket_wait, 0.5))
            else:
                wait = self._backoff(attempt)
            log.log(
                logging.DEBUG if attempt <= 2 else logging.INFO,
                "GET %s: %s; retry %d/%d in %.1fs",
                path, reason, attempt, self.max_retries, wait,
            )
            self._push_slot(wait)

    def summary(self) -> str:
        elapsed = max(time.monotonic() - self.started, 1e-9)
        return (
            f"{self.n_requests} requests in {elapsed / 60:.1f} min ({self.n_requests / elapsed:.2f}/s): "
            f"{self.n_ok} ok, {self.n_429} x 429, {self.n_5xx} x 5xx, {self.n_transport} transport errors"
        )


# --------------------------------------------------------------------------- #
# Kalshi helpers
# --------------------------------------------------------------------------- #


def parse_time(value: str) -> dt.datetime:
    """Parse an RFC 3339 timestamp such as ``2026-12-27T19:29:59.73768Z``."""
    return dt.datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(UTC)


def epoch(value: dt.datetime) -> int:
    return int(value.timestamp())


def day_bounds(day: dt.date) -> tuple[dt.datetime, dt.datetime]:
    start = dt.datetime(day.year, day.month, day.day, tzinfo=UTC)
    return start, start + ONE_DAY


@dataclass(frozen=True)
class Cutoffs:
    """Boundaries between Kalshi's live tier and its archive (``/historical/*``)."""

    trades_created: dt.datetime
    market_settled: dt.datetime


def get_cutoffs(client: PoliteClient) -> Cutoffs:
    data = client.get_json("/historical/cutoff")
    return Cutoffs(
        trades_created=parse_time(data["trades_created_ts"]),
        market_settled=parse_time(data["market_settled_ts"]),
    )


@dataclass(frozen=True)
class Market:
    ticker: str
    event_ticker: str
    open_time: dt.datetime
    close_time: dt.datetime
    volume: float
    status: str

    @classmethod
    def from_api(cls, obj: dict[str, Any]) -> "Market":
        return cls(
            ticker=obj["ticker"],
            event_ticker=obj.get("event_ticker", ""),
            open_time=parse_time(obj["open_time"]),
            close_time=parse_time(obj["close_time"]),
            volume=float(obj.get("volume_fp") or 0.0),
            status=obj.get("status", ""),
        )

    def to_json(self) -> dict[str, Any]:
        return {
            "ticker": self.ticker,
            "event_ticker": self.event_ticker,
            "open_time": self.open_time.isoformat(),
            "close_time": self.close_time.isoformat(),
            "volume": self.volume,
            "status": self.status,
        }

    @classmethod
    def from_json(cls, obj: dict[str, Any]) -> "Market":
        return cls(
            ticker=obj["ticker"],
            event_ticker=obj["event_ticker"],
            open_time=parse_time(obj["open_time"]),
            close_time=parse_time(obj["close_time"]),
            volume=float(obj["volume"]),
            status=obj["status"],
        )


def _paginate(client: PoliteClient, path: str, params: dict[str, Any], key: str) -> list[dict[str, Any]]:
    """Follow ``cursor`` until it comes back empty; guards against a cursor that loops."""
    items: list[dict[str, Any]] = []
    seen_cursors: set[str] = set()
    cursor = ""
    while True:
        page_params = dict(params)
        if cursor:
            page_params["cursor"] = cursor
        data = client.get_json(path, page_params)
        page = data.get(key) or []
        items.extend(page)
        cursor = data.get("cursor") or ""
        if not cursor or not page:
            return items
        if cursor in seen_cursors:
            raise ApiError(f"GET {path}: pagination cursor repeated, aborting to avoid an endless loop")
        seen_cursors.add(cursor)


def list_markets(client: PoliteClient, series: str, window_start: dt.datetime, cutoffs: Cutoffs) -> list[Market]:
    """All markets of ``series`` that close at or after ``window_start`` (any status).

    The live listing is filtered server-side with ``min_close_ts``.  The archive
    listing has no time filter, so when the window reaches behind the archive
    cutoff the whole archived series is paged and filtered here.
    """
    raw = _paginate(
        client,
        "/markets",
        {"series_ticker": series, "min_close_ts": epoch(window_start), "limit": PAGE_LIMIT},
        "markets",
    )
    log.info("%s: %d markets closing on/after %s in the live tier", series, len(raw), window_start.isoformat())
    if window_start < cutoffs.market_settled:
        log.info(
            "%s: window starts before the archive cutoff (%s); paging the whole archived series",
            series, cutoffs.market_settled.isoformat(),
        )
        archived = _paginate(client, "/historical/markets", {"series_ticker": series, "limit": PAGE_LIMIT}, "markets")
        log.info("%s: %d archived markets listed", series, len(archived))
        raw.extend(archived)
    markets: dict[str, Market] = {}
    for obj in raw:
        market = Market.from_api(obj)
        if market.close_time >= window_start:
            markets[market.ticker] = market
    return list(markets.values())


def load_or_list_markets(
    client: PoliteClient, out: Path, series: str, window_start: dt.datetime, window_end: dt.datetime, cutoffs: Cutoffs,
    max_age_minutes: float,
) -> list[Market]:
    """``list_markets`` with a short-lived on-disk cache, so that a quick re-run does not page the listing again.

    ``window_end`` is the end of the newest wanted day.  A listing made after it
    selects exactly the same markets, however old: a market that had no volume then
    cannot have traded on a day that was already over.  One made before it lacks
    markets that opened or first traded later that day, so it is not used.
    """
    cache = out / "_staging" / series / "markets.json"
    if cache.exists() and max_age_minutes > 0:
        try:
            cached = json.loads(cache.read_text())
            age_minutes = (time.time() - float(cached["listed_at"])) / 60
            if age_minutes <= max_age_minutes and int(cached["window_start"]) <= epoch(window_start) and float(cached["listed_at"]) >= epoch(window_end):
                markets = [Market.from_json(obj) for obj in cached["markets"]]
                log.info("%s: using the market listing cached %.0f min ago (%d markets)", series, age_minutes, len(markets))
                return [m for m in markets if m.close_time >= window_start]
        except (KeyError, TypeError, ValueError) as exc:
            log.warning("%s: ignoring unreadable listing cache %s (%r)", series, cache, exc)
    markets = list_markets(client, series, window_start, cutoffs)
    write_json_atomic(
        {"listed_at": time.time(), "window_start": epoch(window_start), "markets": [m.to_json() for m in markets]},
        cache,
    )
    return markets


def fetch_market_trades(
    client: PoliteClient, ticker: str, start: dt.datetime, end: dt.datetime, cutoffs: Cutoffs
) -> tuple[list[dict[str, Any]], int]:
    """All trades of one market with ``start <= created_time <= end`` (second resolution).

    Returns the raw trade objects (de-duplicated on ``trade_id``) and the number
    of pages requested.  The window is split at the archive cutoff: the part
    before it is read from ``/historical/trades``, the rest from ``/markets/trades``.
    """
    segments: list[tuple[str, int, int]] = []
    cut = cutoffs.trades_created
    if start < cut:
        segments.append(("/historical/trades", epoch(start), epoch(min(end, cut))))
    if end >= cut:
        segments.append(("/markets/trades", epoch(max(start, cut)), epoch(end)))

    trades: dict[str, dict[str, Any]] = {}
    pages = 0
    for path, min_ts, max_ts in segments:
        cursor = ""
        while True:
            params: dict[str, Any] = {"ticker": ticker, "min_ts": min_ts, "max_ts": max_ts, "limit": PAGE_LIMIT}
            if cursor:
                params["cursor"] = cursor
            data = client.get_json(path, params)
            pages += 1
            page = data.get("trades") or []
            fresh = 0
            for trade in page:
                if trade["trade_id"] not in trades:
                    trades[trade["trade_id"]] = trade
                    fresh += 1
            cursor = data.get("cursor") or ""
            if not cursor or not page:
                break
            if fresh == 0:
                # Documented behaviour: an undecodable cursor silently returns page one again.
                raise ApiError(f"{ticker}: a page of {path} contained only known trades; cursor is looping")
    return list(trades.values()), pages


def trades_to_frame(raw: list[dict[str, Any]]) -> pd.DataFrame:
    """Convert API trade objects into the typed output frame (see module docstring)."""
    if not raw:
        return TRADE_SCHEMA.empty_table().to_pandas()
    src = pd.DataFrame.from_records(raw)
    if "taker_outcome_side" in src.columns:
        side = src["taker_outcome_side"]
        if "taker_side" in src.columns:
            side = side.where(side.isin(["yes", "no"]), src["taker_side"])
    else:
        side = src["taker_side"]
    yes_price = pd.to_numeric(src["yes_price_dollars"]).astype("float64")
    no_price = pd.to_numeric(src["no_price_dollars"]).astype("float64")
    count = pd.to_numeric(src["count_fp"]).astype("float64")
    taker_price = pd.Series(np.where(side == "yes", yes_price, no_price), index=src.index, dtype="float64")
    block = src["is_block_trade"] if "is_block_trade" in src.columns else pd.Series(False, index=src.index)
    return pd.DataFrame(
        {
            "trade_id": src["trade_id"].astype(str),
            "ticker": src["ticker"].astype(str),
            "created_time": pd.to_datetime(src["created_time"], utc=True, format="ISO8601").dt.as_unit("ns"),
            "yes_price": yes_price,
            "no_price": no_price,
            "count": count,
            "taker_side": side.astype(str),
            "taker_price": taker_price,
            "taker_notional_usd": count * taker_price,
            "is_block_trade": block.fillna(False).astype(bool),
        }
    )


# --------------------------------------------------------------------------- #
# Storage
# --------------------------------------------------------------------------- #


def write_parquet_atomic(frame: pd.DataFrame, path: Path, metadata: dict[str, str] | None = None) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    table = pa.Table.from_pandas(frame, schema=TRADE_SCHEMA, preserve_index=False)
    if metadata:
        merged = dict(table.schema.metadata or {})
        merged.update({f"kalshi_trades.{k}".encode(): v.encode() for k, v in metadata.items()})
        table = table.replace_schema_metadata(merged)
    tmp = path.with_name(path.name + ".tmp")
    pq.write_table(table, tmp, compression="zstd")
    os.replace(tmp, path)


def write_json_atomic(obj: Any, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(obj, indent=2, sort_keys=True) + "\n")
    os.replace(tmp, path)


def day_path(out: Path, series: str, day: dt.date) -> Path:
    return out / series / f"{day.isoformat()}.parquet"


def staging_dir(out: Path, series: str, day: dt.date) -> Path:
    return out / "_staging" / series / day.isoformat()


def manifest_path(out: Path, series: str) -> Path:
    return out / series / "_manifest.json"


def load_manifest(out: Path, series: str) -> dict[str, Any]:
    path = manifest_path(out, series)
    return json.loads(path.read_text()) if path.exists() else {}


def is_day_complete(out: Path, series: str, day: dt.date) -> bool:
    """True when the day file exists and is not flagged as a partial snapshot in the manifest."""
    if not day_path(out, series, day).exists():
        return False
    return bool(load_manifest(out, series).get(day.isoformat(), {}).get("complete", True))


# --------------------------------------------------------------------------- #
# fetch
# --------------------------------------------------------------------------- #


def resolve_days(args: argparse.Namespace) -> list[dt.date]:
    """The requested UTC days, most recent first.  Only full (finished) days are allowed."""
    today = dt.datetime.now(UTC).date()
    last_full = today - ONE_DAY
    start_arg, end_arg = getattr(args, "start", None), getattr(args, "end", None)
    if start_arg or end_arg:
        end = dt.date.fromisoformat(end_arg) if end_arg else last_full
        start = dt.date.fromisoformat(start_arg) if start_arg else end
    else:
        end = last_full
        start = end - ONE_DAY * (args.days - 1)
    if end > last_full:
        raise SystemExit(f"--end {end} is not a full UTC day yet (today is {today})")
    if start > end:
        raise SystemExit("--start is after --end")
    return [end - ONE_DAY * i for i in range((end - start).days + 1)]


def is_open(series: str, day: dt.date) -> bool:
    """False for a day that is held back for a test."""
    return series not in SEALED or day < SEALED[series].date()


def finalize_day(
    out: Path, series: str, day: dt.date, day_markets: list[Market], listed: int, client: PoliteClient
) -> dict[str, Any] | None:
    """Merge the day's per-market staging files into the day file and update the manifest.

    When every market of the day is staged the day is complete and the staging
    directory is removed.  Otherwise a *partial snapshot* is written: markets
    are read newest close first, so everything from the latest close time of a
    missing market onwards is already the complete tape.  The snapshot keeps
    exactly that interval, is flagged ``"complete": false`` in the manifest, and
    the staging files stay in place for the next run.
    """
    start, end = day_bounds(day)
    stage = staging_dir(out, series, day)
    staged = [m for m in day_markets if (stage / f"{m.ticker}.parquet").exists()]
    staged_tickers = {m.ticker for m in staged}
    missing = [m for m in day_markets if m.ticker not in staged_tickers]
    coverage_start = max([start] + [min(m.close_time, end) for m in missing])
    if coverage_start >= end:
        return None  # nothing complete yet

    frames = [pd.read_parquet(stage / f"{m.ticker}.parquet") for m in staged]
    frames = [f for f in frames if len(f)]
    frame = pd.concat(frames, ignore_index=True) if frames else trades_to_frame([])
    frame = frame[(frame["created_time"] >= coverage_start) & (frame["created_time"] < end)]
    frame = frame.drop_duplicates("trade_id").sort_values(["created_time", "trade_id"], kind="stable")
    frame = frame.reset_index(drop=True)
    complete = not missing
    write_parquet_atomic(
        frame,
        day_path(out, series, day),
        {
            "series": series,
            "day": day.isoformat(),
            "complete": str(complete).lower(),
            "coverage_start": coverage_start.isoformat(),
            "coverage_end": end.isoformat(),
        },
    )

    # Reconcile against the exchange's lifetime volume for markets that lived entirely inside the covered interval.
    got = frame.groupby("ticker")["count"].sum()
    inside = [m for m in staged if m.open_time >= coverage_start and m.close_time <= end]
    diffs = {m.ticker: float(got.get(m.ticker, 0.0)) - m.volume for m in inside}
    mismatched = {t: round(d, 2) for t, d in diffs.items() if abs(d) > 0.005}
    entry = {
        "complete": complete,
        "coverage_start": coverage_start.isoformat(),
        "coverage_end": end.isoformat(),
        "rows": int(len(frame)),
        "contracts": round(float(frame["count"].sum()), 2),
        "taker_notional_usd": round(float(frame["taker_notional_usd"].sum()), 2),
        "first_trade": frame["created_time"].min().isoformat() if len(frame) else None,
        "last_trade": frame["created_time"].max().isoformat() if len(frame) else None,
        "markets_overlapping_day": listed,
        "markets_with_volume": len(day_markets),
        "markets_fetched": len(staged),
        "markets_missing": len(missing),
        "markets_with_trades_in_file": int(frame["ticker"].nunique()),
        "volume_check_markets": len(inside),
        "volume_check_exact": len(inside) - len(mismatched),
        "volume_check_contracts_expected": round(sum(m.volume for m in inside), 2),
        "volume_check_contracts_got": round(sum(float(got.get(m.ticker, 0.0)) for m in inside), 2),
        "volume_check_mismatches": dict(sorted(mismatched.items(), key=lambda kv: -abs(kv[1]))[:50]),
        "written_at": dt.datetime.now(UTC).isoformat(timespec="seconds"),
    }
    manifest = load_manifest(out, series)
    manifest[day.isoformat()] = entry
    write_json_atomic(manifest, manifest_path(out, series))
    if complete:
        shutil.rmtree(stage, ignore_errors=True)
    log.info(
        "%s %s: %s  %d trades, %.2f contracts, $%.2f taker notional, %d markets with trades; "
        "volume check %d/%d markets exact (%s)",
        series, day,
        "DAY COMPLETE" if complete else f"PARTIAL SNAPSHOT from {coverage_start.isoformat()} ({len(missing)} markets missing)",
        entry["rows"], entry["contracts"], entry["taker_notional_usd"], entry["markets_with_trades_in_file"],
        entry["volume_check_exact"], entry["volume_check_markets"], client.summary(),
    )
    return entry


def fetch_day(
    client: PoliteClient,
    out: Path,
    series: str,
    day: dt.date,
    markets: list[Market],
    cutoffs: Cutoffs,
    limit_markets: int | None,
) -> None:
    start, end = day_bounds(day)
    overlapping = [m for m in markets if m.open_time < end and m.close_time > start]
    day_markets = sorted((m for m in overlapping if m.volume > 0), key=lambda m: (m.close_time, m.ticker), reverse=True)
    stage = staging_dir(out, series, day)
    stage.mkdir(parents=True, exist_ok=True)
    todo = [m for m in day_markets if not (stage / f"{m.ticker}.parquet").exists()]
    log.info(
        "%s %s: %d markets overlap the day, %d have volume, %d already staged, %d to fetch",
        series, day, len(overlapping), len(day_markets), len(day_markets) - len(todo), len(todo),
    )
    if limit_markets is not None:
        todo = todo[:limit_markets]

    t0 = time.monotonic()
    try:
        for i, market in enumerate(todo, 1):
            client.check_deadline()
            raw, pages = fetch_market_trades(client, market.ticker, start, end, cutoffs)
            frame = trades_to_frame(raw)
            frame = frame[(frame["created_time"] >= start) & (frame["created_time"] < end)]
            write_parquet_atomic(frame, stage / f"{market.ticker}.parquet")
            contracts = float(frame["count"].sum())
            whole = market.open_time >= start and market.close_time <= end
            check = f"volume {market.volume:.2f} diff {contracts - market.volume:+.2f}" if whole else "spans several days"
            level = logging.INFO if (i % 20 == 0 or i == len(todo) or pages > 1 or len(todo) <= 200) else logging.DEBUG
            log.log(
                level,
                "%s %s [%d/%d] %s: %d trades, %.2f contracts (%s), %d pages; %.0fs, %.2f req/s, %d x 429",
                series, day, i, len(todo), market.ticker, len(frame), contracts, check, pages,
                time.monotonic() - t0, client.n_requests / max(time.monotonic() - client.started, 1e-9), client.n_429,
            )
    except (StopRequested, ApiError, AccessDenied):
        # Stopped early: publish what is already complete (flagged as partial) and keep the staging files.
        finalize_day(out, series, day, day_markets, len(overlapping), client)
        raise
    finalize_day(out, series, day, day_markets, len(overlapping), client)


def cmd_fetch(args: argparse.Namespace) -> int:
    out = Path(args.out)
    days = resolve_days(args)
    client = PoliteClient(base_url=args.base_url, rps=args.rps, max_retries=args.max_retries, backoff_cap=args.backoff_cap)
    if args.max_minutes:
        client.deadline = time.monotonic() + args.max_minutes * 60

    def _stop(signum: int, _frame: Any) -> None:
        log.warning("signal %d received, stopping after the current request", signum)
        client.stop_flag = True

    signal.signal(signal.SIGINT, _stop)
    signal.signal(signal.SIGTERM, _stop)

    status = 0
    try:
        for series in args.series:
            allowed = [d for d in days if is_open(series, d)]
            if len(allowed) < len(days):
                log.warning("%s: %d day(s) from %s on are held back for a test, not fetched", series, len(days) - len(allowed), SEALED[series].date())
            todo = [d for d in allowed if args.force or not is_day_complete(out, series, d)]
            log.info(
                "%s: %d day(s) requested (%s .. %s), %d already on disk, %d to do",
                series, len(days), days[-1], days[0], len(allowed) - len(todo), len(todo),
            )
            if not todo:
                continue
            if args.force:
                for day in todo:
                    shutil.rmtree(staging_dir(out, series, day), ignore_errors=True)
            cutoffs = get_cutoffs(client)
            log.info("archive cutoffs: trades %s, markets %s", cutoffs.trades_created.isoformat(), cutoffs.market_settled.isoformat())
            markets = load_or_list_markets(client, out, series, day_bounds(min(todo))[0], day_bounds(max(todo))[1], cutoffs, args.listing_cache_minutes)
            for day in todo:  # most recent first
                fetch_day(client, out, series, day, markets, cutoffs, args.limit_markets)
    except StopRequested as stop:
        log.warning("stopped: %s.  Finished days and staged markets are kept; re-run to resume.", stop)
        status = 3
    except AccessDenied as denied:
        log.error("access denied, not retrying: %s", denied)
        status = 4
    except ApiError as err:
        log.error("%s.  Finished days and staged markets are kept; re-run to resume.", err)
        status = 5
    finally:
        log.info("http: %s", client.summary())
        client.close()
    return status


# --------------------------------------------------------------------------- #
# stats
# --------------------------------------------------------------------------- #

PERCENTILES = (50.0, 90.0, 99.0, 99.9)


def load_days(out: Path, series: str, days: list[str] | None = None) -> pd.DataFrame:
    files = sorted((out / series).glob("[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9].parquet"))
    files = [f for f in files if is_open(series, dt.date.fromisoformat(f.stem)) and (days is None or f.stem in days)]
    if not files:
        return trades_to_frame([])
    return pd.concat([pd.read_parquet(f) for f in files], ignore_index=True)


def size_distribution(values: pd.Series) -> dict[str, float]:
    if not len(values):
        return {}
    arr = values.to_numpy(dtype="float64")
    dist = {f"p{p:g}": float(np.percentile(arr, p)) for p in PERCENTILES}
    dist["max"] = float(arr.max())
    dist["mean"] = float(arr.mean())
    return dist


def notional_concentration(notional: pd.Series) -> dict[str, float]:
    """Share of the total taker notional carried by the largest trades."""
    if not len(notional):
        return {}
    values = np.sort(notional.to_numpy(dtype="float64"))[::-1]
    total = float(values.sum())
    shares = {}
    for label, fraction in (("top_1pct_of_trades", 0.01), ("top_0.1pct_of_trades", 0.001)):
        shares[label] = float(values[: max(int(round(len(values) * fraction)), 1)].sum() / total) if total else 0.0
    return shares


def series_stats(out: Path, series: str) -> dict[str, Any]:
    frame = load_days(out, series)
    manifest = load_manifest(out, series)
    per_day: dict[str, Any] = {}
    if len(frame):
        grouped = frame.groupby(frame["created_time"].dt.strftime("%Y-%m-%d"))
        for day, part in grouped:
            per_day[day] = {
                "complete": bool(manifest.get(day, {}).get("complete", True)),
                "coverage_start": manifest.get(day, {}).get("coverage_start"),
                "trades": int(len(part)),
                "contracts": round(float(part["count"].sum()), 2),
                "taker_notional_usd": round(float(part["taker_notional_usd"].sum()), 2),
                "markets": int(part["ticker"].nunique()),
                "taker_yes_share_of_trades": round(float((part["taker_side"] == "yes").mean()), 4),
                "block_trades": int(part["is_block_trade"].sum()),
            }
    return {
        "series": series,
        "days": per_day,
        "trades": int(len(frame)),
        "contracts": round(float(frame["count"].sum()), 2),
        "taker_notional_usd": round(float(frame["taker_notional_usd"].sum()), 2),
        "size_contracts": size_distribution(frame["count"]),
        "size_taker_notional_usd": size_distribution(frame["taker_notional_usd"]),
        "taker_notional_share": notional_concentration(frame["taker_notional_usd"]),
        "taker_side_counts": {k: int(v) for k, v in frame["taker_side"].value_counts().items()},
        "block_trades": int(frame["is_block_trade"].sum()),
    }


def cmd_stats(args: argparse.Namespace) -> int:
    out = Path(args.out)
    report = [series_stats(out, s) for s in args.series]
    for stats in report:
        print(f"\n=== {stats['series']}: {stats['trades']:,} trades, {stats['contracts']:,.2f} contracts, "
              f"${stats['taker_notional_usd']:,.2f} taker notional, {stats['block_trades']} block trades ===")
        print(f"{'UTC day':<12}{'trades':>12}{'contracts':>18}{'taker notional $':>20}{'markets':>9}{'yes-taker %':>13}  coverage")
        for day, row in sorted(stats["days"].items(), reverse=True):
            coverage = "complete day" if row["complete"] else f"PARTIAL, complete from {row['coverage_start']}"
            print(f"{day:<12}{row['trades']:>12,}{row['contracts']:>18,.2f}{row['taker_notional_usd']:>20,.2f}"
                  f"{row['markets']:>9}{100 * row['taker_yes_share_of_trades']:>12.1f}%  {coverage}")
        for label, key in (("contracts per trade", "size_contracts"), ("taker notional $ per trade", "size_taker_notional_usd")):
            dist = stats[key]
            if dist:
                cells = "  ".join(f"{name}={value:,.4f}" for name, value in dist.items())
                print(f"{label:<28}{cells}")
        if stats["taker_notional_share"]:
            print("share of taker notional:    " + "  ".join(f"{k}={100 * v:.1f}%" for k, v in stats["taker_notional_share"].items()))
        print(f"taker_side counts: {stats['taker_side_counts']}")
    if args.json:
        write_json_atomic(report, Path(args.json))
    return 0


# --------------------------------------------------------------------------- #
# verify: what does taker_side mean?
# --------------------------------------------------------------------------- #


def fetch_candles(client: PoliteClient, series: str, ticker: str, start: dt.datetime, end: dt.datetime, cutoffs: Cutoffs) -> pd.DataFrame:
    """1-minute YES bid/ask candles of one market, indexed by ``end_period_ts`` (epoch seconds)."""
    params = {"start_ts": epoch(start), "end_ts": epoch(end), "period_interval": 1}
    path = f"/series/{series}/markets/{ticker}/candlesticks"
    if end < cutoffs.market_settled:
        path = f"/historical/markets/{ticker}/candlesticks"
    rows = []
    for candle in client.get_json(path, params).get("candlesticks") or []:
        row = {"end_ts": int(candle["end_period_ts"])}
        for side in ("yes_bid", "yes_ask"):
            for field in ("open", "low", "high", "close"):
                quote = candle.get(side) or {}
                value = quote.get(f"{field}_dollars", quote.get(field))  # the archive leaves out "_dollars"
                row[f"{side}_{field}"] = float(value) if value is not None else np.nan
        rows.append(row)
    return pd.DataFrame(rows).set_index("end_ts") if rows else pd.DataFrame()


def cmd_verify(args: argparse.Namespace) -> int:
    """Check on downloaded trades that taker_side == "yes" prints at the YES ask and "no" at the YES bid.

    Four independent tests:

    1. *Static quote*: in minutes during which neither the YES bid nor the YES ask
       moved (candle low == high for both) the quote is known exactly, so every
       print must sit on one of the two: on which one, by taker side?
    2. *Minute open*: trades in the first ``--open-window`` seconds of a minute are
       compared with the quote standing at the end of the previous 1-minute candle.
    3. *Candle range*: is the trade's YES price inside the minute's YES-ask range,
       and inside its YES-bid range?
    4. *Tape only*: for consecutive trades of one market with opposite taker sides
       less than ``--pair-window`` seconds apart, which one printed higher?
    """
    out = Path(args.out)
    client = PoliteClient(base_url=args.base_url, rps=args.rps, max_retries=args.max_retries, backoff_cap=args.backoff_cap)
    report: list[dict[str, Any]] = []
    try:
        cutoffs = get_cutoffs(client)
        for series in args.series:
            trades = load_days(out, series, args.day)
            trades = trades[~trades["is_block_trade"]]
            if not len(trades):
                log.warning("%s: no day files under %s, nothing to verify", series, out / series)
                continue
            # Sample the most active markets of the most recent day on disk, spread over the day.
            last_day = trades["created_time"].dt.strftime("%Y-%m-%d").max()
            recent = trades[trades["created_time"].dt.strftime("%Y-%m-%d") == last_day]
            counts = recent.groupby("ticker").size().sort_values(ascending=False)
            pool = counts.index[: args.markets * 4]
            step = max(len(pool) // args.markets, 1)
            tickers = list(pool[::step][: args.markets])
            parts = []
            for ticker in tickers:
                part = trades[trades["ticker"] == ticker].copy()
                lo = part["created_time"].min().to_pydatetime() - dt.timedelta(minutes=2)
                hi = part["created_time"].max().to_pydatetime() + dt.timedelta(minutes=2)
                candles = fetch_candles(client, series, ticker, lo, hi, cutoffs)
                if candles.empty:
                    log.warning("%s: no candles returned, skipped", ticker)
                    continue
                seconds = part["created_time"].astype("int64") / 1e9
                part["sec_into_minute"] = seconds % 60
                # A candle covers (end_ts - 60, end_ts]; a trade exactly on the boundary belongs to the candle ending there.
                part["candle_end"] = (np.ceil(seconds / 60) * 60).astype("int64")
                own = candles.reindex(part["candle_end"]).reset_index(drop=True)
                prev = candles.reindex(part["candle_end"] - 60).reset_index(drop=True)
                part = part.reset_index(drop=True)
                for column in ("yes_bid_low", "yes_bid_high", "yes_ask_low", "yes_ask_high"):
                    part[column] = own[column]
                part["prev_bid_close"] = prev["yes_bid_close"]
                part["prev_ask_close"] = prev["yes_ask_close"]
                parts.append(part)
                log.info("%s: %d trades, %d one-minute candles", ticker, len(part), len(candles))
            if not parts:
                continue
            sample = pd.concat(parts, ignore_index=True)
            result = taker_side_report(sample, args.open_window, args.pair_window)
            result.update({"series": series, "markets": tickers, "trades": int(len(sample))})
            report.append(result)
            print_taker_side_report(result)
    except (AccessDenied, ApiError) as err:
        log.error("%s", err)
        return 5
    finally:
        log.info("http: %s", client.summary())
        client.close()
    if args.json:
        write_json_atomic(report, Path(args.json))
    return 0


def taker_side_report(sample: pd.DataFrame, open_window: float, pair_window: float) -> dict[str, Any]:
    eps = 1e-9
    result: dict[str, Any] = {"open_window_s": open_window, "pair_window_s": pair_window, "by_side": {}}
    for side in ("yes", "no"):
        part = sample[sample["taker_side"] == side]
        ranged = part.dropna(subset=["yes_ask_low", "yes_bid_low"])
        in_ask = (ranged["yes_price"] >= ranged["yes_ask_low"] - eps) & (ranged["yes_price"] <= ranged["yes_ask_high"] + eps)
        in_bid = (ranged["yes_price"] >= ranged["yes_bid_low"] - eps) & (ranged["yes_price"] <= ranged["yes_bid_high"] + eps)
        static = ranged[
            (ranged["yes_ask_low"] == ranged["yes_ask_high"])
            & (ranged["yes_bid_low"] == ranged["yes_bid_high"])
            & (ranged["yes_ask_low"] > ranged["yes_bid_low"] + eps)
        ]
        static_at_ask = (static["yes_price"] - static["yes_ask_low"]).abs() < eps
        static_at_bid = (static["yes_price"] - static["yes_bid_low"]).abs() < eps
        at_open = part[(part["sec_into_minute"] > 0) & (part["sec_into_minute"] <= open_window)]
        at_open = at_open.dropna(subset=["prev_bid_close", "prev_ask_close"])
        at_open = at_open[at_open["prev_ask_close"] > at_open["prev_bid_close"] + eps]  # need a real spread
        d_ask = at_open["yes_price"] - at_open["prev_ask_close"]
        d_bid = at_open["yes_price"] - at_open["prev_bid_close"]
        closer_ask = d_ask.abs() < d_bid.abs() - eps
        closer_bid = d_bid.abs() < d_ask.abs() - eps
        result["by_side"][side] = {
            "trades": int(len(part)),
            "static_quote_trades": int(len(static)),
            "static_quote_at_yes_ask": int(static_at_ask.sum()),
            "static_quote_at_yes_bid": int(static_at_bid.sum()),
            "static_quote_elsewhere": int((~static_at_ask & ~static_at_bid).sum()),
            "range_test_trades": int(len(ranged)),
            "inside_ask_range_only": int((in_ask & ~in_bid).sum()),
            "inside_bid_range_only": int((in_bid & ~in_ask).sum()),
            "share_inside_minute_yes_ask_range": float(in_ask.mean()) if len(ranged) else None,
            "share_inside_minute_yes_bid_range": float(in_bid.mean()) if len(ranged) else None,
            "share_inside_ask_range_only": float((in_ask & ~in_bid).mean()) if len(ranged) else None,
            "share_inside_bid_range_only": float((in_bid & ~in_ask).mean()) if len(ranged) else None,
            "minute_open_trades": int(len(at_open)),
            "minute_open_share_closer_to_prev_yes_ask": float(closer_ask.mean()) if len(at_open) else None,
            "minute_open_share_closer_to_prev_yes_bid": float(closer_bid.mean()) if len(at_open) else None,
            "minute_open_share_exactly_at_prev_yes_ask": float((d_ask.abs() < eps).mean()) if len(at_open) else None,
            "minute_open_share_exactly_at_prev_yes_bid": float((d_bid.abs() < eps).mean()) if len(at_open) else None,
            "minute_open_median_yes_price_minus_prev_yes_ask": float(d_ask.median()) if len(at_open) else None,
            "minute_open_median_yes_price_minus_prev_yes_bid": float(d_bid.median()) if len(at_open) else None,
            "minute_open_median_taker_price_minus_prev_same_side_ask": None,
        }
        if len(at_open):
            # The ask of the taker's own side: YES ask for "yes", NO ask = 1 - YES bid for "no".
            own_ask = at_open["prev_ask_close"] if side == "yes" else 1.0 - at_open["prev_bid_close"]
            result["by_side"][side]["minute_open_median_taker_price_minus_prev_same_side_ask"] = float(
                (at_open["taker_price"] - own_ask).median()
            )

    # Tape-only test: adjacent prints of one market with opposite aggressor sides.
    tape = sample.sort_values(["ticker", "created_time", "trade_id"], kind="stable").reset_index(drop=True)
    nxt = tape.shift(-1)
    gap = (nxt["created_time"] - tape["created_time"]).dt.total_seconds()
    pair = (tape["ticker"] == nxt["ticker"]) & (tape["taker_side"] != nxt["taker_side"]) & (gap <= pair_window)
    first, second = tape[pair], nxt[pair]
    yes_px = np.where(first["taker_side"] == "yes", first["yes_price"], second["yes_price"])
    no_px = np.where(first["taker_side"] == "no", first["yes_price"], second["yes_price"])
    n_pairs = int(pair.sum())
    result["opposite_side_pairs"] = {
        "pairs": n_pairs,
        "share_yes_taker_printed_higher": float((yes_px > no_px + eps).mean()) if n_pairs else None,
        "share_equal": float((np.abs(yes_px - no_px) <= eps).mean()) if n_pairs else None,
        "share_yes_taker_printed_lower": float((yes_px < no_px - eps).mean()) if n_pairs else None,
        "median_yes_price_gap": float(np.median(yes_px - no_px)) if n_pairs else None,
    }
    return result


def print_taker_side_report(result: dict[str, Any]) -> None:
    def pct(value: float | None) -> str:
        return "   n/a" if value is None else f"{100 * value:5.1f}%"

    def usd(value: float | None) -> str:
        return "n/a" if value is None else f"{value:+.4f}"

    print(f"\n=== taker_side check, {result['series']}: {result['trades']:,} trades in {len(result['markets'])} markets ===")
    print("markets:", ", ".join(result["markets"]))
    for side, row in result["by_side"].items():
        print(f"\ntaker_side == {side!r}: {row['trades']:,} trades")
        print(f"  minutes with an unchanged quote and a spread ({row['static_quote_trades']:,} trades): "
              f"{row['static_quote_at_yes_ask']:,} at the YES ask, {row['static_quote_at_yes_bid']:,} at the YES bid, "
              f"{row['static_quote_elsewhere']:,} elsewhere")
        print(f"  first {result['open_window_s']:g}s of a minute vs the quote closing the previous minute ({row['minute_open_trades']:,} trades, spread > 0):")
        print(f"    closer to YES ask {pct(row['minute_open_share_closer_to_prev_yes_ask'])}   closer to YES bid {pct(row['minute_open_share_closer_to_prev_yes_bid'])}")
        print(f"    exactly at YES ask {pct(row['minute_open_share_exactly_at_prev_yes_ask'])}  exactly at YES bid {pct(row['minute_open_share_exactly_at_prev_yes_bid'])}")
        print(f"    median yes_price - YES ask {usd(row['minute_open_median_yes_price_minus_prev_yes_ask'])}, "
              f"median yes_price - YES bid {usd(row['minute_open_median_yes_price_minus_prev_yes_bid'])}, "
              f"median taker_price - ask of the taker's own side {usd(row['minute_open_median_taker_price_minus_prev_same_side_ask'])}")
        print(f"  yes_price inside the minute's YES-ask range {pct(row['share_inside_minute_yes_ask_range'])}, "
              f"inside its YES-bid range {pct(row['share_inside_minute_yes_bid_range'])}; "
              f"inside the ask range only: {row['inside_ask_range_only']:,} trades, inside the bid range only: {row['inside_bid_range_only']:,} trades")
    pairs = result["opposite_side_pairs"]
    print(f"\nadjacent prints with opposite taker sides <= {result['pair_window_s']:g}s apart ({pairs['pairs']:,} pairs): "
          f"yes-taker print higher {pct(pairs['share_yes_taker_printed_higher'])}, equal {pct(pairs['share_equal'])}, "
          f"lower {pct(pairs['share_yes_taker_printed_lower'])}; median yes_price gap {usd(pairs['median_yes_price_gap'])}")


# --------------------------------------------------------------------------- #
# CLI
# --------------------------------------------------------------------------- #


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Download Kalshi's public trade tape per series and UTC day (parquet).",
        formatter_class=argparse.ArgumentDefaultsHelpFormatter,
    )
    parser.add_argument("-v", "--verbose", action="store_true", help="debug logging")
    sub = parser.add_subparsers(dest="command", required=True)

    def common(p: argparse.ArgumentParser) -> None:
        p.add_argument("--series", nargs="+", required=True, metavar="TICKER", help="series ticker(s), e.g. KXBTC15M KXBTCD")
        p.add_argument("--out", default="data/kalshi/trades", help="output root directory")

    def http(p: argparse.ArgumentParser) -> None:
        p.add_argument("--rps", type=float, default=2.0, help=f"maximum requests per second (<= {MAX_RPS:g})")
        p.add_argument("--max-retries", type=int, default=20, help="retries per request on 429 / 5xx / network errors")
        p.add_argument("--backoff-cap", type=float, default=30.0, help="longest wait in seconds between two retries")
        p.add_argument("--base-url", default=API_BASE, help="API base URL")

    fetch = sub.add_parser("fetch", help="download trades", formatter_class=argparse.ArgumentDefaultsHelpFormatter)
    common(fetch)
    http(fetch)
    fetch.add_argument("--days", type=int, default=10, help="number of most recent full UTC days (ignored with --start/--end)")
    fetch.add_argument("--start", metavar="YYYY-MM-DD", help="first UTC day (with --end; overrides --days)", default=argparse.SUPPRESS)
    fetch.add_argument("--end", metavar="YYYY-MM-DD", help="last UTC day (yesterday when omitted)", default=argparse.SUPPRESS)
    fetch.add_argument("--max-minutes", type=float, default=0.0, help="stop cleanly after this many minutes (0 = no limit)")
    fetch.add_argument("--listing-cache-minutes", type=float, default=90.0,
                       help="reuse a market listing made less than this many minutes ago (0 = always list again)")
    fetch.add_argument("--limit-markets", type=int, help="fetch at most N markets per day and leave the day unfinished (smoke test)")
    fetch.add_argument("--force", action="store_true", help="re-download days that are already on disk")
    fetch.set_defaults(func=cmd_fetch)

    stats = sub.add_parser("stats", help="summarise the day files on disk", formatter_class=argparse.ArgumentDefaultsHelpFormatter)
    common(stats)
    stats.add_argument("--json", help="also write the summary to this JSON file")
    stats.set_defaults(func=cmd_stats)

    verify = sub.add_parser("verify", help="check the meaning of taker_side against 1-minute quote candles",
                            formatter_class=argparse.ArgumentDefaultsHelpFormatter)
    common(verify)
    http(verify)
    verify.add_argument("--day", nargs="+", metavar="YYYY-MM-DD", help="restrict to these day files (default: all, sampling the latest)")
    verify.add_argument("--markets", type=int, default=8, help="number of markets to sample")
    verify.add_argument("--open-window", type=float, default=1.0, help="seconds after a minute boundary used for the minute-open test")
    verify.add_argument("--pair-window", type=float, default=0.5, help="maximum gap in seconds between opposite-side prints")
    verify.add_argument("--json", help="also write the result to this JSON file")
    verify.set_defaults(func=cmd_verify)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)-7s %(message)s",
        datefmt="%Y-%m-%dT%H:%M:%SZ",
        stream=sys.stderr,
    )
    logging.Formatter.converter = time.gmtime
    logging.getLogger("httpx").setLevel(logging.WARNING)
    logging.getLogger("httpcore").setLevel(logging.WARNING)
    if getattr(args, "rps", 1.0) > MAX_RPS or getattr(args, "rps", 1.0) <= 0:
        raise SystemExit(f"--rps must be in (0, {MAX_RPS:g}]")
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
