"""Checks of the fetch programs, without the network.

Run: uv run --with httpx --with pandas --with pyarrow --with scipy --with pytest pytest research/fetch/test_fetch.py
"""

from __future__ import annotations

import argparse
import datetime as dt
import importlib.util
import json
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).parent))
import coinbase  # noqa: E402
import exchange_sample  # noqa: E402
import httpx  # noqa: E402
import kalshi_15m  # noqa: E402
import kalshi_api  # noqa: E402
import kalshi_hourly  # noqa: E402
import kalshi_trades  # noqa: E402
import ladders  # noqa: E402
import near_ladder  # noqa: E402
import official_index  # noqa: E402
import quotes  # noqa: E402
import spot  # noqa: E402
import tapes  # noqa: E402
import trade_sample  # noqa: E402
import window_tapes  # noqa: E402
import window_quotes  # noqa: E402
from kalshi_api import Kalshi, Refused, Stream  # noqa: E402


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> list[float]:
    """A clock that only sleeping moves.  Gives the waits."""
    now, slept = [1_000_000.0], []

    def sleep(seconds: float) -> None:
        slept.append(seconds)
        now[0] += seconds

    monkeypatch.setattr(kalshi_api.time, "sleep", sleep)
    monkeypatch.setattr(kalshi_api.time, "time", lambda: now[0])
    monkeypatch.setattr(kalshi_api.random, "uniform", lambda a, b: a)
    return slept


def client(tmp_path: Path, answers: list[httpx.Response]) -> Kalshi:
    api = Kalshi(Stream(tmp_path / "stream", tokens=1e9))
    api.http = httpx.Client(transport=httpx.MockTransport(lambda _: answers.pop(0)))
    return api


def test_refusals_in_a_row_double_the_wait_and_an_answer_ends_that(tmp_path: Path, clock: list[float]) -> None:
    refused = httpx.Response(429, headers={"x-ratelimit-cost": "50", "x-ratelimit-remaining": "10"})
    answer = httpx.Response(200, json={"a": 1})
    api = client(tmp_path, [*[refused] * 8, answer, refused, answer])
    assert api.get("/x") == {"a": 1}
    assert clock == pytest.approx([1, 2, 4, 8, 16, 32, 64, 64], abs=0.01)
    assert api.get("/x") == {"a": 1}
    assert clock[-1] == pytest.approx(1, abs=0.01)
    assert (api.answered, api.refused) == (2, 9)


def test_a_refused_call_waits_as_long_as_the_answer_says(tmp_path: Path, clock: list[float]) -> None:
    api = client(tmp_path, [httpx.Response(429, headers={"retry-after": "17"}), httpx.Response(200, json={"a": 1})])
    assert api.get("/x") == {"a": 1}
    assert clock == pytest.approx([17], abs=0.01)


def test_a_refusal_quiets_every_program(tmp_path: Path, clock: list[float]) -> None:
    first = client(tmp_path, [httpx.Response(429), httpx.Response(429), httpx.Response(200, json={})])
    first.get("/x")
    with first.stream.turn() as then:
        then(kalshi_api.wait_after(3, httpx.Headers(), 10), True)
    client(tmp_path, [httpx.Response(200, json={})]).get("/y")
    assert clock[-1] == pytest.approx(4, abs=0.01)


def test_programs_ask_one_at_a_time(tmp_path: Path) -> None:
    inside, most = [0], [0]

    def answer(_: httpx.Request) -> httpx.Response:
        inside[0] += 1
        most[0] = max(most[0], inside[0])
        threading.Event().wait(0.01)
        inside[0] -= 1
        return httpx.Response(200, json={})

    programs = [client(tmp_path, []) for _ in range(4)]
    for program in programs:
        program.http = httpx.Client(transport=httpx.MockTransport(answer))
    with ThreadPoolExecutor(8) as pool:
        list(pool.map(lambda i: programs[i % 4].get("/x"), range(24)))
    assert most == [1]


def test_an_unknown_thing_is_none_and_a_closed_door_stops(tmp_path: Path) -> None:
    api = client(tmp_path, [httpx.Response(404), httpx.Response(403, text="no")])
    assert api.get("/x") is None
    with pytest.raises(Refused, match="403"):
        api.get("/x")


def test_programs_share_one_pace(tmp_path: Path, clock: list[float]) -> None:
    first, second = Stream(tmp_path / "s", tokens=100), Stream(tmp_path / "s", tokens=100)
    for stream in (first, second, first):
        with stream.turn() as then:
            then(100 / stream.tokens, False)
    assert clock == pytest.approx([1.0, 1.0], abs=0.01)


