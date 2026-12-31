"""Download the price-level ladders of any crypto series: every strike with its result, and one-minute quotes.

Works for the hourly series (``KXBTCD``, ``KXETHD``, ``KXSOLE``, ...) and for the daily, weekly, monthly and yearly
ones.  Nothing about a coin is written into this file: the strikes, their distance and the settled price are read from
the markets themselves.

  markets   every settled market of the series -> ``data/kalshi/ladders/<SERIES>_markets/YYYY-MM.parquet`` by month of close:
            ticker, event_ticker, series_ticker, strike_type, floor_strike, cap_strike, open_time, close_time,
            settlement_ts, result, expiration_value, last_price, volume, open_interest, source
  live      candles of every strike of an event with one request (50 tokens), for events still in the live tier
  archive   candles of the strikes near the price, one request a strike, for older events.  ``--strikes`` says how many
            on each side, ``--share`` which part of the events (a fixed random sample, so stopping early leaves a
            fair one).  The price is the official index at the moment the quotes start (``--by open``), which a trader
            knew then.  ``--by settled`` takes the settled price, which nobody knew: a study must not read
            anything into which strikes are there

Quotes go to ``data/kalshi/ladders/<SERIES>/YYYY-MM-DD.parquet`` (day of close, UTC) with the candle columns of
``kalshi_15m.py`` plus ``event_ticker``; ``ledger.jsonl`` has one line an event.  ``--hours`` is how long before the
close the quotes start.

Usage: uv run --with httpx --with pandas --with pyarrow python research/fetch/ladders.py markets --series KXETHD KXSOLD
       ... ladders.py live --series KXETHD KXSOLD --hours 1
"""

from __future__ import annotations

import argparse
import hashlib
import json
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import pandas as pd

from kalshi_15m import CANDLE_COLUMNS, atomic_write_parquet, candle_row, rows_to_frame, to_float, to_utc_ns
from kalshi_api import Kalshi

ROOT = Path(__file__).resolve().parents[2]
TIMES = ("open_time", "close_time", "settlement_ts")
TEXTS = ("ticker", "event_ticker", "series_ticker", "strike_type", "result", "source")
NUMBERS = {
    "floor_strike": "floor_strike", "cap_strike": "cap_strike", "expiration_value": "expiration_value",
    "last_price": "last_price_dollars", "volume": "volume_fp", "open_interest": "open_interest_fp",
}
COLUMNS = ["ticker", "event_ticker", "series_ticker", "strike_type", "floor_strike", "cap_strike", *TIMES, "result",
           "expiration_value", "last_price", "volume", "open_interest", "source"]


def with_strikes(markets: pd.DataFrame) -> pd.DataFrame:
    """Some coins (Dogecoin) state no strike in the market's fields: then the end of its name has it."""
    named = pd.to_numeric(markets["ticker"].str.extract(r"-T([0-9.]+)$", expand=False), errors="coerce").astype("float64")
    return markets.assign(floor_strike=markets["floor_strike"].where(markets["floor_strike"].notna() | markets["cap_strike"].notna(), named))


def market_frame(markets: list[dict], series: str, source: str) -> pd.DataFrame:
    settled = [m for m in markets if m.get("result") in ("yes", "no")]
    d = {k: [m.get(k) for m in settled] for k in ("ticker", "event_ticker", "strike_type", "result")}
    d |= {k: to_utc_ns([m.get(k) for m in settled]) for k in TIMES}
    d |= {k: to_float([m.get(raw) for m in settled]) for k, raw in NUMBERS.items()}
    frame = pd.DataFrame(d)
    frame["series_ticker"], frame["source"] = series, source
    for k in TEXTS:
        frame[k] = frame[k].astype("string")
    return with_strikes(frame)[COLUMNS]


