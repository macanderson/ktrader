#!/usr/bin/env python3
"""Download Kalshi's hourly Bitcoin ladders: KXBTCD thresholds and KXBTC range buckets.

What is fetched
---------------
All data comes from Kalshi's public, unauthenticated market-data REST API
(``https://api.elections.kalshi.com/trade-api/v2``, documented at
https://docs.kalshi.com). No API key is needed and none is sent.

1. ``kxbtcd_events.parquet`` - the settlement series. One row per settled KXBTCD
   event ("Bitcoin price above/below at <hour>"): when it opened and closed and the
   official ``expiration_value``, Kalshi's average of the sixty CF Benchmarks BRTI
   prints of the last minute before the close (a simple average since 2025-03-19;
   before that the rules excluded the top and bottom 20% of the sixty values).
   Where the whole ladder is on disk the row also has its shape (number of
   strikes, lowest / highest strike, spacing) and the bracket implied by the
   results alone (``highest_yes_strike`` < value <= ``lowest_no_strike``).
2. ``kxbtcd_markets_recent.parquet`` - every strike of every KXBTCD event that
   closed in the last ``--btcd-days`` full UTC days (default 30).
3. ``kxbtcd_candles_1m_recent.parquet`` - 1-minute candlesticks (yes bid / ask
   OHLC, trade price OHLC, volume, open interest) for the strikes within
   ``--btcd-band`` dollars (default 1500) of each event's settlement value.
4. ``kxbtc_markets_recent.parquet`` / ``kxbtc_candles_1m_recent.parquet`` - the
   same for the KXBTC range buckets over ``--btc-days`` days (default 7) and a
   ``--btc-band`` of 1000 dollars (distance from the settlement value to the
   bucket; 0 for the bucket that contains it).

How it is fetched (and why)
---------------------------
Kalshi splits its data into a *live* tier and a *historical* tier
(``GET /historical/cutoff``; about six weeks of settled markets stay live).
Unauthenticated callers share a per-IP token bucket (600 tokens, refilled at 200
per second) in which a list request costs 100 tokens whatever its page size and a
candlestick request 50, so the script minimises the *number* of requests:

* Live-tier ladders come from ``GET /events?with_nested_markets=true``: one
  request returns ``--events-page-size`` events with all of their ~190 strikes.
  When the bucket is too busy for list requests the events of the window are
  fetched by name instead (``GET /events/{ticker}``, one cheap request each; an
  event ticker is ``<SERIES>-<YY><MON><DD><HH>`` in US Eastern time).
* Events are enumerated with plain ``GET /events`` (200 per request).
* Archived events have no nested markets and the archive offers no "one market
  per event" query, so the settlement value is read by *probing*: strikes sit on
  a fixed dollar grid (...999.99) and a ladder is centred on spot, hence
  ``<event>-T<a grid strike near the neighbouring settlement>`` almost always
  exists. ``GET /historical/markets?tickers=...`` accepts tickers of many events
  at once, so 20 to 60 events are resolved per request. Up to early 2025 only one
  market of an event carries the value - the highest strike that resolved "yes" -
  so events without a value are probed again on the $250 strike lattice around
  the settlement of the nearest hour already known. What is still open after
  that is listed whole, one event per request.
* The shape of archived ladders is sampled: one whole event per ISO week and
  event type (``--archive-samples``).
* Candles use ``GET /markets/candlesticks`` (up to 100 tickers and 10,000
  candlestick periods per request): two consecutive hourly events fit in one call.

Candlestick semantics: ``ts`` is ``end_period_ts``, the *end* of the one-minute
period (a market open 19:00-20:00 has candles 19:01 ... 20:00). The API only
emits a candle for minutes in which the book or the tape changed, so a missing
minute means "unchanged": forward-fill the previous ``*_close`` quotes and use
zero volume. Trade-price columns are NaN in minutes without a trade. Candles
after a market's close (the book being cleared) are dropped.

Being a good citizen
--------------------
One connection, a fixed pace (``--rps``, default 2 and never above 3 requests per
second), exponential backoff with jitter on 429 / 5xx (honouring ``Retry-After``
and the bucket's ``X-RateLimit-*`` headers) and an adaptive slow-down, to a third
of the pace, while the shared bucket is contended. 401 / 403 / 451 are treated as
"access denied": the script stops and reports, it never works around an access
control.

Resume
------
Every stage checkpoints under ``<out-dir>/_state_kalshi_hourly/`` (event pages
with their cursor, ladder pages, probed settlements and what has been asked
already, one candle file per answered request and per finished UTC day).
Re-running the same command continues where the previous run stopped and only
asks the API for what is missing; ``--fresh`` discards the checkpoints and
``events --offline`` rebuilds the settlement table from them without a request.

Usage
-----
    uv run --with httpx --with pandas --with pyarrow \\
        python research/fetch/kalshi_hourly.py all
    python research/fetch/kalshi_hourly.py btcd --btcd-days 3     # recent ladders + candles only
    python research/fetch/kalshi_hourly.py events                 # settlement series only
    python research/fetch/kalshi_hourly.py stats                  # sanity statistics from disk

Output conventions: timestamps are ``datetime64[ns, UTC]``; prices (dollars per
contract, 0-1), strikes (dollars) and sizes (contracts) are ``float64``.
"""

from __future__ import annotations

import argparse
import bisect
import json
import logging
import math
import os
import random
import re
import shutil
import sys
import time
import zlib
from collections.abc import Callable
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import httpx
import pandas as pd

BASE_URL = "https://api.elections.kalshi.com/trade-api/v2"
USER_AGENT = "research-fetch/1.0 (python-httpx)"
MAX_RPS = 3.0  # hard ceiling, whatever --rps says
EVENTS_PAGE_MAX = 200  # documented maximum of GET /events
MARKETS_PAGE_MAX = 1000  # documented maximum of GET /markets
CANDLE_MAX_TICKERS = 100  # documented cap of GET /markets/candlesticks
CANDLE_MAX_PERIODS = 10_000  # documented cap: minutes x tickers per request
CANDLE_PERIOD_BUDGET = 9_500  # what we actually ask for (margin for off-by-one)
STATE_DIRNAME = "_state_kalshi_hourly"

log = logging.getLogger("kalshi_hourly")


# --------------------------------------------------------------------------- HTTP


class AccessDenied(RuntimeError):
    """The host answered 401 / 403 / 451: stop, never work around it."""


class GiveUp(RuntimeError):
    """A request kept failing after all retries."""


class OutOfTime(GiveUp):
    """The ``--time-budget-min`` deadline passed while a request was still being retried."""


class Http:
    """Single-connection, paced GET client with backoff.

    Pace: at most ``rps`` requests per second. Every 429 stretches the gap
    between requests (multiplicatively, up to 3x) and every success relaxes it
    again, so the script yields when other clients share the same IP budget.
    """

    def __init__(self, base_url: str, rps: float, max_retries: int, timeout: float, deadline: float | None = None) -> None:
        self.base_url = base_url.rstrip("/")
        self.deadline = deadline  # time.monotonic() value after which a failing request is no longer retried
        self.base_gap = 1.0 / min(max(rps, 0.05), MAX_RPS)
        self.slowdown = 1.0
        self.max_retries = max_retries
        self._last = 0.0
        self._client = httpx.Client(
            timeout=timeout,
            headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
            limits=httpx.Limits(max_connections=1, max_keepalive_connections=1),
        )
        self.n_requests = 0
        self.n_throttled = 0
        self.n_errors = 0
        self.n_bytes = 0
        self.t_start = time.monotonic()

    def close(self) -> None:
        self._client.close()

    def _pace(self) -> None:
        wait = self._last + self.base_gap * self.slowdown - time.monotonic()
        if wait > 0:
            time.sleep(wait)

    def get(self, path: str, params: dict[str, Any] | None = None, *, max_retries: int | None = None,
            missing_ok: bool = False) -> dict[str, Any] | None:
        """GET ``path`` and return the decoded JSON body (``None`` for a 404 when ``missing_ok``)."""
        url = self.base_url + path
        max_retries = self.max_retries if max_retries is None else max_retries
        attempt = 0
        while True:
            self._pace()
            status, hinted, detail = 0, 0.0, ""
            try:
                self._last = time.monotonic()
                self.n_requests += 1
                resp = self._client.get(url, params=params)
                status = resp.status_code
                self.n_bytes += len(resp.content)
                if status == 200:
                    self.slowdown = max(1.0, self.slowdown * 0.8)
                    return resp.json()
                detail = resp.text[:300]
                hinted = max(_retry_after_seconds(resp.headers.get("Retry-After")) or 0.0,
                             _bucket_wait_seconds(resp.headers) or 0.0)
            except (httpx.TransportError, json.JSONDecodeError) as exc:  # network trouble or a cut-off body: retry
                status, detail = 0, f"{type(exc).__name__}: {exc}"
            if status in (401, 403, 451):
                raise AccessDenied(f"HTTP {status} from {url}: {detail}")
            if status == 404 and missing_ok:
                return None
            if status and status != 429 and status < 500:
                raise RuntimeError(f"HTTP {status} from {url} params={params}: {detail}")
            # 429, 5xx or a transport error: back off and retry.
            attempt += 1
            if status == 429:
                self.n_throttled += 1
                self.slowdown = min(3.0, self.slowdown * 1.25)
            else:
                self.n_errors += 1
            if attempt > max_retries:
                raise GiveUp(f"gave up on {url} after {attempt - 1} retries: HTTP {status} {detail}")
            # Wait as long as the headers ask, and then a time that doubles up to a minute, with
            # some randomness: the bucket is shared, and asking while it is empty only empties it.
            wait = hinted + min(60.0, 2.0 ** (attempt - 1)) * random.uniform(0.7, 1.3)
            if self.deadline is not None and time.monotonic() + wait > self.deadline:
                raise OutOfTime(f"time budget reached while retrying {url} (HTTP {status or 'error'})")
            level = logging.DEBUG if (status == 429 and attempt <= 4) else logging.WARNING
            log.log(level, "HTTP %s on %s (try %d), waiting %.1fs %s", status or "ERR", path, attempt, wait, detail[:120])
            time.sleep(wait)

    def summary(self) -> str:
        dt = max(time.monotonic() - self.t_start, 1e-9)
        return (
            f"{self.n_requests} requests in {dt / 60:.1f} min ({self.n_requests / dt:.2f}/s), "
            f"{self.n_throttled} throttled (429), {self.n_errors} errors, {self.n_bytes / 1e6:.1f} MB"
        )