def test_the_pace_never_passes_the_documented_limit() -> None:
    assert kalshi_api.TOKENS < kalshi_api.REFILL


def test_a_chart_gives_the_moment_a_value_is_known_and_drops_the_overwritten_last_point() -> None:
    details = {"maturity_ts_ms": 3000, "timeseries": [{"t": 1000, "v": 1.5}, {"t": 2000, "v": 2.5}, {"t": 3000, "v": 9.0}]}
    assert official_index.points({"live_data": {"details": details}}).tolist() == [[2.0, 1.5], [3.0, 2.5]]
    assert len(official_index.points(None)) == 0


@pytest.mark.parametrize(("price", "dec"), [(95_000.12, 2), (0.0712345, 6), (2.35, 4)])
def test_the_index_is_stored_as_whole_steps(price: float, dec: int) -> None:
    rng = np.random.default_rng(1)
    readings = (round(price * 10**dec) + rng.integers(-50, 50, 5000).cumsum()) / 10**dec
    average = np.convolve(readings, np.ones(60) / 60, "valid")
    assert official_index.decimals(average) == dec
    assert official_index.whole(average * 60, dec).all()


def test_coins_without_hourly_events_use_their_15_minute_events() -> None:
    close = pd.Timestamp("2026-10-01T12:00Z")
    assert official_index.ticker("ZEC", close) == "KXZEC15M-26OCT010800"
    assert official_index.ticker("DOGE", close) == "KXDOGED-26OCT0108"


def test_live_candles_stay_under_the_cap_and_inside_each_window() -> None:
    opens = pd.date_range("2026-12-01", periods=96, freq="15min", tz="UTC")
    markets = pd.DataFrame({"ticker": [f"T{i}" for i in range(96)], "open_time": opens, "close_time": opens + pd.Timedelta(minutes=15)})
    asked: list[str] = []

    class Api:
        def get(self, _: str, market_tickers: str, start_ts: int, end_ts: int, period_interval: int) -> dict:
            names = market_tickers.split(",")
            assert len(names) * ((end_ts - start_ts) / 60 + 1) <= window_quotes.PERIODS
            asked.extend(names)
            return {"markets": [{"market_ticker": n, "candlesticks": [{"end_period_ts": t} for t in range(start_ts, end_ts + 1, 60)]} for n in names]}

    rows = window_quotes.batch(Api(), markets)
    assert asked == list(markets["ticker"])
    assert {n: len([r for r in rows if r[0] == n]) for n in ("T0", "T95")} == {"T0": 17, "T95": 17}


def test_the_strikes_on_both_sides_of_the_price() -> None:
    part = pd.DataFrame({"ticker": list("abcdef"), "floor_strike": [1.0, 2, 3, 4, 5, None], "cap_strike": [None] * 5 + [1.0]})
    assert set(ladders.near(part, 3.0, 2)["ticker"]) == {"b", "c", "d", "e"}


def test_a_long_ladder_is_asked_for_until_its_end() -> None:
    starts: list[int] = []

    class Api:
        def get(self, _: str, start_ts: int, end_ts: int, period_interval: int) -> dict:
            starts.append(start_ts)
            return {"market_tickers": ["a"], "market_candlesticks": [[{"end_period_ts": start_ts + 60}]], "adjusted_end_ts": min(end_ts, start_ts + 1200)}

    assert len(ladders.event_candles(Api(), "S", "E", 0, 3600, 1)) == 3
    assert starts == [0, 1200, 2400]


def test_the_names_of_the_nearest_strikes() -> None:
    names = near_ladder.levels(76_747.72, [["100", "0.01"]], 2)
    assert names == ["76499.99", "76599.99", "76699.99", "76799.99", "76899.99", "76999.99"][: len(names)]
    assert {"76599.99", "76699.99", "76799.99", "76899.99"} <= set(names)
    assert {"67.4999", "67.7499", "67.9999", "68.2499"} <= set(near_ladder.levels(67.78, [["0.25", "0.0001"]], 2))
    assert len(near_ladder.levels(1700, [["10", "0.01", "9"]], 2)) == 20


def test_two_strikes_on_each_side_of_the_15_minute_strike() -> None:
    close = pd.Timestamp("2026-10-01T12:00Z")
    windows = pd.DataFrame({"window_ticker": ["W"], "window_strike": [0.0712], "close_time": [close]})
    names = [f"KXDOGED-26OCT0108-T{x}" for x in ("0.0649999", "0.0699999", "0.0709999", "0.0719999", "0.0729999", "0.0799999")]
    markets = pd.DataFrame({"ticker": names, "event_ticker": "KXDOGED-26OCT0108", "strike_type": "custom", "floor_strike": np.nan, "close_time": close,
                            "result": "no", "expiration_value": 0.07, "volume": 1.0, "source": "live", "settlement_ts": close})
    assert list(near_ladder.nearest(markets, windows, 2)["floor_strike"]) == [0.0699999, 0.0709999, 0.0719999, 0.0729999]


