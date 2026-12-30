"""Checks of the fetch programs, without the network.

Run: uv run --with httpx --with pandas --with pyarrow --with scipy --with pytest pytest research/fetch/test_fetch.py
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).parent))
import httpx  # noqa: E402
import kalshi_api  # noqa: E402
import ladders  # noqa: E402
import near_ladder  # noqa: E402
import official_index  # noqa: E402
import window_quotes  # noqa: E402
from kalshi_api import Budget, Kalshi, Refused  # noqa: E402


def client(tmp_path: Path, answers: list[httpx.Response]) -> Kalshi:
    api = Kalshi(Budget(tmp_path / "budget", tokens=1e9))
    api.http = httpx.Client(transport=httpx.MockTransport(lambda _: answers.pop(0)))
    return api


def test_a_refused_call_waits_for_the_tokens_it_needs(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    slept: list[float] = []
    monkeypatch.setattr(kalshi_api.time, "sleep", slept.append)
    monkeypatch.setattr(kalshi_api.random, "uniform", lambda a, b: a)
    full = httpx.Response(429, headers={"x-ratelimit-cost": "50", "x-ratelimit-remaining": "10"})
    api = client(tmp_path, [full, httpx.Response(200, json={"a": 1})])
    assert api.get("/x") == {"a": 1}
    assert max(slept) >= 40 / 200
    assert (api.answered, api.refused) == (1, 1)


def test_an_unknown_thing_is_none_and_a_closed_door_stops(tmp_path: Path) -> None:
    api = client(tmp_path, [httpx.Response(404), httpx.Response(403, text="no")])
    assert api.get("/x") is None
    with pytest.raises(Refused, match="403"):
        api.get("/x")


def test_programs_share_one_pace(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    slept: list[float] = []
    monkeypatch.setattr(kalshi_api.time, "sleep", slept.append)
    monkeypatch.setattr(kalshi_api.time, "monotonic", lambda: 1000.0)
    first, second = Budget(tmp_path / "b", tokens=100), Budget(tmp_path / "b", tokens=100)
    for budget in (first, second, first):
        budget.take(100)
    assert slept == pytest.approx([1.0, 2.0])


def test_the_budget_never_passes_the_documented_limit() -> None:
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