def _bucket_wait_seconds(headers: Any) -> float | None:
    """Seconds until the token bucket can pay for the rejected request (from X-RateLimit-*)."""
    try:
        limit, remaining = float(headers["x-ratelimit-limit"]), float(headers["x-ratelimit-remaining"])
        reset, cost = float(headers["x-ratelimit-reset"]), float(headers["x-ratelimit-cost"])
    except (KeyError, ValueError):
        return None
    if reset <= 0 or limit <= remaining:
        return 0.0
    return max(0.0, (cost - remaining) * reset / (limit - remaining))


def _retry_after_seconds(value: str | None) -> float | None:
    if not value:
        return None
    try:
        return max(0.0, float(value))
    except ValueError:
        try:
            when = datetime.strptime(value, "%a, %d %b %Y %H:%M:%S %Z").replace(tzinfo=timezone.utc)
            return max(0.0, (when - datetime.now(timezone.utc)).total_seconds())
        except ValueError:
            return None


# ------------------------------------------------------------------------ helpers


def fnum(value: Any) -> float:
    """Kalshi fixed-point string / number -> float (NaN when empty or not numeric)."""
    if value is None or value == "":
        return math.nan
    try:
        return float(value)
    except (TypeError, ValueError):
        return math.nan


def to_utc_ns(values: Any) -> Any:
    """ISO-8601 strings (or datetimes) -> timezone-aware datetime64[ns, UTC]."""
    return pd.to_datetime(values, utc=True, format="ISO8601").astype("datetime64[ns, UTC]")


def epoch(ts_iso: str | None) -> int | None:
    if not ts_iso:
        return None
    return int(datetime.fromisoformat(ts_iso.replace("Z", "+00:00")).timestamp())


