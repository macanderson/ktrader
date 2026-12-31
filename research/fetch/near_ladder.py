"""Quotes of the hourly strikes nearest to the strike of the 15-minute market that closes at the same moment.

In the last quarter of every hour two kinds of contract settle on the same number: the coin's 15-minute market and its
hourly ladder.  This program fetches the few strikes of the ladder around the 15-minute strike, for the last minutes.

The strikes come from the ladder itself: from Kalshi's list of the series, or, with ``--grid``, by asking for the names that a
grid gives.  ``100:0.01,250:0.01`` means levels one cent under every multiple of 100 and of 250 dollars, ``0.25:0.0001``
levels a hundredth of a cent under every quarter.  The day's last ladder (17:00 in New York) can have wider steps that
start anywhere: ``10:0.01:9@17`` asks for nine levels on each side of a finer grid, for that hour only.  Asking by name costs far less: a ladder can have 300 strikes.

Output: ``<out>/<NAME>_markets.parquet`` (ticker, event_ticker, floor_strike, close_time, result, expiration_value, volume,
window_ticker, window_strike) and ``<out>/<NAME>/YYYY-MM-DD.parquet`` with the columns of ``kxbtcd_candles_1m_recent.parquet``, one
file a day of closes (UTC); ``<out>/<NAME>/ledger.jsonl`` has one line a day.  Newest day first, and it can be resumed.

Usage: uv run --with httpx --with pandas --with pyarrow python research/fetch/near_ladder.py --ladder KXBTCD --windows <markets file> \
         --from 2026-02-20 --to 2026-12-06 --grid 100:0.01,250:0.01 --name KXBTCD_near15m
"""

from __future__ import annotations

import argparse
import json
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from pathlib import Path
from zoneinfo import ZoneInfo

import pandas as pd

from kalshi_15m import CANDLE_COLUMNS, atomic_write_parquet, candle_row, rows_to_frame
from kalshi_api import Kalshi
from ladders import market_frame

EASTERN = ZoneInfo("America/New_York")
NAMES = 150  # market names in one request
LIVE = pd.Timedelta(days=60)  # older events are not worth asking whether the live tier still has them
PERIODS = 9_500  # documented cap 10,000: markets x minutes


def closes_with_strikes(file: Path, start: pd.Timestamp, end: pd.Timestamp) -> pd.DataFrame:
    """The 15-minute windows that close on a full hour in (start, end]."""
    m = pd.read_parquet(file, columns=["ticker", "strike", "close_time"])
    m = m[(m["close_time"] > start) & (m["close_time"] <= end) & (m["close_time"].dt.minute == 0) & m["strike"].notna()]
    return m.rename(columns={"ticker": "window_ticker", "strike": "window_strike"}).drop_duplicates("close_time")


def event_of(series: str, close: pd.Timestamp) -> str:
    local = close.tz_convert(EASTERN)
    again = "EST" if local.fold else ""  # the hour that the clock change in autumn repeats
    return f"{series}-{local.strftime('%y%b%d%H').upper()}{again}"


