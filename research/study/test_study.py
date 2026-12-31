"""Checks of single rules of the studies, on made-up data.

Run: uv run --with httpx --with pandas --with pyarrow --with scipy --with pytest pytest research/study/test_study.py
"""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).parent))
import hourly  # noqa: E402
import markets  # noqa: E402
import opportunity  # noqa: E402
import parlays  # noqa: E402
import swing  # noqa: E402

_spec = importlib.util.spec_from_file_location("study_rewards", Path(__file__).parent / "rewards.py")  # fetch/ has a rewards.py too
rewards = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(rewards)


def test_a_series_that_was_never_looked_up_is_in_the_rest() -> None:
    assert rewards.kind_of("", "") == "science, companies, rest"
    assert rewards.kind_of("KXBTC", "Crypto") == "crypto"


def test_both_sides_of_a_cheap_price_share_a_group() -> None:
    p = pd.Series([0.01, 0.99, 0.02, 0.98, 0.05, 0.95, 0.35, 0.65, 0.5])
    assert list(opportunity.price_group(p)) == ["<2c", "<2c", "2-5c", "2-5c", "5-10c", "5-10c", "35-50c", "35-50c", "35-50c"]


def slices() -> pd.DataFrame:
    """Four parlay prints before and after the fee came, one of them of the series without a fee, and 9 contracts at 90c."""
    before, after = pd.Timestamp("2026-08-20T09:00:30Z"), pd.Timestamp("2026-08-21T00:00Z")
    names = ["KXMVESPORTS-A-1", "KXMVESPORTS-A-1", "KXMVECROSSCATEGORY0-B-1", "KXBTC15M-C-1"]
    return pd.DataFrame({"ticker": names, "series": ["KXMVE (parlays)"] * 3 + ["KXBTC15M"], "at": 1_787_270_400, "time": [before, after, after, after],
                         "taker_yes": True, "yes_mills": [500, 500, 500, 900], "count": [1.0, 1.0, 1.0, 9.0]})


def test_a_parlay_maker_pays_from_the_first_minute_on_but_not_in_the_football_series(monkeypatch: pytest.MonkeyPatch) -> None:
    meta = pd.DataFrame({"ticker": ["KXBTC15M"], "fee_type": ["quadratic"], "fee_multiplier": [1.0], "category": ["Crypto"]})
    monkeypatch.setattr(markets.ex, "load_slices", slices)
    monkeypatch.setattr(markets, "read", lambda path: meta if path.name == "main.jsonl" else pd.DataFrame({"a": [1]}))
    f = markets.load_prints()
    assert list((f["maker_fee"] / f["fee"]).round(6)) == [0, 0.5, 0, 0]
    assert list(markets.load_orders(f).query("n == 9")["price"]) == [0.9]


def test_the_price_of_a_parlay_order_is_the_price_it_paid(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(parlays.ex, "load_slices", lambda: slices()[:1].assign(yes_mills=50, count=3.0))
    monkeypatch.setattr(parlays, "lines", lambda path: [{"at": 1_787_270_400, "seconds": 1}])
    assert list(parlays.load_orders()[0]["price"]) == [0.05]


def test_the_print_tables_are_built_again_when_the_15_minute_markets_change() -> None:
    assert hourly.KALSHI / "kxbtc15m_markets.parquet" in hourly.slice_sources()


@pytest.mark.parametrize(("g", "path"), [(1, (50, 60, 65)), (-1, (50, 40, 35))])
def test_the_price_after_a_jump_is_the_price_at_the_jump(monkeypatch: pytest.MonkeyPatch, g: int, path: tuple[int, int, int]) -> None:
    three_before, one_before, now = path
    seen: list[float] = []
    monkeypatch.setattr(swing.c, "taker_fee", lambda p: seen.extend(np.round(np.asarray(p) * 100, 6)) or np.zeros(len(p)))
    monkeypatch.setattr(swing, "show", lambda *_: None)
    monkeypatch.setattr(swing, "average", lambda *_: "")
    j = pd.DataFrame({"source": "kalshi", "size": 4, "span": 1, "start": float(one_before), "g": g, "k_run": g * (now - three_before), "k-1": g * (one_before - now),
                      "k10": 0.0, "k60": 0.0, "k0.25": 0.0, "t": 60.0, "window": [0], "day": 0})
    swing.better_moment(type("D", (), {"jumps": j, "info": {"hour_ny": {0: 1}}}))
    assert seen == [now]