def list_markets(api: Kalshi, series: str, o: argparse.Namespace) -> None:
    """Reads each list down to ``--from`` on the first run.  Later runs add what is new at the top, and go on at the
    bottom when ``--from`` is earlier than before.

    ``state.json`` has for each tier the cursor of an unfinished walk or "complete", and in ``<tier>_end`` where the
    finished walk stopped: ``back_to`` is the oldest close it saw (null: the list ended) and ``cursor`` goes on from there.
    """
    state_dir = o.state_dir / series
    state_dir.mkdir(parents=True, exist_ok=True)
    state = state_dir / "state.json"
    done = json.loads(state.read_text()) if state.exists() else {}
    since = pd.Timestamp(o.start, tz="UTC")

    def pages(tier: str, path: str, cursor: str | None, extra: dict):
        for markets, following in api.pages(path, "markets", cursor=cursor, series_ticker=series, limit=1000, **extra):
            wrong = {m["ticker"].split("-")[0] for m in markets} - {series}
            if wrong:
                raise RuntimeError(f"{series}: the list also holds {sorted(wrong)[:5]}")
            last = min((m["close_time"] for m in markets), default=None)
            print(f"{series} {tier}: {len(markets)} markets, back to {last}, {api.told()}", flush=True)
            yield markets, market_frame(markets, series, tier), following, last

    def keep(tier: str, markets: list[dict], frame: pd.DataFrame) -> None:
        if markets:
            key = hashlib.sha1(markets[0]["ticker"].encode()).hexdigest()[:12]
            atomic_write_parquet(frame, state_dir / f"{tier}-{key}.parquet")

    for tier, path, extra in (("live", "/markets", {"status": "settled"}), ("historical", "/historical/markets", {})):
        if done.get(tier):  # not the first run: what settled since then is at the top
            # Only this tier's files count: a market that has moved to the archive is read again there, for its ``source``.
            known = {t for p in state_dir.glob(f"{tier}-*.parquet") for t in pd.read_parquet(p, columns=["ticker"])["ticker"]}
            fresh = []
            for markets, frame, _, _ in pages(tier, path, None, extra):
                if set(frame["ticker"]) <= known:
                    break
                fresh.append((markets, frame))
            for page in reversed(fresh):  # only now and oldest first: a run that is broken off must not leave known pages above unread ones
                keep(tier, *page)
        end = done.get(f"{tier}_end")
        if done.get(tier) == "complete":
            if end is None:  # written before the end was kept: read the list once more
                cursor = None
            elif end["back_to"] is not None and pd.Timestamp(end["back_to"]) >= since:
                cursor = end["cursor"]
            else:
                continue
        else:
            cursor = done.get(tier)
        for markets, frame, following, last in pages(tier, path, cursor, extra):
            keep(tier, markets, frame)
            enough = not following or (last is not None and pd.Timestamp(last) < since)
            done[tier] = "complete" if enough else following
            if enough:
                done[f"{tier}_end"] = {"back_to": last if following else None, "cursor": following}
            state.write_text(json.dumps(done))
            if enough:
                break
    parts = sorted(state_dir.glob("*.parquet"))
    if not parts:
        print(series, "has no settled market", flush=True)
        return
    d = pd.concat([pd.read_parquet(p) for p in parts], ignore_index=True)
    d = d.sort_values(["close_time", "event_ticker", "floor_strike", "ticker", "source"]).drop_duplicates("ticker")
    out = o.out_dir / f"{series}_markets"
    out.mkdir(parents=True, exist_ok=True)
    for name, part in d.groupby(d["close_time"].dt.strftime("%Y-%m")):
        atomic_write_parquet(part, out / f"{name}.parquet")
    print(f"{series}: {len(d):,} markets of {d['event_ticker'].nunique():,} events, {d['close_time'].min()} to {d['close_time'].max()}", flush=True)


def ladders(series: str, o: argparse.Namespace) -> pd.DataFrame:
    d = pd.concat([pd.read_parquet(p) for p in sorted((o.out_dir / f"{series}_markets").glob("*.parquet"))], ignore_index=True)
    d = with_strikes(d[d["close_time"] > pd.Timestamp(o.start, tz="UTC")])
    if o.end:
        d = d[d["close_time"] <= pd.Timestamp(o.end, tz="UTC")]
    return d


def event_candles(api: Kalshi, series: str, event: str, start: int, end: int, period: int) -> list[tuple]:
    """All strikes of an event.  The answer is cut when it grows too long and then says where to go on."""
    rows: list[tuple] = []
    while start < end:
        answer = api.get(f"/series/{series}/events/{event}/candlesticks", start_ts=start, end_ts=end, period_interval=period) or {}
        for name, candles in zip(answer.get("market_tickers") or [], answer.get("market_candlesticks") or []):
            rows += [candle_row(name, c) for c in candles]
        until = int(answer.get("adjusted_end_ts") or end)
        if until >= end or until <= start:
            break
        start = until
    return rows


def near(part: pd.DataFrame, price: float, strikes: int) -> pd.DataFrame:
    """The markets whose level is among the closest ``strikes`` on each side of the price."""
    # The level goes in before the filter: assigned to an empty frame it would bring back every row, without a ticker.
    d = part.assign(level=part["floor_strike"].fillna(part["cap_strike"]))
    below = d[d["level"] <= price].nlargest(strikes, "level")
    above = d[d["level"] > price].nsmallest(strikes, "level")
    return pd.concat([below, above])


class Index:
    """The official index of one coin, to know the price at the moment the quotes start."""

    def __init__(self, folder: Path) -> None:
        self.folder, self.months = folder, {}
        self.lock = threading.Lock()

    def at(self, ts: int) -> float:
        name = f"{pd.Timestamp(ts, unit='s'):%Y-%m}"
        with self.lock:
            if name not in self.months:
                file = self.folder / f"{name}.parquet"
                self.months[name] = pd.read_parquet(file) if file.exists() else None
        d = self.months[name]
        if d is None:
            return np.nan
        i = d["ts"].searchsorted(ts, side="right") - 1
        if i < 0 or ts - d["ts"].iloc[i] > 3600:
            return np.nan
        return d["n"].iloc[i] / 60 / 10.0 ** int(d["dec"].iloc[i])