def write_parquet(df: pd.DataFrame, path: Path) -> None:
    """Atomic parquet write (tmp file + rename) so an interrupted run never leaves half a file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    df.to_parquet(tmp, index=False, engine="pyarrow", compression="zstd")
    os.replace(tmp, path)


def read_parts(folder: Path) -> pd.DataFrame:
    files = sorted(folder.glob("*.parquet")) if folder.exists() else []
    if not files:
        return pd.DataFrame()
    return pd.concat([pd.read_parquet(f) for f in files], ignore_index=True)


def load_json(path: Path) -> dict[str, Any]:
    try:
        return json.loads(path.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return {}


def save_json(path: Path, obj: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(obj))
    os.replace(tmp, path)


MARKET_TIME_COLS = ["open_time", "close_time", "created_time", "settlement_ts"]


def market_row(m: dict[str, Any], series: str) -> dict[str, Any]:
    """Flatten one API market object into the columns we keep."""
    return {
        "ticker": m["ticker"],
        "event_ticker": m["event_ticker"],
        "series_ticker": series,
        "strike_type": m.get("strike_type") or "",
        "floor_strike": fnum(m.get("floor_strike")),
        "cap_strike": fnum(m.get("cap_strike")),
        "open_time": m.get("open_time"),
        "close_time": m.get("close_time"),
        "created_time": m.get("created_time"),
        "settlement_ts": m.get("settlement_ts"),
        "status": m.get("status") or "",
        "result": m.get("result") or "",
        "expiration_value": fnum(m.get("expiration_value")),
        "volume": fnum(m.get("volume_fp")),
        "open_interest": fnum(m.get("open_interest_fp")),
        "last_price": fnum(m.get("last_price_dollars")),
        "settlement_value": fnum(m.get("settlement_value_dollars")),
    }


def markets_frame(rows: list[dict[str, Any]]) -> pd.DataFrame:
    df = pd.DataFrame(rows)
    if df.empty:
        return df
    for col in MARKET_TIME_COLS:
        df[col] = to_utc_ns(df[col])
    return df


def strike_distance(df: pd.DataFrame, value: pd.Series) -> pd.Series:
    """Dollar distance between the settlement value and each market's strike region.

    Range buckets (``between``): 0 inside the bucket, else the distance to its
    nearer edge. In a series of buckets the two tail markets (``less`` /
    ``greater``) are open-ended regions; in a series of pure thresholds (KXBTCD)
    the distance is simply the one to the strike.
    """
    floor, cap = df["floor_strike"], df["cap_strike"]
    lo = floor.where(floor.notna(), cap)
    hi = cap.where(cap.notna(), floor)
    below = (lo - value).clip(lower=0)  # settlement under the region
    above = (value - hi).clip(lower=0)  # settlement over the region
    if (df["strike_type"] == "between").any():
        below = below.where(df["strike_type"] != "less", 0.0)
        above = above.where(df["strike_type"] != "greater", 0.0)
    return below + above


# ------------------------------------------------------------ event enumeration


def walk_events(
    http: Http,
    series: str,
    *,
    nested: bool,
    page_size: int,
    state_path: Path,
    known: set[str],
    walked: set[str],
    on_page: Callable[[list[dict[str, Any]]], None],
    stop_before_ts: int | None,
    patience: int | None = None,
) -> None:
    """Walk the settled events of ``series`` newest-first, resumably.

    ``GET /events`` only pages from the newest event backwards, so the checkpoint
    keeps two kinds of resume points:

    * ``tail`` - how deep the listing has been walked without gaps (cursor and
      oldest close time reached). It is continued when a run wants older events.
    * ``heads`` - cursors of walks that started at the top to pick up events that
      settled since the previous run and were interrupted before they met stored
      events. They are finished first, so an interruption never leaves a hole.

    A head walk stops at the first page that contains an event of ``walked``: the stored events that came from such
    walks, so that everything older is stored too. ``known`` holds every stored event. One that was fetched by its
    name says nothing about its neighbours.
    """
    state = load_json(state_path)
    heads: list[str] = list(state.get("heads") or [])
    tail: dict[str, Any] | None = state.get("tail")
    params: dict[str, Any] = {"series_ticker": series, "status": "settled", "limit": page_size}
    if nested:
        params["with_nested_markets"] = "true"
    label = f"{series} events{' + markets' if nested else ''}"
    pages = 0

    def save() -> None:
        save_json(state_path, {**state, "heads": heads, "tail": tail})

    def fetch(cursor: str | None) -> tuple[bool, str, int | None]:
        """Fetch and store one page; returns (overlaps walked events, next cursor, oldest close)."""
        nonlocal pages
        data = http.get("/events", {**params, **({"cursor": cursor} if cursor else {})}, max_retries=patience) or {}
        events = data.get("events") or []
        fresh = [e for e in events if e["event_ticker"] not in known]
        if fresh:
            on_page(fresh)
            known.update(e["event_ticker"] for e in fresh)
        overlap = any(e["event_ticker"] in walked for e in events)
        walked.update(e["event_ticker"] for e in events)
        stamps = [t for t in (epoch(e.get("strike_date")) for e in events) if t is not None]
        oldest = min(stamps) if stamps else None
        pages += 1
        log.info("%s: page %d, %d new of %d, oldest close %s", label, pages, len(fresh), len(events),
                 datetime.fromtimestamp(oldest, timezone.utc).strftime("%Y-%m-%d %H:%M") if oldest else "-")
        return overlap, (data.get("cursor") or "") if events else "", oldest

    def deep_enough(oldest: int | None) -> bool:
        return stop_before_ts is not None and oldest is not None and oldest < stop_before_ts

    def head_walk(cursor: str | None) -> None:
        nonlocal tail
        while True:
            overlap, nxt, oldest = fetch(cursor)
            if cursor in heads:
                heads.remove(cursor)
            if not nxt or deep_enough(oldest):
                if tail is None or not overlap:  # this walk is now the gap-free frontier
                    tail = {"cursor": nxt, "reached_ts": oldest, "exhausted": not nxt}
                save()
                return
            if overlap:
                if tail is None:  # the walk before saved no resume point: nothing says the deeper pages are stored
                    tail = {"cursor": nxt, "reached_ts": oldest, "exhausted": not nxt}
                save()
                return
            cursor = nxt
            heads.append(cursor)
            save()

    head_walk(None)
    for cursor in list(heads):
        head_walk(cursor)
    while tail and not tail.get("exhausted") and tail.get("cursor") and not deep_enough(tail.get("reached_ts")):
        _, nxt, oldest = fetch(tail["cursor"])
        tail = {"cursor": nxt, "reached_ts": oldest if oldest is not None else tail.get("reached_ts"), "exhausted": not nxt}
        save()


_TICKER_TIME = re.compile(r"-(\d{2})([A-Z]{3})(\d{2})-?(\d{2})(EST)?")


def ticker_close_time(event_ticker: str) -> Any:
    """Scheduled close encoded in an event ticker (``...-26DEC2714`` = Dec 27 2026, 14:00 US Eastern), in UTC.

    When the clocks go back an hour comes twice, and the second event of that name ends in ``EST`` (``...-26NOV0101EST``).
    """
    match = _TICKER_TIME.search(event_ticker)
    if not match:
        return pd.NaT
    try:
        local = datetime.strptime("".join((match.group(1), match.group(2).title(), match.group(3), match.group(4))), "%y%b%d%H")
    except ValueError:
        return pd.NaT
    return pd.Timestamp(local.replace(tzinfo=ZoneInfo("America/New_York"), fold=1 if match.group(5) else 0)).tz_convert("UTC")


def _tidy_event_list(events: pd.DataFrame) -> pd.DataFrame:
    """De-duplicate, and date the few events without ``strike_date`` (the 2024 ``BTCD-...`` ones) from their ticker."""
    events = events.drop_duplicates("event_ticker", keep="last").reset_index(drop=True)
    undated = events["strike_date"].isna()
    if undated.any():
        derived = pd.Series([ticker_close_time(t) for t in events.loc[undated, "event_ticker"]], index=events.index[undated])
        events["strike_date"] = events["strike_date"].where(~undated, to_utc_ns(derived).reindex(events.index))
    events["strike_date"] = events["strike_date"].astype("datetime64[ns, UTC]")
    return events.sort_values("strike_date").reset_index(drop=True)


def fetch_event_list(http: Http | None, series: str, state_dir: Path, patience: int | None = None) -> pd.DataFrame:
    """All settled events of a series (ticker, title, scheduled close), cached on disk.

    With ``http=None`` (``--offline``) the checkpointed list is returned as is. When a
    list is already on disk, a refresh gives up after ``patience`` consecutive 429s.
    """
    parts = state_dir / f"events_{series}"
    cached = read_parts(parts)
    known = set(cached["event_ticker"]) if not cached.empty else set()
    if http is None:
        if cached.empty:
            raise RuntimeError(f"{series}: no checkpointed event list to work from offline")
        return _tidy_event_list(cached)

    def on_page(events: list[dict[str, Any]]) -> None:
        rows = [
            {
                "event_ticker": e["event_ticker"],
                "series_ticker": e.get("series_ticker") or series,
                "title": e.get("title") or "",
                "sub_title": e.get("sub_title") or "",
                "strike_date": e.get("strike_date"),
                "cadence": (e.get("product_metadata") or {}).get("cadence") or "",
            }
            for e in events
        ]
        df = pd.DataFrame(rows)
        df["strike_date"] = to_utc_ns(df["strike_date"])
        write_parquet(df, parts / f"part_{time.time_ns()}.parquet")

    walk_events(http, series, nested=False, page_size=EVENTS_PAGE_MAX, state_path=state_dir / f"events_{series}.json",
                known=known, walked=set(known), on_page=on_page, stop_before_ts=None, patience=patience if known else None)
    return _tidy_event_list(read_parts(parts))


def hourly_event_ticker(series: str, close_ts: int) -> str:
    """Ticker of the event closing at ``close_ts``: ``<SERIES>-<YY><MON><DD><HH>`` in US Eastern time.

    The hour that the clock change in autumn repeats has ``EST`` at the end."""
    eastern = datetime.fromtimestamp(close_ts, ZoneInfo("America/New_York"))
    return f"{series}-{eastern:%y}{eastern:%b}{eastern:%d}{eastern:%H}{'EST' if eastern.fold else ''}".upper()


def fetch_ladders_by_event(http: Http, series: str, parts: Path, known: set[str], start_ts: int, end_ts: int) -> bool:
    """Fallback ladder download: ask for each hourly event of [start_ts, end_ts) by name, newest first.

    ``GET /events/{ticker}?with_nested_markets=true`` is a cheap request, so it
    still gets through when a busy shared rate-limit bucket starves the 10x
    dearer list requests. An hour without an event (Kalshi's weekly maintenance
    window) answers 404 and is skipped; events not fully settled yet are left
    for the next run. Returns True when every hour of the range is accounted for.
    """
    hours = range((end_ts - 1) // 3600 * 3600, start_ts - 1, -3600)
    tickers = [t for t in dict.fromkeys(hourly_event_ticker(series, h) for h in hours) if t not in known]
    log.info("%s: fetching %d events one by one (hourly schedule %s .. %s)", series, len(tickers),
             datetime.fromtimestamp(start_ts, timezone.utc).strftime("%Y-%m-%d %H:%M"),
             datetime.fromtimestamp(end_ts, timezone.utc).strftime("%Y-%m-%d %H:%M"))
    buffer: list[dict[str, Any]] = []
    unsettled = 0

    def flush() -> None:
        if buffer:
            write_parquet(markets_frame(buffer), parts / f"byevent_{time.time_ns()}.parquet")
            buffer.clear()

    try:
        for n, ticker in enumerate(tickers, start=1):
            data = http.get(f"/events/{ticker}", {"with_nested_markets": "true"}, missing_ok=True)
            markets = ((data or {}).get("event") or {}).get("markets") or (data or {}).get("markets") or []
            if markets and all(m.get("status") == "finalized" for m in markets):
                buffer.extend(market_row(m, series) for m in markets)
                known.add(ticker)
            elif markets:
                unsettled += 1
            if n % 24 == 0 or n == len(tickers):
                flush()
                log.info("%s events one by one: %d/%d (last %s) | %s", series, n, len(tickers), ticker, http.summary())
    finally:
        flush()
    return unsettled == 0


def fetch_live_ladders(http: Http, series: str, state_dir: Path, stop_before_ts: int, until_ts: int, page_size: int,
                       patience: int) -> pd.DataFrame:
    """Every market of every settled live-tier event that closed in [stop_before_ts, until_ts) or later.

    Nothing is requested when the checkpoint already covers that range. If the
    list requests are starved (``patience`` consecutive 429s), the events of the
    range are fetched one by one instead.
    """
    parts = state_dir / f"ladders_{series}"
    state_path = state_dir / f"ladders_{series}.json"
    cached = read_parts(parts)
    known = set(cached["event_ticker"]) if not cached.empty else set()
    state = load_json(state_path)
    tail = state.get("tail") or {}
    walked = (bool(tail) and not state.get("heads")
              and (tail.get("exhausted") or (tail.get("reached_ts") or until_ts) < stop_before_ts)
              and not cached.empty and int(cached["close_time"].max().timestamp()) >= until_ts - 3600)
    span = state.get("by_event") or [until_ts, stop_before_ts]  # [from, until) fetched event by event
    if walked or (span[0] <= stop_before_ts and span[1] >= until_ts):
        log.info("%s: ladders on disk already cover the requested window, nothing to list", series)
    else:
        # ``byevent_*``, ``listed_*`` and ``sample_*`` hold single events, only ``part_*`` holds pages of the list
        from_walks = [pd.read_parquet(p, columns=["event_ticker"]) for p in sorted(parts.glob("part_*.parquet"))]
        walked_events = set(pd.concat(from_walks)["event_ticker"]) if from_walks else set()

        def on_page(events: list[dict[str, Any]]) -> None:
            rows = [market_row(m, series) for e in events for m in (e.get("markets") or [])]
            if rows:
                write_parquet(markets_frame(rows), parts / f"part_{time.time_ns()}.parquet")

        try:
            walk_events(http, series, nested=True, page_size=page_size, state_path=state_path,
                        known=known, walked=walked_events, on_page=on_page, stop_before_ts=stop_before_ts, patience=patience)
        except GiveUp as exc:
            log.warning("%s: event listing is starved (%s); falling back to one request per event", series, str(exc)[:90])
            if fetch_ladders_by_event(http, series, parts, known, stop_before_ts, until_ts):
                save_json(state_path, {**load_json(state_path), "by_event": [stop_before_ts, until_ts]})
    ladders = read_parts(parts)
    if ladders.empty:
        return ladders
    return ladders.drop_duplicates("ticker", keep="last").sort_values(["close_time", "event_ticker", "floor_strike"]).reset_index(drop=True)


def list_markets(http: Http, path: str, params: dict[str, Any]) -> list[dict[str, Any]]:
    """GET a market listing (``/markets`` or ``/historical/markets``), following the cursor."""
    markets: list[dict[str, Any]] = []
    cursor = ""
    while True:
        data = http.get(path, {**params, "limit": MARKETS_PAGE_MAX, **({"cursor": cursor} if cursor else {})})
        page = data.get("markets") or []
        markets.extend(page)
        cursor = data.get("cursor") or ""
        if not cursor or not page:
            return markets


# -------------------------------------------------------- settlement by probing

PROBE_MAX_TICKERS = 180  # tickers per GET .../markets?tickers= request (keeps the URL near 5 kB)
LATTICE_USD = 250.0  # finest strike grid of the daily / weekly ladders and of the pre-2025 hourly ones
_SUFFIX = re.compile(r"^([A-Z]+)(\d+)(?:\.(\d+))?$")


def _grid_anchor(tickers: list[str], strikes: list[float], value: float) -> tuple[float, str, int] | None:
    """Pick the strike that best anchors ticker guesses: on the $1000 grid if possible, near ``value``.

    Returns (strike, ticker prefix, decimals), e.g. (94999.99, "T", 2) for ``...-T94999.99``.
    """
    best: tuple[float, float, str, int] | None = None
    for ticker, strike in zip(tickers, strikes):
        match = _SUFFIX.match(ticker.rsplit("-", 1)[-1])
        if not match:
            continue
        if strike is None or math.isnan(strike):  # a few archived markets lack floor_strike: read it off the ticker
            strike = float(f"{match.group(2)}.{match.group(3) or '0'}")
        on_thousand = abs((strike + 0.01) % 1000.0) < 0.02 or abs((strike + 0.01) % 1000.0 - 1000.0) < 0.02
        score = abs(strike - value) + (0.0 if on_thousand else 1e9)
        if best is None or score < best[0]:
            best = (score, strike, match.group(1), len(match.group(3) or ""))
    return None if best is None else (best[1], best[2], best[3])


def one_row_per_event(rows: pd.DataFrame) -> pd.DataFrame:
    """One probed market per event, preferring a market that carries a settlement value."""
    if rows.empty:
        return rows
    order = rows["expiration_value"].notna().to_numpy().argsort(kind="stable")
    return rows.iloc[order].drop_duplicates("event_ticker", keep="last").reset_index(drop=True)


def resolve_settlements(
    http: Http,
    events: pd.DataFrame,
    ladders: pd.DataFrame,
    cutoff_ts: int,
    state_dir: Path,
    series: str,
    batch_events: int,
    max_fallback: int,
    deadline: float | None,
) -> None:
    """Read the settlement value of every event that has no ladder on disk.

    Three steps, checkpointed after every request (``settle_<series>/`` holds one
    probed market per event, ``settle_<series>.json`` what has been asked already):

    1. *Find.* A coarse probe, ``batch_events`` events per request: three strikes on
       the $1000 grid around the settlement of the nearest event already resolved.
       Any strike of a recent event carries the event's ``expiration_value``.
    2. *Value.* Archived events up to early 2025 often carry the value on a single
       market - the highest strike that resolved "yes", the one just under the
       settlement value - and daily / weekly ladders have used $500 grids offset
       by $250. Events without a value are therefore re-probed on the $250 lattice
       around the settlement of their nearest resolved neighbour, in rounds of
       growing width, so that values spread outwards from the hours already known.
    3. *List.* What is still open is listed whole, one event per request (at most
       ``max_fallback`` per run); those ladders are kept with the live-tier ones.
    """
    parts = state_dir / f"settle_{series}"
    ladder_parts = state_dir / f"ladders_{series}"
    memo_path = state_dir / f"settle_{series}.json"
    memo = load_json(memo_path)
    tried: set[str] = set(memo.get("tried") or [])  # market tickers already asked for in a value round
    listed: set[str] = set(memo.get("listed") or [])  # events already listed whole

    def save_memo() -> None:
        save_json(memo_path, {"tried": sorted(tried), "listed": sorted(listed)})

    done = one_row_per_event(read_parts(parts))
    seen: set[str] = set(done["event_ticker"]) if len(done) else set()  # at least one market is known
    valued: set[str] = set(done.loc[done["expiration_value"].notna(), "event_ticker"]) if len(done) else set()

    # Anchors: (close epoch, settlement value, a strike known to exist, ticker prefix, decimals).
    anchors: list[tuple[int, float, float, str, int]] = []
    if not ladders.empty:
        seen |= set(ladders["event_ticker"])
        for event, g in ladders.dropna(subset=["expiration_value"]).groupby("event_ticker", sort=False):
            value = float(g["expiration_value"].iloc[0])
            valued.add(str(event))
            anchor = _grid_anchor(list(g["ticker"]), list(g["floor_strike"]), value)
            if anchor:
                anchors.append((int(g["close_time"].iloc[0].timestamp()), value, *anchor))
    if len(done):
        for row in done.dropna(subset=["expiration_value"]).itertuples():
            anchor = _grid_anchor([row.ticker], [row.floor_strike], row.expiration_value)
            if anchor:
                anchors.append((int(row.close_time.timestamp()), float(row.expiration_value), *anchor))
    anchors.sort()

    dated = events.dropna(subset=["strike_date"]).sort_values("strike_date", ascending=False)
    stamp = {r.event_ticker: int(r.strike_date.timestamp()) for r in dated.itertuples()}  # newest first
    n_open = sum(t not in valued for t in stamp)
    if not n_open:
        return
    log.info("%s: %d events without a settlement value yet (%d never probed), %d anchors", series, n_open,
             sum(t not in seen for t in stamp), len(anchors))

    def out_of_time() -> bool:
        return deadline is not None and time.monotonic() > deadline

    def day(ts: int) -> str:
        return datetime.fromtimestamp(ts, timezone.utc).strftime("%Y-%m-%d")

    def nearest(ts: int) -> tuple[int, float, float, str, int] | None:
        if not anchors:
            return None
        i = bisect.bisect_left(anchors, (ts,))
        return min((anchors[j] for j in (i - 1, i) if 0 <= j < len(anchors)), key=lambda a: abs(a[0] - ts))

    def endpoint(ts: int) -> str:
        return "/historical/markets" if ts < cutoff_ts else "/markets"

    def record(markets: list[dict[str, Any]]) -> set[str]:
        """Keep one market per event (one with a value if possible), checkpoint it, extend the anchors."""
        rows: dict[str, dict[str, Any]] = {}
        for m in markets:
            row = market_row(m, series)
            keep = rows.get(row["event_ticker"])
            if keep is None or (math.isnan(keep["expiration_value"]) and not math.isnan(row["expiration_value"])):
                rows[row["event_ticker"]] = row
        if not rows:
            return set()
        df = markets_frame(list(rows.values()))
        write_parquet(df, parts / f"part_{time.time_ns()}.parquet")
        for row in df.itertuples():
            seen.add(row.event_ticker)
            if math.isnan(row.expiration_value):
                continue
            valued.add(row.event_ticker)
            anchor = _grid_anchor([row.ticker], [row.floor_strike], row.expiration_value)
            if anchor:
                bisect.insort(anchors, (int(row.close_time.timestamp()), float(row.expiration_value), *anchor))
        return set(rows)

    def ask(tickers: list[str], stamps: list[int]) -> set[str]:
        found: set[str] = set()
        for path in sorted({endpoint(ts) for ts in stamps}):
            found |= record(list_markets(http, path, {"tickers": ",".join(tickers)}))
        return found

    def list_event(ticker: str, ts: int) -> bool:
        """List one whole event and keep its ladder: resolves it and shows the strike grid of its era."""
        markets: list[dict[str, Any]] = []
        for path in dict.fromkeys([endpoint(ts), "/historical/markets", "/markets"]):
            markets = list_markets(http, path, {"event_ticker": ticker})
            if markets:
                break
        listed.add(ticker)
        save_memo()
        if not markets:
            return False
        write_parquet(markets_frame([market_row(m, series) for m in markets]), ladder_parts / f"listed_{time.time_ns()}.parquet")
        pool = [m for m in markets if not math.isnan(fnum(m.get("expiration_value")))] or markets
        value = fnum(pool[0].get("expiration_value"))
        anchor = _grid_anchor([m["ticker"] for m in pool], [fnum(m.get("floor_strike")) for m in pool], value)
        pick = next((m for m in pool if anchor and abs(fnum(m.get("floor_strike")) - anchor[0]) < 0.005), pool[0])
        record([pick])
        return True

    def coarse(ticker: str, ts: int) -> list[str]:
        """The grid thousand nearest to the neighbouring settlement, and 4% either side."""
        anchor = nearest(ts)
        if anchor is None:
            return []
        _, value, strike, prefix, decimals = anchor
        strikes = [strike + 1000.0 * round((value * (1.0 + off) - strike) / 1000.0) for off in (-0.04, 0.0, 0.04)]
        return list(dict.fromkeys(f"{ticker}-{prefix}{k:.{decimals}f}" for k in strikes))

    def lattice(ticker: str, ts: int, span: int) -> list[str]:
        """``2 * span`` lattice strikes around the neighbouring settlement, the one just under it included."""
        anchor = nearest(ts)
        if anchor is None:
            return []
        _, value, strike, prefix, decimals = anchor
        under = strike + LATTICE_USD * math.floor((value - strike) / LATTICE_USD)
        return [f"{ticker}-{prefix}{under + LATTICE_USD * j:.{decimals}f}" for j in range(-span, span)]

    # Step 1: find a market of every event never probed.
    unseen = [t for t in stamp if t not in seen]
    per_request = max(1, min(batch_events, PROBE_MAX_TICKERS // 3))
    for start in range(0, len(unseen), per_request):
        if out_of_time():
            break
        chunk = unseen[start:start + per_request]
        found: set[str] = set()
        for second_try in (False, True):
            if not anchors or second_try:  # no usable anchor, or a whole request missed: look at a real ladder
                learned = {t for t in chunk[:2] if t not in listed and list_event(t, stamp[t])}
                found |= learned
                if not learned:
                    break
            guesses = list(dict.fromkeys(g for t in chunk if t not in found for g in coarse(t, stamp[t])))
            hits = ask(guesses, [stamp[t] for t in chunk]) if guesses else set()
            found |= hits
            if hits:
                break
        log.info("%s settlements, find: %d/%d events of this request, %d still without a value, oldest close %s", series,
                 len(found), len(chunk), sum(t not in valued for t in stamp), day(stamp[chunk[-1]]))

    # Step 2: value rounds on the $250 lattice, each wider than the one before.
    for round_no, span in enumerate((4, 8, 12), start=1):
        queue = [t for t in stamp if t not in valued]
        before, requests, i = len(valued), 0, 0
        while i < len(queue) and not out_of_time():
            batch: list[str] = []
            tickers: list[str] = []
            while i < len(queue) and len(tickers) + 2 * span <= PROBE_MAX_TICKERS:
                fresh = [g for g in lattice(queue[i], stamp[queue[i]], span) if g not in tried]
                if fresh:
                    batch.append(queue[i])
                    tickers.extend(fresh)
                i += 1
            if not tickers:
                break
            ask(tickers, [stamp[t] for t in batch])
            tried.update(tickers)
            save_memo()
            requests += 1
            if requests % 5 == 0:
                log.info("%s settlements, value round %d: %d requests, %d values so far, at %s | %s", series, round_no,
                         requests, len(valued) - before, day(stamp[batch[-1]]), http.summary())
        if requests:
            log.info("%s settlements, value round %d (+-$%d): %d requests, %d values, %d events still open", series,
                     round_no, int(span * LATTICE_USD), requests, len(valued) - before, sum(t not in valued for t in stamp))

    # Step 3: list what is left, the events never seen first.
    rest = [t for t in stamp if t not in valued and t not in listed]
    rest.sort(key=lambda t: t in seen)  # stable: newest first within each group
    if rest:
        log.info("%s: %d events still without a value; listing up to %d of them one by one", series, len(rest), max_fallback)
    for n, ticker in enumerate(rest[:max_fallback], start=1):
        if out_of_time():
            log.warning("%s: time budget reached after %d of %d listings", series, n - 1, min(len(rest), max_fallback))
            break
        if not list_event(ticker, stamp[ticker]):
            log.warning("%s: no markets returned for event %s", series, ticker)
        if n % 25 == 0:
            log.info("%s one-by-one listing: %d/%d | %s", series, n, min(len(rest), max_fallback), http.summary())
    left = sum(t not in valued for t in stamp)
    if left:
        log.warning("%s: %d events are left without a settlement value (%d of them listed whole: the archive has none)",
                    series, left, sum(t in listed and t not in valued for t in stamp))


# ------------------------------------------------------------------ archive sample


def sample_archived_ladders(http: Http, table: pd.DataFrame, state_dir: Path, series: str, every: str,
                            deadline: float | None) -> int:
    """Fetch the complete ladder of a sample of archived events, newest first.

    Probing yields the settlement value of an archived event but not the shape
    of its ladder, and the archive lists ladders one event per request. So the
    shape columns of the event table are filled for a sample: one event per
    ISO week (or per day) and per event type, the type being the lead between
    open and close (60 min hourly, 25 h daily, 169 h weekly ...). Groups that
    already contain an event with a ladder are skipped, which makes re-runs
    idempotent. The ladders are stored next to the live-tier ones.
    """
    rows = table[table["open_lead_minutes"].notna()].copy()
    if rows.empty:
        return 0
    rows["period"] = rows["strike_date"].dt.strftime("%G-W%V" if every == "week" else "%Y-%m-%d")
    rows["lead"] = rows["open_lead_minutes"].round()
    picks: list[tuple[str, str]] = []
    for _, group in rows.groupby(["period", "lead"], sort=False):
        if group["n_markets"].notna().any():
            continue
        candidates = group[group["expiration_value"].notna()].sort_values("strike_date")
        if len(candidates):
            middle = candidates.iloc[len(candidates) // 2]
            picks.append((middle["event_ticker"], middle["tier"]))
    picks.reverse()  # the table is sorted oldest first; sample the newest groups first
    if not picks:
        return 0
    log.info("%s: sampling the ladder of %d archived events (one per %s and event type)", series, len(picks), every)
    parts = state_dir / f"ladders_{series}"
    buffer: list[dict[str, Any]] = []
    done = 0

    def flush() -> None:
        if buffer:
            write_parquet(markets_frame(buffer), parts / f"sample_{time.time_ns()}.parquet")
            buffer.clear()

    try:
        for ticker, tier in picks:
            if deadline is not None and time.monotonic() > deadline:
                log.warning("%s: time budget reached, %d of %d ladder samples fetched", series, done, len(picks))
                break
            markets: list[dict[str, Any]] = []
            try:
                for path in (("/historical/markets", "/markets") if tier == "historical" else ("/markets", "/historical/markets")):
                    markets = list_markets(http, path, {"event_ticker": ticker})
                    if markets:
                        break
            except OutOfTime:
                log.warning("%s: time budget reached, %d of %d ladder samples fetched", series, done, len(picks))
                break
            buffer.extend(market_row(m, series) for m in markets)
            done += 1
            if done % 25 == 0:
                flush()
                log.info("%s ladder samples: %d/%d (last %s) | %s", series, done, len(picks), ticker, http.summary())
    finally:
        flush()
    return done


# ------------------------------------------------------------------ event table


def build_event_table(events: pd.DataFrame, ladders: pd.DataFrame, probes: pd.DataFrame, cutoff_ts: int) -> pd.DataFrame:
    """Join the event list with its settlement value and, where known, the ladder shape."""
    out = events.copy()
    shape = pd.DataFrame(columns=["event_ticker"])
    if not ladders.empty:
        def spacing(strikes: pd.Series) -> float:
            diffs = strikes.dropna().sort_values().diff().dropna().round(2)
            return float(diffs.mode().iloc[0]) if len(diffs) else math.nan

        g = ladders.groupby("event_ticker", sort=False)
        shape = pd.DataFrame({
            "open_time": g["open_time"].min(),
            "close_time": g["close_time"].max(),
            "settlement_ts": g["settlement_ts"].max(),
            "expiration_value": g["expiration_value"].first(),
            "n_markets": g["ticker"].size().astype("float64"),
            "min_strike": g["floor_strike"].min(),
            "max_strike": g["floor_strike"].max(),
            "strike_spacing": g["floor_strike"].apply(spacing),
            "volume_total": g["volume"].sum(),
            "open_interest_total": g["open_interest"].sum(),
            "sample_ticker": g["ticker"].first(),
        }).reset_index()
        # What the results alone say: the value settled above the highest "yes" strike and at or
        # below the lowest "no" strike. It brackets the value of the few events that carry none.
        above = ladders[(ladders["strike_type"] == "greater") & ladders["result"].isin(["yes", "no"])]
        shape["highest_yes_strike"] = shape["event_ticker"].map(above[above["result"] == "yes"].groupby("event_ticker")["floor_strike"].max())
        shape["lowest_no_strike"] = shape["event_ticker"].map(above[above["result"] == "no"].groupby("event_ticker")["floor_strike"].min())
        shape["value_source"] = "ladder"
    probe = pd.DataFrame(columns=["event_ticker"])
    if not probes.empty:
        probe = probes[["event_ticker", "open_time", "close_time", "settlement_ts", "expiration_value", "ticker"]].rename(
            columns={"ticker": "sample_ticker"})
        probe = probe[~probe["event_ticker"].isin(shape["event_ticker"])].copy()
        for col in ("n_markets", "min_strike", "max_strike", "strike_spacing", "volume_total", "open_interest_total",
                    "highest_yes_strike", "lowest_no_strike"):
            probe[col] = math.nan
        probe["value_source"] = "probe"
    frames = [f for f in (shape, probe) if len(f)]
    if not frames:
        raise RuntimeError("no ladder or probe data to build the event table from")
    info = pd.concat(frames, ignore_index=True)
    out = out.merge(info, on="event_ticker", how="left")
    out["value_source"] = out["value_source"].fillna("missing")
    out["tier"] = (out["strike_date"].astype("int64") // 10**9 >= cutoff_ts).map({True: "live", False: "historical"})
    out["open_lead_minutes"] = (out["close_time"] - out["open_time"]).dt.total_seconds() / 60.0
    cols = ["event_ticker", "series_ticker", "title", "sub_title", "cadence", "strike_date", "open_time", "close_time",
            "open_lead_minutes", "settlement_ts", "expiration_value", "n_markets", "min_strike", "max_strike",
            "strike_spacing", "highest_yes_strike", "lowest_no_strike", "volume_total", "open_interest_total",
            "sample_ticker", "value_source", "tier"]
    for col in ("open_time", "close_time", "settlement_ts", "strike_date"):
        out[col] = out[col].astype("datetime64[ns, UTC]")
    return out[cols].sort_values("strike_date").reset_index(drop=True)


# ----------------------------------------------------------------------- candles

CANDLE_COLS = [
    "ticker", "event_ticker", "ts",
    "yes_bid_open", "yes_bid_high", "yes_bid_low", "yes_bid_close",
    "yes_ask_open", "yes_ask_high", "yes_ask_low", "yes_ask_close",
    "price_open", "price_high", "price_low", "price_close", "price_mean", "price_previous",
    "volume", "open_interest",
]


def plan_candle_requests(selected: pd.DataFrame, max_hours: float | None) -> list[tuple[list[str], int, int]]:
    """Pack (tickers, start_ts, end_ts) requests under the documented batch caps.

    A request is charged ``minutes(start..end) x len(tickers)`` candlestick
    periods, so events are merged chronologically while the product stays under
    the budget; an event too large for one request is split by ticker and time.
    """
    groups: list[tuple[int, int, list[str]]] = []
    for (_, open_ts, close_ts), g in selected.groupby(["event_ticker", "open_ts", "close_ts"], sort=False):
        start = int(open_ts) if max_hours is None else max(int(open_ts), int(close_ts - max_hours * 3600))
        groups.append((start, int(close_ts), sorted(g["ticker"])))
    groups.sort()
    requests: list[tuple[list[str], int, int]] = []
    current: tuple[int, int, list[str]] | None = None

    def periods(start: int, end: int, n: int) -> int:
        return math.ceil((end - start) / 60) * n

    for start, end, tickers in groups:
        if periods(start, end, len(tickers)) > CANDLE_PERIOD_BUDGET or len(tickers) > CANDLE_MAX_TICKERS:
            if current:
                requests.append((current[2], current[0], current[1]))
                current = None
            minutes = max(1, math.ceil((end - start) / 60))
            per_call = max(1, min(CANDLE_MAX_TICKERS, CANDLE_PERIOD_BUDGET // minutes))
            span = max(1, min(minutes, CANDLE_PERIOD_BUDGET // per_call)) * 60
            for i in range(0, len(tickers), per_call):
                t = start
                while t < end:
                    requests.append((tickers[i:i + per_call], t, min(end, t + span)))
                    t += span
            continue
        if current:
            merged = (min(current[0], start), max(current[1], end), current[2] + tickers)
            if periods(merged[0], merged[1], len(merged[2])) <= CANDLE_PERIOD_BUDGET and len(merged[2]) <= CANDLE_MAX_TICKERS:
                current = merged
                continue
            requests.append((current[2], current[0], current[1]))
        current = (start, end, list(tickers))
    if current:
        requests.append((current[2], current[0], current[1]))
    return requests


def candle_rows(payload: dict[str, Any], event_of: dict[str, str]) -> list[tuple[Any, ...]]:
    rows = []
    for market in payload.get("markets") or []:
        ticker = market["market_ticker"]
        event = event_of.get(ticker, ticker.rsplit("-", 1)[0])
        for c in market.get("candlesticks") or []:
            bid, ask, price = c.get("yes_bid") or {}, c.get("yes_ask") or {}, c.get("price") or {}
            rows.append((
                ticker, event, c["end_period_ts"],
                fnum(bid.get("open_dollars")), fnum(bid.get("high_dollars")), fnum(bid.get("low_dollars")), fnum(bid.get("close_dollars")),
                fnum(ask.get("open_dollars")), fnum(ask.get("high_dollars")), fnum(ask.get("low_dollars")), fnum(ask.get("close_dollars")),
                fnum(price.get("open_dollars")), fnum(price.get("high_dollars")), fnum(price.get("low_dollars")),
                fnum(price.get("close_dollars")), fnum(price.get("mean_dollars")), fnum(price.get("previous_dollars")),
                fnum(c.get("volume_fp")), fnum(c.get("open_interest_fp")),
            ))
    return rows


def candles_frame(rows: list[tuple[Any, ...]]) -> pd.DataFrame:
    df = pd.DataFrame(rows, columns=CANDLE_COLS)
    df["ts"] = pd.to_datetime(df["ts"], unit="s", utc=True).astype("datetime64[ns, UTC]")
    for col in CANDLE_COLS[3:]:
        df[col] = df[col].astype("float64")
    return df.drop_duplicates(["ticker", "ts"]).sort_values(["ticker", "ts"]).reset_index(drop=True)


def fetch_candles(
    http: Http,
    series: str,
    markets: pd.DataFrame,
    band: float,
    state_dir: Path,
    max_hours: float | None,
    deadline: float | None,
) -> tuple[pd.DataFrame, list[str]]:
    """1-minute candles for the markets within ``band`` dollars of settlement, newest day first.

    Checkpoints: every answered request is stored at once (``<day>/<request key>.parquet``)
    and a finished UTC close day is compacted into ``<day>.parquet``; a re-run only asks
    for the requests that are missing. Returns the merged frame - including the answered
    requests of unfinished days - and the list of days that are still incomplete.
    """
    parts = state_dir / (f"candles_{series}_band{int(band)}" + (f"_last{max_hours:g}h" if max_hours else ""))
    parts.mkdir(parents=True, exist_ok=True)
    near = markets[strike_distance(markets, markets["expiration_value"]) <= band].copy()
    near = near.dropna(subset=["expiration_value", "open_time", "close_time"])
    near["open_ts"] = near["open_time"].astype("int64") // 10**9
    near["close_ts"] = near["close_time"].astype("int64") // 10**9
    near["day"] = near["close_time"].dt.strftime("%Y-%m-%d")
    event_of = dict(zip(near["ticker"], near["event_ticker"]))
    days = sorted(near["day"].unique(), reverse=True)
    missing: list[str] = []
    for n, day in enumerate(days, start=1):
        day_file, day_dir = parts / f"{day}.parquet", parts / day
        if day_file.exists():
            continue
        sel = near[near["day"] == day]
        requests = plan_candle_requests(sel, max_hours)
        files: list[Path] = []
        asked = 0
        for tickers, start_ts, end_ts in requests:
            key = f"{start_ts}_{end_ts}_{len(tickers)}_{zlib.crc32(','.join(tickers).encode()):08x}"
            path = day_dir / f"{key}.parquet"
            if not path.exists():
                if deadline is not None and time.monotonic() > deadline:
                    break
                try:
                    payload = http.get("/markets/candlesticks", {
                        "market_tickers": ",".join(tickers), "start_ts": start_ts, "end_ts": end_ts, "period_interval": 1})
                except OutOfTime:
                    break
                write_parquet(candles_frame(candle_rows(payload or {}, event_of)), path)
                asked += 1
            files.append(path)
        if len(files) < len(requests):
            missing.append(day)
            if asked:
                log.info("%s candles %s: time budget reached with %d/%d requests answered", series, day, len(files), len(requests))
            continue
        df = pd.concat([pd.read_parquet(f) for f in files], ignore_index=True)
        df = df.drop_duplicates(["ticker", "ts"]).sort_values(["ticker", "ts"]).reset_index(drop=True)
        write_parquet(df, day_file)
        shutil.rmtree(day_dir, ignore_errors=True)
        log.info("%s candles %s (%d/%d days): %d events, %d markets, %d requests (%d new), %d candles | %s", series, day, n,
                 len(days), sel["event_ticker"].nunique(), len(sel), len(requests), asked, len(df), http.summary())
    if missing:
        log.warning("%s candles: time budget reached, %d day(s) incomplete: %s .. %s", series, len(missing), missing[-1], missing[0])
    files = [parts / f"{d}.parquet" for d in days if (parts / f"{d}.parquet").exists()]
    files += [f for d in missing for f in sorted((parts / d).glob("*.parquet"))]
    frames = [pd.read_parquet(f) for f in files]
    merged = pd.concat(frames, ignore_index=True) if frames else candles_frame([])
    if len(merged):
        # A request spans the lives of all its markets, so the API also returns the minute after an
        # earlier market's close (zero volume, the book being cleared): keep each market's own life.
        close = merged["ticker"].map(dict(zip(near["ticker"], near["close_time"])))
        merged = merged[close.notna() & (merged["ts"] <= close)]
        merged = merged.drop_duplicates(["ticker", "ts"]).sort_values(["ts", "ticker"]).reset_index(drop=True)
    return merged, missing


# ------------------------------------------------------------------------ stages


def window_bounds(days: int, end_date: str | None) -> tuple[pd.Timestamp, pd.Timestamp]:
    """[start, end) of the last ``days`` full UTC days before ``end_date`` (default: today)."""
    end = pd.Timestamp(end_date, tz="UTC") if end_date else pd.Timestamp.now(tz="UTC").floor("D")
    return end - pd.Timedelta(days=days), end


def get_cutoff(http: Http, state_dir: Path) -> int:
    """Settlement time before which markets live only in the historical tier (checkpointed for --offline)."""
    cutoff = http.get("/historical/cutoff") or {}
    log.info("historical cutoff: %s", cutoff)
    save_json(state_dir / "cutoff.json", cutoff)
    return int(epoch(cutoff["market_settled_ts"]) or 0)


def stage_recent(http: Http, args: argparse.Namespace, series: str, days: int, band: float, whole_live_tier: bool,
                 cutoff_ts: int, deadline: float | None, with_candles: bool) -> pd.DataFrame:
    """Ladders + candles of one series for its recent window. Returns all ladders on disk."""
    out_dir, state_dir = Path(args.out_dir), Path(args.out_dir) / STATE_DIRNAME
    start, end = window_bounds(days, args.end_date)
    stop_ts = int(start.timestamp())
    if stop_ts < cutoff_ts:
        log.warning("%s: window starts %s, before the live-tier cutoff; only the live part can be fetched", series, start)
    if whole_live_tier:
        stop_ts = min(stop_ts, cutoff_ts)
    stop_ts = max(stop_ts, cutoff_ts)
    ladders = fetch_live_ladders(http, series, state_dir, stop_ts, int(end.timestamp()), args.events_page_size, args.list_patience)
    if ladders.empty:
        raise RuntimeError(f"{series}: no settled markets returned")
    recent = ladders[(ladders["close_time"] >= start) & (ladders["close_time"] < end)].reset_index(drop=True)
    name = series.lower()
    write_parquet(recent, out_dir / f"{name}_markets_recent.parquet")
    log.info("%s: wrote %s_markets_recent.parquet (%d markets, %d events, %s .. %s)", series, name, len(recent),
             recent["event_ticker"].nunique(), recent["close_time"].min(), recent["close_time"].max())
    if with_candles:
        candles, missing = fetch_candles(http, series, recent, band, state_dir, args.max_candle_hours, deadline)
        write_parquet(candles, out_dir / f"{name}_candles_1m_recent.parquet")
        log.info("%s: wrote %s_candles_1m_recent.parquet (%d candles, %d markets, %d events)%s", series, name, len(candles),
                 candles["ticker"].nunique(), candles["event_ticker"].nunique(),
                 f" - {len(missing)} day(s) still missing" if missing else "")
    return ladders


def load_ladders(state_dir: Path, series: str) -> pd.DataFrame:
    ladders = read_parts(state_dir / f"ladders_{series}")
    return ladders.drop_duplicates("ticker", keep="last") if len(ladders) else ladders


def stage_events(http: Http | None, args: argparse.Namespace, cutoff_ts: int, deadline: float | None) -> None:
    """The KXBTCD settlement series: enumerate events, resolve settlements, sample archived ladders.

    With ``http=None`` (``--offline``) the table is assembled from the checkpoints alone. The
    table is also written when the API stops answering half-way; the error is raised afterwards.
    """
    out_dir, state_dir = Path(args.out_dir), Path(args.out_dir) / STATE_DIRNAME
    series = "KXBTCD"
    failure: GiveUp | None = None
    try:
        events = fetch_event_list(http, series, state_dir, args.list_patience)
    except GiveUp as exc:  # only raised when a list is on disk already: carry on with it
        events = fetch_event_list(None, series, state_dir)
        log.warning("%s: could not refresh the event list (%s); using the %d events on disk", series, str(exc)[:80], len(events))
    log.info("%s: %d settled events listed, %s .. %s", series, len(events), events["strike_date"].min(), events["strike_date"].max())

    def write_table() -> pd.DataFrame:
        probes = one_row_per_event(read_parts(state_dir / f"settle_{series}"))
        table = build_event_table(events, load_ladders(state_dir, series), probes, cutoff_ts)
        write_parquet(table, out_dir / "kxbtcd_events.parquet")
        log.info("%s: wrote kxbtcd_events.parquet (%d events, %d with a settlement value, %d with a full ladder)", series,
                 len(table), int(table["expiration_value"].notna().sum()), int(table["n_markets"].notna().sum()))
        return table

    if http is None:
        write_table()
        return
    try:
        resolve_settlements(http, events, load_ladders(state_dir, series), cutoff_ts, state_dir, series,
                            args.probe_batch, args.max_fallback, deadline)
    except OutOfTime:
        log.warning("%s: time budget reached while resolving settlements; re-run to continue", series)
    except GiveUp as exc:
        failure = failure or exc
        log.warning("%s: settlement probing stopped early (%s)", series, str(exc)[:80])
    table = write_table()
    if failure is None and args.archive_samples != "none":
        try:
            if sample_archived_ladders(http, table, state_dir, series, args.archive_samples, deadline):
                write_table()
        except GiveUp as exc:
            failure = exc
            write_table()
    if failure is not None:
        raise failure


# ------------------------------------------------------------------- statistics


def _describe(series: pd.Series) -> str:
    s = series.dropna()
    if s.empty:
        return "n=0"
    q = s.quantile([0.05, 0.5, 0.95])
    return f"n={len(s)} min={s.min():g} p5={q.iloc[0]:g} median={q.iloc[1]:g} p95={q.iloc[2]:g} max={s.max():g}"


MINUTE_BINS = [-1, 0, 4, 14, 29, 44, 59]
MINUTE_LABELS = ["0", "1-4", "5-14", "15-29", "30-44", "45-59"]


def quote_tables(candles: pd.DataFrame, markets: pd.DataFrame, band: float) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Quoted spread, two-sided share and volume in the last hour of each market, by minutes to close.

    Built on a complete minute grid (closing quotes forward-filled across minutes
    without a candle, volume zero-filled). ``minutes_to_close`` counts from the end
    of the candle, so "0" is the candle that ends at the close: its volume is what
    traded in the final minute and its quotes are the last ones before the close.
    Two tables: by dollar distance between strike and final settlement value, and
    by the quoted mid price at that minute (how far the contract is from 50c).
    """
    meta = markets.set_index("ticker")
    close = candles["ticker"].map(meta["close_time"])
    mins = ((close - candles["ts"]).dt.total_seconds() // 60).astype("int64")
    c = candles.assign(m=mins)[(mins >= 0) & (mins < 60)]
    grid = list(range(59, -1, -1))  # minutes left when the candle ends
    bid = c.pivot(index="ticker", columns="m", values="yes_bid_close").reindex(columns=grid).ffill(axis=1)
    ask = c.pivot(index="ticker", columns="m", values="yes_ask_close").reindex(index=bid.index, columns=grid).ffill(axis=1)
    vol = c.pivot(index="ticker", columns="m", values="volume").reindex(index=bid.index, columns=grid).fillna(0.0)
    index = pd.MultiIndex.from_product([bid.index, grid], names=["ticker", "m"])
    long = pd.DataFrame({"bid": bid.to_numpy().ravel(), "ask": ask.to_numpy().ravel(),
                         "volume": vol.to_numpy().ravel()}, index=index).reset_index()
    long["minutes_to_close"] = pd.cut(long["m"], bins=MINUTE_BINS, labels=MINUTE_LABELS)
    long["two_sided"] = (long["bid"] > 0) & (long["ask"] < 1) & long["ask"].notna()
    long["spread_cents"] = ((long["ask"] - long["bid"]) * 100).where(long["two_sided"])
    dist = strike_distance(meta, meta["expiration_value"])
    edges = [b for b in (0, 100, 250, 500, 1000, 1500, 2500, 5000) if b < band] + [band]
    long["distance_usd"] = pd.cut(long["ticker"].map(dist), bins=edges, include_lowest=True)
    off_mid = ((long["bid"] + long["ask"]) / 2 - 0.5).abs()
    long["mid_price"] = pd.cut(off_mid, bins=[-0.001, 0.10, 0.30, 0.45, 0.50],
                               labels=["40-60c", "20-40c or 60-80c", "5-20c or 80-95c", "under 5c or over 95c"])

    def summarise(by: str) -> pd.DataFrame:
        g = long.groupby([by, "minutes_to_close"], observed=True)
        return pd.DataFrame({
            "median_spread_c": g["spread_cents"].median().round(1),
            "mean_spread_c": g["spread_cents"].mean().round(2),
            "p90_spread_c": g["spread_cents"].quantile(0.9).round(1),
            "two_sided_share": g["two_sided"].mean().round(3),
            "contracts_per_market_minute": g["volume"].mean().round(1),
            "market_minutes": g["volume"].size(),
        })

    return summarise("distance_usd"), summarise("mid_price")


def stage_stats(args: argparse.Namespace) -> None:
    out_dir = Path(args.out_dir)
    pd.set_option("display.width", 200, "display.max_rows", 200, "display.max_columns", 30)
    lines: list[str] = []

    def say(text: str = "") -> None:
        lines.append(text)
        print(text, flush=True)

    path = out_dir / "kxbtcd_events.parquet"
    if path.exists():
        ev = pd.read_parquet(path)
        say(f"== kxbtcd_events.parquet: {len(ev)} settled events, close {ev['strike_date'].min()} .. {ev['strike_date'].max()}")
        say(f"settlement value present: {int(ev['expiration_value'].notna().sum())} "
            f"(by source: {ev['value_source'].value_counts().to_dict()}), tiers: {ev['tier'].value_counts().to_dict()}")
        per_day = ev.groupby(ev["strike_date"].dt.floor("D")).size()
        say(f"events per UTC day: {_describe(per_day)}")
        say("events per UTC day by year-month (median / min / max): " + "; ".join(
            f"{k}: {int(v.median())}/{int(v.min())}/{int(v.max())}" for k, v in per_day.groupby(per_day.index.strftime("%Y-%m"))))
        et = ev["strike_date"].dt.tz_convert("America/New_York")
        say("close hour (US Eastern) counts: " + str(et.dt.hour.value_counts().sort_index().to_dict()))
        say("close minute counts: " + str(ev["strike_date"].dt.minute.value_counts().to_dict()))
        say("cadence field: " + str(ev["cadence"].value_counts().to_dict()))
        lead = ev["open_lead_minutes"].round()
        say("open lead before close, minutes (value: events): " + str(lead.value_counts().head(12).to_dict()))
        special = ev[lead.notna() & (lead != 60)]
        if len(special):
            say("events with a lead other than 60 min, by Eastern close hour: " + str(
                special.groupby(et[special.index].dt.hour)["open_lead_minutes"].agg(["count", "min", "median", "max"]).round(0).to_dict("index")))
        lad = ev[ev["n_markets"].notna()]
        say(f"ladder shape known for {len(lad)} events: strikes per event {_describe(lad['n_markets'])}")
        say("strikes per event (value: events): " + str(lad["n_markets"].astype(int).value_counts().head(10).to_dict()))
        say("strike spacing USD (value: events): " + str(lad["strike_spacing"].value_counts().head(8).to_dict()))
        say("ladder width USD (max - min strike): " + _describe(lad["max_strike"] - lad["min_strike"]))
        hourly = ev.dropna(subset=["expiration_value"]).set_index("strike_date")["expiration_value"].sort_index()
        hourly = hourly[~hourly.index.duplicated()]
        gaps = hourly.index.to_series().diff().dt.total_seconds().div(3600)
        say(f"settlement series: {len(hourly)} values, {hourly.iloc[0]:.2f} ({hourly.index[0]}) .. {hourly.iloc[-1]:.2f} ({hourly.index[-1]}), "
            f"min {hourly.min():.2f}, max {hourly.max():.2f}")
        say(f"gaps between consecutive closes (hours): {gaps.round(2).value_counts().head(6).to_dict()}, largest {gaps.max():.0f}h")
        one_hour = (hourly / hourly.shift(1) - 1)[gaps == 1.0]
        say(f"1-hour settlement-to-settlement return: std {one_hour.std() * 1e4:.1f} bp, p1 {one_hour.quantile(0.01) * 1e4:.0f} bp, "
            f"p99 {one_hour.quantile(0.99) * 1e4:.0f} bp, max |r| {one_hour.abs().max() * 1e4:.0f} bp")
        say()
    for series, band in (("kxbtcd", args.btcd_band), ("kxbtc", args.btc_band)):
        mpath, cpath = out_dir / f"{series}_markets_recent.parquet", out_dir / f"{series}_candles_1m_recent.parquet"
        if not mpath.exists():
            continue
        mk = pd.read_parquet(mpath)
        say(f"== {series}_markets_recent.parquet: {len(mk)} markets, {mk['event_ticker'].nunique()} events, "
            f"close {mk['close_time'].min()} .. {mk['close_time'].max()}")
        per_event = mk.groupby("event_ticker").agg(n=("ticker", "size"), close=("close_time", "max"), open=("open_time", "min"),
                                                   volume=("volume", "sum"), value=("expiration_value", "first"))
        say(f"events per UTC day: {_describe(per_event.groupby(per_event['close'].dt.floor('D')).size())}")
        say(f"strikes per event: {_describe(per_event['n'])}; (value: events) {per_event['n'].value_counts().head(8).to_dict()}")
        say("strike types: " + str(mk["strike_type"].value_counts().to_dict()) + "; results: " + str(mk["result"].value_counts().to_dict()))
        say(f"event volume, contracts: {_describe(per_event['volume'].round())}; missing expiration_value: "
            f"{int(per_event['value'].isna().sum())} events")
        lead = ((per_event["close"] - per_event["open"]).dt.total_seconds() / 60).round()
        say("open lead before close, minutes (value: events): " + str(lead.value_counts().head(8).to_dict()))
        v, f, cap = mk["expiration_value"], mk["floor_strike"], mk["cap_strike"]
        expect = pd.Series("", index=mk.index)
        expect[mk["strike_type"] == "greater"] = (v > f).map({True: "yes", False: "no"})
        expect[mk["strike_type"] == "greater_or_equal"] = (v >= f).map({True: "yes", False: "no"})
        expect[mk["strike_type"] == "less"] = (v < cap).map({True: "yes", False: "no"})
        expect[mk["strike_type"] == "less_or_equal"] = (v <= cap).map({True: "yes", False: "no"})
        expect[mk["strike_type"] == "between"] = ((v >= f) & (v <= cap)).map({True: "yes", False: "no"})
        checked = mk[(expect != "") & mk["result"].isin(["yes", "no"]) & v.notna()]
        bad = checked[checked["result"] != expect[checked.index]]
        say(f"result vs expiration_value consistency: {len(checked) - len(bad)}/{len(checked)} markets agree"
            + (f"; disagree e.g. {bad['ticker'].head(5).tolist()}" if len(bad) else ""))
        dist = strike_distance(mk, mk["expiration_value"])
        share = mk.groupby(pd.cut(dist, [0, 100, 250, 500, 1000, 1500, 2500, 5000, 1e9], include_lowest=True), observed=True)["volume"].sum()
        say("share of contract volume by |strike - settlement| USD: " + str((share / share.sum()).round(4).to_dict()))
        if cpath.exists():
            cd = pd.read_parquet(cpath)
            say(f"-- {series}_candles_1m_recent.parquet: {len(cd)} candles, {cd['ticker'].nunique()} markets, "
                f"{cd['event_ticker'].nunique()} events, ts {cd['ts'].min()} .. {cd['ts'].max()}")
            near = mk[(dist <= band) & mk["expiration_value"].notna()]
            say(f"markets within ${band:g} of settlement: {len(near)} in {near['event_ticker'].nunique()} events; "
                f"with at least one candle: {cd['ticker'].nunique()}; candles per market: {_describe(cd.groupby('ticker').size())}")
            say(f"candle volume / market volume for those markets: {cd['volume'].sum() / max(near['volume'].sum(), 1e-9):.4f}")
            days = cd.groupby(cd["ticker"].map(mk.set_index('ticker')['close_time']).dt.floor("D"))["event_ticker"].nunique()
            say(f"events with candles per UTC close day: {_describe(days)} over {len(days)} days ({days.index.min()} .. {days.index.max()})")
            by_distance, by_price = quote_tables(cd, mk, band)
            say("quoted spread (yes ask - yes bid, cents; two-sided = bid > 0 and ask < 1) and volume in the last 60 minutes,")
            say("by |strike - settlement value| in USD and minutes to close (0 = the candle ending at the close):")
            say(by_distance.to_string())
            say("the same by quoted mid price at that minute:")
            say(by_price.to_string())
        say()
    (out_dir / STATE_DIRNAME).mkdir(parents=True, exist_ok=True)
    (out_dir / STATE_DIRNAME / "stats.txt").write_text("\n".join(lines) + "\n")


# --------------------------------------------------------------------------- CLI


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0], formatter_class=argparse.ArgumentDefaultsHelpFormatter)
    p.add_argument("stage", choices=["all", "btcd", "btc", "events", "stats"],
                   help="all = btcd ladders, settlement series, btc, btcd candles, stats; or a single stage")
    p.add_argument("--out-dir", default="data/kalshi", help="output directory")
    p.add_argument("--btcd-days", type=int, default=30, help="full UTC days of KXBTCD ladders / candles")
    p.add_argument("--btcd-band", type=float, default=1500.0, help="candles for KXBTCD strikes within this many USD of settlement")
    p.add_argument("--btc-days", type=int, default=7, help="full UTC days of KXBTC ladders / candles")
    p.add_argument("--btc-band", type=float, default=1000.0, help="candles for KXBTC buckets within this many USD of settlement")
    p.add_argument("--end-date", default=None, help="exclusive end of the recent windows, YYYY-MM-DD; None means today, UTC")
    p.add_argument("--max-candle-hours", type=float, default=None,
                   help="only fetch candles for the last N hours before each close; None means the market's whole life")
    p.add_argument("--skip-candles", action="store_true", help="fetch ladders only")
    p.add_argument("--events-page-size", type=int, default=50, help="events per request when nesting markets (max 200)")
    p.add_argument("--list-patience", type=int, default=10,
                   help="consecutive 429s on an event listing before falling back to one request per event (ladders) "
                        "or to the event list already on disk")
    p.add_argument("--probe-batch", type=int, default=60, help="events resolved per settlement-probe request")
    p.add_argument("--max-fallback", type=int, default=300, help="max events listed one by one when the probe misses")
    p.add_argument("--archive-samples", choices=["week", "day", "none"], default="week",
                   help="fetch the full ladder of one archived event per ISO week / per day and event type (shape columns)")
    p.add_argument("--rps", type=float, default=2.0, help=f"request pace per second (capped at {MAX_RPS:g})")
    p.add_argument("--max-retries", type=int, default=60, help="retries per request on 429 / 5xx / network errors")
    p.add_argument("--timeout", type=float, default=90.0, help="HTTP timeout, seconds")
    p.add_argument("--time-budget-min", type=float, default=None,
                   help="stop asking for candles / settlement probes / ladder samples after this many minutes and write "
                        "what is there (newest first); re-run to continue")
    p.add_argument("--base-url", default=BASE_URL, help="API base URL")
    p.add_argument("--offline", action="store_true",
                   help="events stage only: rebuild kxbtcd_events.parquet from the checkpoints, without any request")
    p.add_argument("--fresh", action="store_true", help="discard checkpoints and start over")
    p.add_argument("-v", "--verbose", action="store_true", help="debug logging")
    args = p.parse_args(argv)
    args.events_page_size = max(1, min(args.events_page_size, EVENTS_PAGE_MAX))
    return args


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    logging.basicConfig(level=logging.DEBUG if args.verbose else logging.INFO, stream=sys.stderr,
                        format="%(asctime)s %(levelname)s %(message)s", datefmt="%H:%M:%S")
    logging.getLogger("httpx").setLevel(logging.WARNING)
    logging.getLogger("httpcore").setLevel(logging.WARNING)
    state_dir = Path(args.out_dir) / STATE_DIRNAME
    if args.fresh and state_dir.exists():
        shutil.rmtree(state_dir)
    state_dir.mkdir(parents=True, exist_ok=True)
    if args.stage == "stats":
        stage_stats(args)
        return 0
    if args.offline:
        if args.stage != "events":
            log.error("--offline only applies to the events stage")
            return 2
        cutoff = load_json(state_dir / "cutoff.json").get("market_settled_ts")
        if not cutoff:
            log.error("no checkpointed historical cutoff yet: run an online stage first")
            return 2
        stage_events(None, args, int(epoch(cutoff) or 0), None)
        return 0
    deadline = time.monotonic() + args.time_budget_min * 60 if args.time_budget_min else None
    http = Http(args.base_url, args.rps, args.max_retries, args.timeout, deadline)
    status = 0
    try:
        cutoff_ts = get_cutoff(http, state_dir)
        candles = not args.skip_candles
        if args.stage in ("all", "btcd"):
            # In "all" the KXBTCD candles are the bulk of the work, so they run last.
            stage_recent(http, args, "KXBTCD", args.btcd_days, args.btcd_band, True, cutoff_ts, deadline,
                         with_candles=candles and args.stage == "btcd")
        if args.stage in ("all", "events"):
            stage_events(http, args, cutoff_ts, deadline)
        if args.stage in ("all", "btc"):
            stage_recent(http, args, "KXBTC", args.btc_days, args.btc_band, False, cutoff_ts, deadline, with_candles=candles)
        if args.stage == "all" and candles:
            stage_recent(http, args, "KXBTCD", args.btcd_days, args.btcd_band, True, cutoff_ts, deadline, with_candles=True)
    except AccessDenied as exc:
        log.error("access denied, stopping (not retried, not worked around): %s", exc)
        status = 2
    except (GiveUp, RuntimeError) as exc:
        log.error("stopped: %s - re-run the same command to resume", exc)
        status = 1
    except KeyboardInterrupt:
        log.error("interrupted - re-run the same command to resume")
        status = 130
    finally:
        log.info("HTTP: %s", http.summary())
        http.close()
    if status == 0 and args.stage == "all":
        stage_stats(args)
    return status


if __name__ == "__main__":
    sys.exit(main())