def test_a_grid_can_be_for_one_hour_only() -> None:
    assert near_ladder.grids_of("5:0.01,10:0.01:9@17") == [(["5", "0.01"], ""), (["10", "0.01", "9"], "17")]


def test_the_repeated_hour_of_the_clock_change_has_a_name_of_its_own() -> None:
    first, second = pd.Timestamp("2026-11-01T05:00Z"), pd.Timestamp("2026-11-01T06:00Z")
    assert [near_ladder.event_of("KXBTCD", x) for x in (first, second)] == ["KXBTCD-26NOV0101", "KXBTCD-26NOV0101EST"]
    assert official_index.ticker("ETH", second) == "KXETHD-26NOV0101EST"
    assert official_index.ticker("ZEC", second) == "KXZEC15M-26NOV010100EST"
    assert kalshi_hourly.hourly_event_ticker("KXBTCD", int(first.timestamp())) == "KXBTCD-26NOV0101"
    assert kalshi_hourly.hourly_event_ticker("KXBTCD", int(second.timestamp())) == "KXBTCD-26NOV0101EST"
    assert kalshi_hourly.ticker_close_time("BTCD-26NOV0101") == first
    assert kalshi_hourly.ticker_close_time("BTCD-26NOV0101EST") == second


class Listing:
    """A stand-in for Kalshi's list of settled markets: newest first, ``size`` a page.  ``fail_after`` breaks a run off."""

    def __init__(self, count: int, size: int = 2, series: str = "S") -> None:
        self.count, self.size, self.series = count, size, series
        self.fail_after: int | None = None
        self.asked = 0

    def market(self, i: int) -> dict:
        close = pd.Timestamp("2026-10-01T00:00Z") + pd.Timedelta(hours=i)
        return {"ticker": f"{self.series}-{i:04d}", "event_ticker": f"{self.series}-{i:04d}", "result": "yes", "strike_type": "greater",
                "floor_strike": 1.0, "close_time": close.isoformat(), "open_time": (close - pd.Timedelta(hours=1)).isoformat()}

    def page(self, cursor: str | None) -> dict:
        if self.asked == self.fail_after:
            raise ConnectionError("broken off")
        self.asked += 1
        top = int(cursor) if cursor else self.count  # a cursor stays at its market when newer ones come in
        rows = [self.market(i) for i in range(top - 1, max(top - self.size, 0) - 1, -1)]
        return {"markets": rows, "cursor": str(top - self.size) if top > self.size else ""}

    def grow(self, count: int, fail_after: int | None = None) -> None:
        self.count, self.fail_after, self.asked = count, fail_after, 0

    def get_json(self, path: str, params: dict, label: str = "") -> dict:
        return self.page(params.get("cursor")) if path == "/markets" else {"markets": [], "cursor": ""}

    def pages(self, path: str, key: str, cursor: str | None = None, **_: object):
        while True:
            answer = self.get_json(path, {"cursor": cursor})
            cursor = answer["cursor"]
            yield answer[key], cursor
            if not cursor:
                return

    def told(self) -> str:
        return ""


def test_a_broken_off_refresh_of_the_15_minute_list_leaves_no_hole(tmp_path: Path) -> None:
    api, paths = Listing(4), argparse.Namespace(state=tmp_path / "state.json")

    def run() -> set[str]:
        store = kalshi_15m.MarketStore(tmp_path / "raw.jsonl")
        kalshi_15m.sync_markets(api, store, kalshi_15m.load_state(paths, "S"), paths, lambda: False, ("live",))
        return set(store.rows)

    assert len(run()) == 4
    api.grow(10, fail_after=1)
    with pytest.raises(ConnectionError):
        run()
    api.grow(10)
    assert len(run()) == 10
    api.grow(10)
    run()
    assert api.asked == 1  # whole again, so one page is enough


def test_a_broken_off_refresh_of_a_window_list_leaves_no_hole(tmp_path: Path) -> None:
    api = Listing(4)

    def run() -> int:
        window_quotes.list_markets(api, "S", tmp_path)
        return len(pd.read_parquet(tmp_path / "S_markets.parquet"))

    assert run() == 4
    api.grow(10, fail_after=1)
    with pytest.raises(ConnectionError):
        run()
    api.grow(10)
    assert run() == 10