def quotes(api: Kalshi, o: argparse.Namespace) -> None:
    jobs = []
    for series in o.series:
        d = ladders(series, o)
        folder = o.out_dir / series
        folder.mkdir(parents=True, exist_ok=True)
        ledger = folder / "ledger.jsonl"
        done = {json.loads(x)["event"] for x in ledger.read_text().splitlines()} if ledger.exists() else set()
        d = d[(d["source"] == "live") == (o.step == "live")]
        index = Index(o.index_dir / o.coin[series]) if o.step == "archive" else None
        for event, part in d.groupby("event_ticker"):
            draw = int(hashlib.sha1(event.encode()).hexdigest()[:8], 16) / 2**32
            if event in done or (o.step == "archive" and draw >= o.share) or part["volume"].sum() <= 0:
                continue
            jobs.append((part["close_time"].max(), series, event, part, index))
    jobs.sort(key=lambda j: (j[0].floor("D"), j[1], j[0]), reverse=True)
    print(f"{len(jobs):,} events to ask for", flush=True)
    began, count, lock = time.monotonic(), 0, threading.Lock()
    period = o.period

    def one(job: tuple) -> tuple[str, str, str, list[tuple], int]:
        close, series, event, part, index = job
        end = int(close.timestamp())
        start = max(end - round(o.hours * 3600), int(part["open_time"].min().timestamp()))
        if index is None:
            return series, event, close, event_candles(api, series, event, start, end, period), len(part)
        price = index.at(start) if o.by == "open" else part["expiration_value"].max()
        if not np.isfinite(price):
            return series, event, close, [], -1
        rows: list[tuple] = []
        chosen = near(part, price, o.strikes)
        if chosen.empty:
            return series, event, close, [], -1
        for t in chosen["ticker"]:
            answer = api.get(f"/historical/markets/{t}/candlesticks", start_ts=start, end_ts=end, period_interval=period)
            rows += [candle_row(t, c) for c in (answer or {}).get("candlesticks") or []]
        return series, event, close, rows, len(chosen)

    def write(results: list[tuple]) -> None:
        by_day: dict[tuple[str, str], list[tuple]] = {}
        for r in results:
            by_day.setdefault((r[0], f"{r[2] - pd.Timedelta(seconds=1):%Y-%m-%d}"), []).append(r)
        for (series, day), group in by_day.items():
            frames = []
            for _, event, _, rows, _ in group:
                f = rows_to_frame(rows)[list(CANDLE_COLUMNS)]
                f.insert(0, "event_ticker", pd.Series(event, index=f.index, dtype="string"))
                frames.append(f)
            path = o.out_dir / series / f"{day}.parquet"
            new = pd.concat(frames, ignore_index=True)
            if len(new):
                if path.exists():
                    new = pd.concat([pd.read_parquet(path), new], ignore_index=True)
                new = new.drop_duplicates(["ticker", "end_period_ts"]).sort_values(["ticker", "end_period_ts"])
                atomic_write_parquet(new, path)
            with (o.out_dir / series / "ledger.jsonl").open("a") as handle:
                for _, event, close, rows, asked in group:
                    if asked >= 0:  # no price to choose by, or no strike to choose: a later run tries again
                        handle.write(json.dumps({"event": event, "close": close.isoformat(), "strikes": asked, "candles": len(rows)}) + "\n")

    with ThreadPoolExecutor(o.workers) as pool:
        size = 24 * max(1, len(o.series))
        for i in range(0, len(jobs), size):
            results = list(pool.map(one, jobs[i : i + size]))
            write(results)
            with lock:
                count += len(results)
            print(f"{count:,} of {len(jobs):,} events, {sum(len(r[3]) for r in results):,} candles, at {results[-1][2]}, {(time.monotonic() - began) / 60:.0f} min, {api.told()}", flush=True)


def main() -> None:
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("step", choices=("markets", "live", "archive"))
    a.add_argument("--series", nargs="+", required=True)
    a.add_argument("--from", dest="start", default="2024-01-01", help="first close, UTC")
    a.add_argument("--to", dest="end", default=None, help="last close, UTC")
    a.add_argument("--hours", type=float, default=1.0)
    a.add_argument("--period", type=int, choices=(1, 60, 1440), default=1, help="minutes a candle")
    a.add_argument("--strikes", type=int, default=5)
    a.add_argument("--share", type=float, default=1.0)
    a.add_argument("--by", choices=("open", "settled"), default="open")
    a.add_argument("--coin", nargs="*", default=[], help="SERIES=COIN when the index folder does not follow from the name")
    a.add_argument("--out-dir", type=Path, default=ROOT / "data/kalshi/ladders")
    a.add_argument("--index-dir", type=Path, default=ROOT / "data/kalshi/index")
    a.add_argument("--state-dir", type=Path, default=ROOT / "data/kalshi/_state_ladders")
    a.add_argument("--workers", type=int, default=6)
    o = a.parse_args()
    named = dict(x.split("=") for x in o.coin)
    o.coin = {s: named.get(s) or s.removeprefix("KX").removesuffix("D") for s in o.series}
    api = Kalshi(connections=o.workers)
    if o.step == "markets":
        with ThreadPoolExecutor(min(o.workers, 3)) as pool:
            for _ in pool.map(lambda s: list_markets(api, s, o), o.series):
                pass
    else:
        quotes(api, o)


if __name__ == "__main__":
    main()