def levels(strike: float, grids: list[list[str]], each_side: int) -> list[str]:
    """The names of the levels of every grid that can be among the nearest."""
    found: set[Decimal] = set()
    for grid in grids:
        step, under = Decimal(grid[0]), Decimal(grid[1])
        reach = int(grid[2]) if len(grid) > 2 else each_side
        base = int((Decimal(repr(strike)) + under) // step)
        found |= {(base + k) * step - under for k in range(-reach, reach + 2)}
    return [f"{x:f}" for x in sorted(found) if x > 0]


def grids_of(text: str) -> list[tuple[list[str], str]]:
    """``5:0.01,10:0.01:9@17`` -> the parts of each grid, and the New York hour it is for ("" is every hour)."""
    return [(grid.split(":"), hour) for grid, _, hour in (x.partition("@") for x in text.split(","))]


def by_name(api: Kalshi, series: str, windows: pd.DataFrame, grids: list[tuple[list[str], str]], each_side: int, pool: ThreadPoolExecutor) -> pd.DataFrame:
    names = []
    for w in windows.itertuples():
        hour = str(w.close_time.tz_convert(EASTERN).hour)
        wanted = [g for g, only in grids if only in ("", hour)]
        names += [f"{event_of(series, w.close_time)}-T{x}" for x in levels(w.window_strike, wanted, each_side)]
    parts = [names[i : i + NAMES] for i in range(0, len(names), NAMES)]

    def ask(part: list[str]) -> pd.DataFrame:
        answer = api.get("/historical/markets", tickers=",".join(part), limit=1000) or {}
        return market_frame(answer.get("markets") or [], series, "historical")

    return pd.concat(list(pool.map(ask, parts)), ignore_index=True)


def by_event(api: Kalshi, series: str, windows: pd.DataFrame, pool: ThreadPoolExecutor) -> pd.DataFrame:
    """Whole ladders, one event at a time for 10 tokens.  An archived event answers without its markets."""
    if windows.empty:
        return market_frame([], series, "live")

    def ask(close: pd.Timestamp) -> pd.DataFrame:
        event = (api.get(f"/events/{event_of(series, close)}", with_nested_markets="true") or {}).get("event") or {}
        return market_frame(event.get("markets") or [], series, "live")

    return pd.concat(list(pool.map(ask, windows["close_time"])), ignore_index=True)


def by_list(api: Kalshi, series: str, start: pd.Timestamp, end: pd.Timestamp) -> pd.DataFrame:
    """Kalshi's list of the series, newest first, until it is behind ``start``.  Rows after ``end`` are not kept."""
    frames = []
    cutoff = pd.Timestamp(api.get("/historical/cutoff")["market_settled_ts"])
    for path, source, extra in (
        ("/markets", "live", {"status": "settled", "max_close_ts": int(end.timestamp()), "min_close_ts": int(start.timestamp())}),
        ("/historical/markets", "historical", {}),
    ):
        if source == "historical" and start >= cutoff:
            break
        for markets, _ in api.pages(path, "markets", series_ticker=series, limit=1000, **extra):
            if not markets:
                break
            f = market_frame(markets, series, source)
            frames.append(f[(f["close_time"] > start) & (f["close_time"] <= end)])
            print(f"{series} {source}: back to {f['close_time'].min()}, {api.told()}", flush=True)
            if source == "historical" and min(pd.Timestamp(m["close_time"]) for m in markets) <= start:
                break
    return pd.concat(frames, ignore_index=True)


def nearest(markets: pd.DataFrame, windows: pd.DataFrame, each_side: int) -> pd.DataFrame:
    m = markets.drop_duplicates("ticker").merge(windows, on="close_time")
    # Some coins state no strike: then the name has it.
    named = pd.to_numeric(m["ticker"].str.extract(r"-T([0-9.]+)$", expand=False), errors="coerce")
    m["floor_strike"] = m["floor_strike"].fillna(named.astype("float64"))
    m = m[m["strike_type"].isin(["greater", "custom"]) & m["ticker"].str.contains("-T") & m["floor_strike"].notna()]
    m["far"] = m["floor_strike"] - m["window_strike"]
    m["below"] = m["far"] <= 0
    m["rank"] = m["far"].abs().groupby([m["event_ticker"], m["below"]]).rank(method="first")
    keep = ["ticker", "event_ticker", "floor_strike", "close_time", "result", "expiration_value", "volume", "source", "settlement_ts",
            "window_ticker", "window_strike"]
    return m[m["rank"] <= each_side].sort_values(["close_time", "floor_strike"])[keep].reset_index(drop=True)


def live_candles(api: Kalshi, markets: pd.DataFrame, minutes: int) -> list[tuple]:
    """Whole events together, as many hours to a request as the cap allows."""
    rows: list[tuple] = []
    events = [part for _, part in markets.groupby("close_time")]
    while events:
        take = 1
        while take < len(events):
            count = sum(len(e) for e in events[: take + 1])
            span = (events[take]["close_time"].iloc[0] - events[0]["close_time"].iloc[0]).total_seconds() / 60 + minutes + 1
            if count * span > PERIODS or count > 100:
                break
            take += 1
        some, events = pd.concat(events[:take]), events[take:]
        ends = {t: int(c.timestamp()) for t, c in zip(some["ticker"], some["close_time"])}
        answer = api.get("/markets/candlesticks", market_tickers=",".join(ends), start_ts=min(ends.values()) - minutes * 60,
                         end_ts=max(ends.values()), period_interval=1)
        for entry in (answer or {}).get("markets") or []:
            end = ends[entry["market_ticker"]]
            rows += [candle_row(entry["market_ticker"], c) for c in entry.get("candlesticks") or [] if end - minutes * 60 <= c["end_period_ts"] <= end]
    return rows


def main() -> None:
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("--ladder", required=True)
    a.add_argument("--windows", type=Path, required=True, help="markets file of the coin's 15-minute series")
    a.add_argument("--from", dest="start", required=True)
    a.add_argument("--to", dest="end", required=True, help="last close, UTC, included")
    a.add_argument("--grid", default="", help="ask for strikes by name: STEP:UNDER[:HOW MANY EACH SIDE][@HOUR IN NEW YORK] in dollars, comma separated")
    a.add_argument("--each-side", type=int, default=2)
    a.add_argument("--minutes", type=int, default=16)
    a.add_argument("--name", required=True)
    a.add_argument("--out-dir", type=Path, required=True)
    a.add_argument("--workers", type=int, default=10)
    o = a.parse_args()
    start, end = pd.Timestamp(o.start, tz="UTC"), pd.Timestamp(o.end, tz="UTC")
    api = Kalshi(connections=o.workers)
    folder = o.out_dir / o.name
    folder.mkdir(parents=True, exist_ok=True)
    file, ledger = o.out_dir / f"{o.name}_markets.parquet", folder / "ledger.jsonl"
    windows = closes_with_strikes(o.windows, start, end)
    with ThreadPoolExecutor(o.workers) as pool:
        if not file.exists():
            if o.grid:
                found = by_event(api, o.ladder, windows[windows["close_time"] > pd.Timestamp.now(tz="UTC") - LIVE], pool)
                rest = windows[~windows["close_time"].isin(found["close_time"])]
                print(f"{o.ladder}: {found['event_ticker'].nunique()} hours by event, {len(rest)} by name, {api.told()}", flush=True)
                if len(rest):
                    found = pd.concat([found, by_name(api, o.ladder, rest, grids_of(o.grid), o.each_side, pool)], ignore_index=True)
            else:
                found = by_list(api, o.ladder, start, end)
            atomic_write_parquet(nearest(found, windows, o.each_side), file)
        m = pd.read_parquet(file)
        per_hour = m.groupby("event_ticker").size()
        print(f"{o.name}: {(per_hour < 2 * o.each_side).sum()} hours have fewer than {2 * o.each_side} strikes", flush=True)
        print(f"{o.name}: {len(m):,} markets of {m['event_ticker'].nunique():,} hours, {len(windows):,} hours have a 15-minute strike, {api.told()}", flush=True)
        done = {json.loads(x)["day"] for x in ledger.read_text().splitlines()} if ledger.exists() else set()
        days = m.groupby((m["close_time"] - pd.Timedelta(seconds=1)).dt.strftime("%Y-%m-%d"))
        began, lock = time.monotonic(), threading.Lock()

        def archived(market: tuple[str, int]) -> list[tuple]:
            name, close = market
            answer = api.get(f"/historical/markets/{name}/candlesticks", start_ts=close - o.minutes * 60, end_ts=close, period_interval=1)
            return [candle_row(name, c) for c in (answer or {}).get("candlesticks") or [] if close - o.minutes * 60 <= c["end_period_ts"] <= close]

        def save(day: str, part: pd.DataFrame, rows: list[tuple]) -> None:
            frame = rows_to_frame(rows)[list(CANDLE_COLUMNS)].drop_duplicates(["ticker", "end_period_ts"]).rename(columns={"end_period_ts": "ts"})
            frame.insert(1, "event_ticker", frame["ticker"].str.rsplit("-", n=1).str[0])
            if len(frame):
                atomic_write_parquet(frame.sort_values(["ts", "ticker"]), folder / f"{day}.parquet")
            line = {"day": day, "markets": len(part), "with_candles": int(frame["ticker"].nunique()), "candles": len(frame)}
            with lock, ledger.open("a") as handle:
                handle.write(json.dumps(line) + "\n")
            print(o.name, json.dumps(line), f"{(time.monotonic() - began) / 60:.1f} min, {api.told()}", flush=True)

        def live(day: str) -> tuple[str, list[tuple]]:
            """A day that is still in the live tier takes four requests, so several days run at once.

            The live tier keeps candles for some days longer than the archive's cutoff says, so ``source`` does not decide.
            """
            part = days.get_group(day)
            rows = live_candles(api, part, o.minutes) if part["close_time"].max() > pd.Timestamp.now(tz="UTC") - LIVE else []
            if {r[0] for r in rows} >= set(part["ticker"]):
                save(day, part, rows)
                return day, []
            return day, rows

        for day, rows in list(pool.map(live, sorted(set(days.groups) - done, reverse=True))):
            part = days.get_group(day)
            rest = part[~part["ticker"].isin({r[0] for r in rows})]
            if not rows and day in {json.loads(x)["day"] for x in (ledger.read_text().splitlines() if ledger.exists() else [])}:
                continue
            for got in pool.map(archived, [(t, int(c.timestamp())) for t, c in zip(rest["ticker"], rest["close_time"])]):
                rows += got
            save(day, part, rows)


if __name__ == "__main__":
    main()