@pytest.mark.parametrize("keep", range(0, 7))
def test_a_kill_while_a_list_is_written_leaves_no_hole(tmp_path: Path, keep: int) -> None:
    """The refresh adds 6 markets in one write. The kill comes after ``keep`` of their lines and a half."""
    api, raw = Listing(4), tmp_path / "_S_raw.jsonl"

    def run() -> int:
        window_quotes.list_markets(api, "S", tmp_path)
        return len(pd.read_parquet(tmp_path / "S_markets.parquet"))

    assert run() == 4
    api.grow(10)
    assert run() == 10
    lines = raw.read_text().splitlines(keepends=True)
    raw.write_text("".join(lines[: 4 + keep]) + (lines[4 + keep][:20] if keep < 6 else ""))
    for _ in range(2):  # the second run reads what the first one wrote behind the cut
        api.grow(10)
        assert run() == 10


def test_a_line_behind_a_torn_one_is_kept(tmp_path: Path) -> None:
    path = tmp_path / "raw.jsonl"
    path.write_text('{"ticker": "S-1", "source": "live"}\n{"ticker": "S-')
    kalshi_15m.MarketStore(path).add([{"ticker": "S-2"}], "live")
    assert set(kalshi_15m.MarketStore(path).rows) == {"S-1", "S-2"}


def test_windows_whose_part_was_written_without_the_ledger_are_not_fetched_again(tmp_path: Path) -> None:
    def part(number: int, *tickers: str) -> None:
        rows = [quotes.candle_row(t, {"end_period_ts": 60 * i}) for t in tickers for i in (1, 2)]
        quotes.atomic_write_parquet(quotes.rows_to_frame(rows), tmp_path / f"part-{number:05d}.parquet")

    assert quotes.fetched(tmp_path) == set()
    part(1, "A", "B")
    (tmp_path / "ledger.jsonl").write_text('{"ticker": "A", "n": 2}\n{"ticker": "B", "n": 2}\n{"ticker": "EMPTY", "n": 0}\n')
    part(2, "C", "D")
    with (tmp_path / "ledger.jsonl").open("a") as ledger:
        ledger.write('{"ticker": "C", "n": 2}\n{"tick')
    for _ in range(2):
        assert quotes.fetched(tmp_path) == {"A", "B", "EMPTY", "C", "D"}
    lines = [json.loads(line) for line in (tmp_path / "ledger.jsonl").read_text().splitlines()]
    assert lines[-1] == {"ticker": "D", "n": 2} and len(lines) == 5


@pytest.mark.parametrize("written", [0, 1, 1.5, 2])
def test_trades_whose_part_was_written_without_the_ledger_are_not_fetched_again(tmp_path: Path, written: float) -> None:
    def trade(count: str) -> dict:
        return {"created_time": "2026-06-01T00:05:00Z", "yes_price_dollars": "0.50", "count_fp": count, "taker_side": "yes"}

    close = pd.Timestamp("2026-06-01T00:15:00Z")
    jobs = pd.DataFrame({"ticker": ["A", "B", "C"], "group": "random", "close": close, "close_time": close, "volume": [3.0, 9.0, 1.0]})
    tape = {"A": [trade("1.00"), trade("2.00")], "B": [trade("4.00")]}
    for program in (tapes, window_tapes):
        folder = tmp_path / program.__name__
        folder.mkdir()
        assert tapes.fetched(folder, jobs, program.entry_of) == set()
        tapes.pq.write_table(tapes.to_table(list(tape.items())), folder / "part-1.parquet")
        # The kill came after so many lines of the ledger.
        lines = [json.dumps(program.entry_of(job, len(tape[job.ticker]), sum(float(t["count_fp"]) for t in tape[job.ticker]))) + "\n" for job in jobs.head(2).itertuples(index=False)]
        whole = "".join(lines)
        (folder / "ledger.jsonl").write_text(whole[: int(len(whole) * written / 2)] if written != 1 else lines[0])
        for _ in range(2):
            assert tapes.fetched(folder, jobs, program.entry_of) == {"A", "B"}
        assert (folder / "ledger.jsonl").read_text() == whole
        assert [json.loads(line)["complete"] for line in lines] == [True, False]


def test_slices_whose_part_was_written_without_the_ledger_are_not_fetched_again(tmp_path: Path) -> None:
    times = pd.to_datetime(["2026-08-01T00:00:03Z", "2026-08-01T00:00:01Z", "2026-08-01T01:00:00Z"])
    pd.DataFrame({"ticker": ["X", "Y", "X"], "time": times, "at": [10, 10, 20]}).to_parquet(tmp_path / "part-1.parquet")
    (tmp_path / "ledger.jsonl").write_text('{"at": 5, "prints": 0, "seconds": 0}\n{"at": 20, "prints": 1, "seconds": 0.0}\n{"at": 1')
    for _ in range(2):
        assert exchange_sample.slices_on_disk(tmp_path) == {5, 10, 20}
    assert json.loads((tmp_path / "ledger.jsonl").read_text().splitlines()[-1]) == {"at": 10, "prints": 2, "seconds": 2.0}


def test_a_line_that_another_run_is_writing_is_left_alone(tmp_path: Path) -> None:
    path = tmp_path / "other.jsonl"
    path.write_text('{"ticker": "A"}\n{"tick')
    assert exchange_sample.ended_lines(path) == ['{"ticker": "A"}']
    assert path.read_text().endswith('{"tick')


def ladder_options(tmp_path: Path, **more: object) -> argparse.Namespace:
    return argparse.Namespace(**{"state_dir": tmp_path / "state", "out_dir": tmp_path / "out", "index_dir": tmp_path / "index", "start": "2024-01-01", "end": None, **more})


def test_a_ladder_list_gets_what_is_new_and_what_is_older(tmp_path: Path) -> None:
    api = Listing(48)

    def run(start: str) -> int:
        ladders.list_markets(api, "S", ladder_options(tmp_path, start=start))
        return sum(len(pd.read_parquet(p)) for p in (tmp_path / "out/S_markets").glob("*.parquet"))

    assert run("2026-10-02") == 26  # down to the first page that is behind the start
    api.grow(54, fail_after=1)
    with pytest.raises(ConnectionError):
        run("2026-10-02")
    api.grow(54)
    assert run("2026-10-02") == 32
    assert run("2026-09-01") == 54
    api.grow(54)
    assert run("2026-09-01") == 54
    assert api.asked == 1


def test_a_ladder_list_from_before_its_end_was_kept_is_read_again(tmp_path: Path) -> None:
    api, o = Listing(6), ladder_options(tmp_path)
    ladders.list_markets(api, "S", o)
    (tmp_path / "state/S/state.json").write_text(json.dumps({"live": "complete", "historical": "complete"}))
    api.grow(8)
    ladders.list_markets(api, "S", o)
    assert sum(len(pd.read_parquet(p)) for p in (tmp_path / "out/S_markets").glob("*.parquet")) == 8


def test_a_price_outside_the_ladder_gives_only_real_strikes() -> None:
    part = pd.DataFrame({"ticker": ["A", "B", "C"], "floor_strike": [10.0, 11.0, 12.0], "cap_strike": np.nan})
    assert list(ladders.near(part, 5.0, 2)["ticker"]) == ["A", "B"]
    assert list(ladders.near(part, 20.0, 2)["ticker"]) == ["C", "B"]


def test_a_strike_that_only_the_name_has_is_found_and_an_event_without_one_stays_open(tmp_path: Path) -> None:
    close = pd.Timestamp("2026-10-01T12:00Z")
    raw = {"event_ticker": "KXDOGED-26OCT0108", "strike_type": "custom", "result": "no", "open_time": "2026-10-01T11:00:00Z",
           "close_time": close.isoformat(), "volume_fp": "5", "expiration_value": "0.07"}
    names = ["KXDOGED-26OCT0108-T0.0699999", "KXDOGED-26OCT0108-T0.0719999"]
    frame = ladders.market_frame([{**raw, "ticker": t} for t in names], "KXDOGED", "historical")
    assert list(frame["floor_strike"]) == [0.0699999, 0.0719999]
    unnamed = ladders.market_frame([{**raw, "ticker": "KXDOGED-26OCT0109-X", "event_ticker": "KXDOGED-26OCT0109"}], "KXDOGED", "historical")
    folder = tmp_path / "out/KXDOGED_markets"
    folder.mkdir(parents=True)
    # A file from before the name was read has no strike.
    pd.concat([frame.assign(floor_strike=np.nan), unnamed]).to_parquet(folder / "2026-10.parquet")
    asked: list[str] = []
    api = argparse.Namespace(get=lambda path, **_: asked.append(path.split("/")[-2]), told=lambda: "")
    ladders.quotes(api, ladder_options(tmp_path, series=["KXDOGED"], coin={"KXDOGED": "DOGE"}, step="archive", by="settled",
                                       share=1.0, strikes=2, hours=1.0, period=1, workers=1))
    assert sorted(asked) == names
    lines = [json.loads(x) for x in (tmp_path / "out/KXDOGED/ledger.jsonl").read_text().splitlines()]
    assert [(x["event"], x["strikes"]) for x in lines] == [("KXDOGED-26OCT0108", 2)]


def test_no_recent_hour_is_no_ladder_and_no_error() -> None:
    windows = pd.DataFrame({"close_time": pd.to_datetime([], utc=True)})
    with ThreadPoolExecutor(1) as pool:
        found = near_ladder.by_event(None, "KXBTCD", windows, pool)
    assert found.empty
    hours = pd.Series(pd.to_datetime(["2026-03-01T12:00Z"]))
    assert not hours.isin(found["close_time"]).any()


def test_an_event_fetched_by_name_does_not_end_the_walk(tmp_path: Path) -> None:
    def event(i: int) -> dict:
        close = (pd.Timestamp("2026-10-01T00:00Z") + pd.Timedelta(hours=i)).isoformat()
        name = f"KXBTCD-{i:04d}"
        return {"event_ticker": name, "strike_date": close, "markets": [
            {"ticker": f"{name}-T1", "event_ticker": name, "status": "finalized", "strike_type": "greater", "floor_strike": 1, "close_time": close, "open_time": close, "expiration_value": "1"}]}

    count = [4]

    def get(path: str, params: dict, **_: object) -> dict:
        top = int(params.get("cursor") or count[0])
        return {"events": [event(i) for i in range(top - 1, max(top - 2, 0) - 1, -1)], "cursor": str(top - 2) if top > 2 else ""}

    def run() -> int:
        until = int(pd.Timestamp("2026-10-01T00:00Z").timestamp()) + count[0] * 3600
        return len(kalshi_hourly.fetch_live_ladders(argparse.Namespace(get=get), "KXBTCD", tmp_path, 0, until, 2, 1))

    assert run() == 4
    row = kalshi_hourly.market_row(event(8)["markets"][0], "KXBTCD")
    kalshi_hourly.write_parquet(kalshi_hourly.markets_frame([row]), tmp_path / "ladders_KXBTCD/listed_1.parquet")
    count[0] = 12
    assert run() == 12


def test_a_market_list_from_before_the_day_ended_is_not_used(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    start, end = kalshi_trades.day_bounds(dt.date(2026, 10, 1))
    now, listed = [end.timestamp() - 1800], []
    monkeypatch.setattr(kalshi_trades.time, "time", lambda: now[0])
    monkeypatch.setattr(kalshi_trades, "list_markets", lambda *_: listed.append(now[0]) or [])
    for minutes in (0, 60, 90):
        now[0] = end.timestamp() + 60 * (minutes - 30)
        kalshi_trades.load_or_list_markets(None, tmp_path, "S", start, end, None, 90)
    assert [(x - end.timestamp()) / 60 for x in listed] == [-30, 30]


@pytest.mark.parametrize("ending", ["", "_dollars"])
def test_candles_of_both_tiers_have_quotes(ending: str) -> None:
    quote = {f"{k}{ending}": "0.4100" for k in ("open", "low", "high", "close")}
    client = argparse.Namespace(get_json=lambda *_: {"candlesticks": [{"end_period_ts": 60, "yes_bid": quote, "yes_ask": quote}]})
    old = dt.datetime(2026, 1, 1, tzinfo=dt.timezone.utc)
    cutoffs = kalshi_trades.Cutoffs(old, old + dt.timedelta(days=9))
    assert (kalshi_trades.fetch_candles(client, "S", "T", old, old, cutoffs) == 0.41).all(axis=None)


def bitstamp(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, *args: str) -> pd.DataFrame:
    monkeypatch.setattr(sys, "argv", ["spot.py", "--out-dir", str(tmp_path), *args])
    monkeypatch.setattr(spot.time, "sleep", lambda _: None)
    spot.main()
    return pd.read_parquet(tmp_path / "bitstamp_btcusd_1m.parquet")


def test_an_earlier_end_keeps_the_stored_minutes(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    ts = pd.date_range("2026-10-01", periods=3000, freq="min", tz="UTC").astype("datetime64[ns, UTC]")
    pd.DataFrame({"ts": ts, **dict.fromkeys(spot.COLUMNS, 1.0)}).to_parquet(tmp_path / "bitstamp_btcusd_1m.parquet")
    assert len(bitstamp(monkeypatch, tmp_path, "--end", "2026-10-02")) == 3000


def test_a_cut_connection_to_bitstamp_is_tried_again_and_the_end_holds(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    failures = [httpx.ReadTimeout("slow"), httpx.ConnectError("cut")]

    def answer(request: httpx.Request) -> httpx.Response:
        if failures:
            raise failures.pop()
        start = int(request.url.params["start"])
        return httpx.Response(200, json={"data": {"ohlc": [{"timestamp": str(start + 60 * i), **dict.fromkeys(spot.COLUMNS, "1")} for i in range(1000)]}})

    real = httpx.Client
    monkeypatch.setattr(spot.httpx, "Client", lambda **_: real(transport=httpx.MockTransport(answer)))
    assert len(bitstamp(monkeypatch, tmp_path, "--start", "2026-10-01", "--end", "2026-10-02")) == 1440


def test_the_index_is_not_asked_for_before_its_first_month_again(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    asked: list[str] = []

    def month(_api: object, _pool: object, _coin: str, start: pd.Timestamp, end: pd.Timestamp) -> tuple[pd.DataFrame, dict]:
        asked.append(f"{start:%Y-%m}")
        rows = 100 if start >= pd.Timestamp("2026-08-01T00Z") else 0
        return pd.DataFrame(), {"month": f"{start:%Y-%m}", "to": end.isoformat(), "rows": rows, "missing": 100 - rows}

    monkeypatch.setattr(official_index, "month", month)
    monkeypatch.setattr(official_index, "Kalshi", lambda **_: argparse.Namespace(told=lambda: ""))
    monkeypatch.setattr(sys, "argv", ["x", "--coins", "FOO", "--from", "2026-01", "--to", "2026-09", "--out-dir", str(tmp_path)])
    for _ in range(2):
        official_index.main()
    assert asked == ["2026-09", "2026-08", "2026-07"]


def test_a_rewards_tape_has_every_page_and_a_killed_write_leaves_no_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    spec = importlib.util.spec_from_file_location("fetch_rewards", Path(__file__).parent / "rewards.py")  # the study has a rewards.py too
    rewards = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(rewards)
    monkeypatch.setattr(rewards, "OUT", tmp_path)
    trade = {"created_time": "2026-10-01T00:00:00Z", "yes_price_dollars": "0.5", "count_fp": "1", "taker_side": "yes"}
    monkeypatch.setattr(rewards, "get", lambda *_, cursor="0", **__: {"trades": [trade] * 2, "cursor": {"0": "1", "1": "2"}.get(cursor, "")})
    s = pd.DataFrame({"ticker": ["A", "B"], "start": pd.Timestamp("2026-10-01T00Z"), "end": pd.Timestamp("2026-10-01T05Z")})
    rewards.tape("sample", s)
    assert pd.read_parquet(tmp_path / "sample-tape.parquet")["ticker"].value_counts().to_dict() == {"A": 6, "B": 6}

    def killed(_: pd.DataFrame, path: Path, **__: object) -> None:
        Path(path).write_bytes(b"half")
        raise KeyboardInterrupt

    monkeypatch.setattr(rewards, "candles", lambda *_: pd.DataFrame({"a": [1]}))
    monkeypatch.setattr(pd.DataFrame, "to_parquet", killed)
    with pytest.raises(KeyboardInterrupt):
        rewards.quotes("sample", s, 1)
    assert not list((tmp_path / "sample-minutes").glob("*.parquet"))


def test_a_sealed_day_is_not_fetched(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    fetched: list[tuple[str, str]] = []
    monkeypatch.setattr(kalshi_trades, "get_cutoffs", lambda _: argparse.Namespace(trades_created=dt.datetime.min, market_settled=dt.datetime.min))
    monkeypatch.setattr(kalshi_trades, "load_or_list_markets", lambda *_: [])
    monkeypatch.setattr(kalshi_trades, "fetch_day", lambda _c, _o, series, day, *_: fetched.append((series, str(day))))
    monkeypatch.setattr(kalshi_trades.signal, "signal", lambda *_: None)
    argv = ["fetch", "--series", "KXBTC15M", "KXETH15M", "--start", "2026-12-05", "--end", "2026-12-06", "--out", str(tmp_path)]
    assert kalshi_trades.main(argv) == 0
    assert fetched == [("KXBTC15M", "2026-12-05"), ("KXETH15M", "2026-12-06"), ("KXETH15M", "2026-12-05")]


def test_a_sealed_day_on_disk_is_not_read(tmp_path: Path) -> None:
    (tmp_path / "KXBTC15M").mkdir()
    for day in ("2026-12-05", "2026-12-06"):
        pd.DataFrame({"day": [day]}).to_parquet(tmp_path / "KXBTC15M" / f"{day}.parquet")
    assert list(kalshi_trades.load_days(tmp_path, "KXBTC15M")["day"]) == ["2026-12-05"]


def test_a_sealed_window_gets_no_tape(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    closes = pd.to_datetime(["2026-12-06T00:00Z", "2026-12-06T00:15Z"])
    pd.DataFrame({"ticker": ["OPEN", "SEALED"], "close_time": closes, "volume": 1.0}).to_parquet(tmp_path / "KXBTC15M_markets.parquet")
    asked: list[str] = []
    api = argparse.Namespace(get=lambda _: {"trades_created_ts": "2026-11-01T00:00:00Z"}, told=lambda: "")
    monkeypatch.setattr(window_tapes, "Kalshi", lambda **_: api)
    monkeypatch.setattr(window_tapes, "tape", lambda _a, market, _c: asked.append(market.ticker) or [])
    monkeypatch.setattr(sys, "argv", ["window_tapes.py", "--series", "KXBTC15M", "--share", "1", "--lists", str(tmp_path), "--out-dir", str(tmp_path / "out")])
    (tmp_path / "out" / "KXBTC15M").mkdir(parents=True)
    window_tapes.main()
    assert asked == ["OPEN"]


@pytest.mark.parametrize(("series", "first"), [("KXBTC5M", "2026-12-28"), ("KXBTC", "2026-12-17")])
def test_a_series_on_a_held_back_index_is_held_back_too(series: str, first: str) -> None:
    assert not kalshi_trades.is_open(series, dt.date.fromisoformat(first))


def test_the_trade_sample_draws_no_sealed_window() -> None:
    closes = pd.to_datetime(["2026-12-06T00:00Z", "2026-12-06T00:15Z"])
    markets = pd.DataFrame({"ticker": ["OPEN", "SEALED"], "close_time": closes, "result": "yes", "volume": 1.0})
    assert list(trade_sample.draw_order(markets)["ticker"]) == ["OPEN"]


class TradeList(coinbase.Coinbase):
    """Coinbase with 40,000 trades, one every half second, and a stop of an hour after the 20,000th."""

    start = pd.Timestamp("2026-11-01T00:00:00Z")

    def __init__(self) -> None:
        super().__init__(1e9)
        self.ids = np.arange(5_000_000, 5_040_000)
        self.times = self.start + pd.to_timedelta(np.arange(40_000) * 0.5 + np.where(np.arange(40_000) >= 20_000, 3600, 0), unit="s")

    def get(self, path: str, params: dict) -> list:
        end = min(max(params.get("after", 5_040_000) - 5_000_000, 0), 40_000)
        rows = range(end - 1, max(end - params["limit"], 0) - 1, -1)
        side = lambda i: "sell" if i % 4 == 0 else "buy"  # noqa: E731
        return [{"trade_id": int(self.ids[i]), "time": self.times[i].isoformat(), "price": str(100 + i), "size": "2", "side": side(i)} for i in rows]


def test_coinbase_gives_every_trade_of_a_time_and_the_price_before_it() -> None:
    cb = TradeList()
    start, end = TradeList.start + pd.Timedelta(seconds=3000), TradeList.start + pd.Timedelta(seconds=14_000)
    got, before = cb.trades(start, end)  # reaches over the hour without a trade
    assert got["id"].tolist() == list(range(5_006_000, 5_020_801))
    assert before == 100 + 5999


def test_coinbase_gives_nothing_for_a_time_without_a_trade() -> None:
    stop = TradeList.start + pd.Timedelta(seconds=10_000)
    got, before = TradeList().trades(stop + pd.Timedelta(minutes=10), stop + pd.Timedelta(minutes=27))
    assert got.empty
    assert before == 100 + 19_999


def test_coinbase_names_the_maker_so_its_sell_is_a_takers_buy() -> None:
    got, _ = TradeList().trades(TradeList.start + pd.Timedelta(seconds=2), TradeList.start + pd.Timedelta(seconds=3.5))
    assert got["taker_buy"].tolist() == [True, False, False, False]


def test_coinbase_seconds_cover_the_day_and_start_with_the_price_before_it() -> None:
    day = pd.Timestamp("2026-11-02T00:00:00Z")
    f = pd.DataFrame({"id": [1, 2], "time": [day + pd.Timedelta(seconds=5.1), day + pd.Timedelta(seconds=5.9)], "price": [10.0, 20.0], "size": [1.0, 3.0], "taker_buy": [True, False]})
    bars = coinbase.seconds(day, f, 9.0)
    assert len(bars) == 86_400
    assert bars["price_ffill"].iloc[[0, 4, 5, 86_399]].tolist() == [9.0, 9.0, 20.0, 20.0]
    assert bars.loc[5, ["price_last", "vwap", "volume", "buy_volume", "sell_volume", "trade_count"]].tolist() == [20.0, 17.5, 4.0, 1.0, 3.0, 2]
    assert bars["price_last"].isna().sum() == 86_399
