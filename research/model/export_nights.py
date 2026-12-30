"""Made-up minutes and what the reference fit answers for them, so that a test can hold the app's nightly fit to it.

The app can learn its price model's numbers again every night (``packages/core/src/pricing/nightly.ts``): the rhythm of
the day from the 28 days before, and the regression's weights every Friday from the 42 days before.  This program fits
the same numbers with the code that made the fixed ones (``export_params.py``) and writes

  packages/core/src/pricing/nightly-golden.json

The regression of logs finds its way back to sizes in one of two ways, and the file has both:

  average        the log of the average of what the fit leaves over; a label is at least 1% of the day's average.
                 This is ``export_params.fit_weights``, the way of the fixed numbers.
  halfVariance   half the variance of what the fit leaves over; a label has almost no floor.
                 This is the way of the weekly refit in ``research/study/official.py``.

The minutes are made up by a small generator that the test repeats, so the file holds only the answers.

Usage: uv run --with httpx --with pandas --with pyarrow --with scipy python research/model/export_nights.py
Then:  pnpm exec prettier --write packages/core/src/pricing/nightly-golden.json
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "research/study"))
sys.path.insert(0, str(ROOT / "research/model"))
import common as c  # noqa: E402
import export_params as ep  # noqa: E402
import official  # noqa: E402

OUT = ROOT / "packages/core/src/pricing/nightly-golden.json"
START = pd.Timestamp("2026-01-01T00:00:00Z")  # a Thursday, so that its 71st day is a Friday
SEED = 20261230
DAYS = official.LEARN_DAYS + c.REFIT_DAYS  # enough for two Fridays in a row
TINY = 1e-13  # the floor of a label in the weekly refit


def made_up(seed: int, minutes: int) -> np.ndarray:
    """Squared moves by the boundary the minute ends at; boundary 0 is ``START`` and holds nothing.

    Only whole numbers, sums and products, so that the test's copy in TypeScript gives the same digits.  The moves come
    in regimes that last some hours: lively, very quiet, or standing still.  Afternoons are busier and weekends calmer.
    """
    state, level, out = seed, 1.0, np.zeros(minutes + 1)

    def draw() -> float:
        nonlocal state
        state = (1664525 * state + 1013904223) & 0xFFFFFFFF
        return state / 4294967296

    for i in range(1, minutes + 1):
        change, kind, shock, still = draw(), draw(), draw(), draw()
        if change < 0.002:
            level = 0.0 if kind < 0.05 else 0.0005 if kind < 0.15 else 0.25 + 3 * kind
        began = i - 1
        hour = began // 60 % 24
        weekend = (began // c.DAY + START.dayofweek) % 7 >= 5
        busy = 1.0 + (0.5 if 13 <= hour < 21 else 0.0) - (0.3 if weekend else 0.0)
        size = (0.1 + shock) * (0.1 + shock) * 4
        out[i] = 0.0 if still < 0.03 else 1e-8 * level * busy * size
    return out


def rhythm(variance: np.ndarray, day: int) -> tuple[np.ndarray, np.ndarray]:
    """The two tables for ``day`` from the 28 days before it."""
    past = np.arange((day - c.SEASON_DAYS) * c.DAY + 1, day * c.DAY + 1)
    return ep.fit_season(variance[past], ep.Clock(START, past))


def before(variance: np.ndarray, day: int) -> tuple[np.ndarray, pd.Timestamp]:
    """What a fit at 00:00 of ``day`` looks back on, and where that begins."""
    first = day - official.LEARN_DAYS
    return variance[first * c.DAY : day * c.DAY + 1], START + pd.Timedelta(days=first)


def half_variance(variance: np.ndarray, start: pd.Timestamp) -> dict[int, np.ndarray]:
    """The weights as the weekly refit of ``official.py`` makes them, on ``official.LEARN_DAYS`` days from ``start``."""
    clock = ep.Clock(start, np.arange(len(variance)))
    pattern = np.ones(len(variance))
    for day in range(c.SEASON_DAYS, official.LEARN_DAYS + 1):
        past, today = (np.arange(a * c.DAY + 1, min(b * c.DAY + 1, len(variance))) for a, b in ((day - c.SEASON_DAYS, day), (day, day + 1)))
        pattern[today] = ep.season(ep.fit_season(variance[past], ep.Clock(start, past)), clock)[today]
    q = variance / pattern
    x, _ = ep.features(q)
    weights = {}
    for h in c.HORIZONS:
        y = np.log(np.maximum(c._forward_mean(q, h), TINY))
        rows = np.arange(len(q) - 1 - c.FIT_DAYS * c.DAY, len(q) - 1 - h, 5)
        rows = rows[np.isfinite(x[rows]).all(axis=1) & np.isfinite(y[rows])]
        beta, *_ = np.linalg.lstsq(x[rows], y[rows], rcond=None)
        beta[0] += 0.5 * (y[rows] - x[rows] @ beta).var()
        weights[h] = beta
    return weights


def main() -> None:
    variance = made_up(SEED, DAYS * c.DAY)
    fridays = [official.LEARN_DAYS, official.LEARN_DAYS + c.REFIT_DAYS]
    assert all((START + pd.Timedelta(days=day)).dayofweek == 4 for day in fridays)
    nights = []
    for day in (fridays[0], fridays[0] + 5, fridays[1]):
        hours, minutes = rhythm(variance, day)
        night = {"day": (START + pd.Timedelta(days=day)).isoformat(), "hours": hours.tolist(), "minutes": minutes.tolist()}
        if day in fridays:
            window, start = before(variance, day)
            _, average = ep.fit_on(window, start)
            study = half_variance(window, start)
            night["average"] = [{"minutes": h, "weights": average[h].tolist()} for h in c.HORIZONS]
            night["halfVariance"] = [{"minutes": h, "weights": study[h].tolist()} for h in c.HORIZONS]
        nights.append(night)
    still = float((variance[1:] == 0).mean())
    content = {"start": START.isoformat(), "seed": SEED, "days": DAYS, "nights": nights}
    OUT.write_text(json.dumps(content) + "\n")
    print(f"{OUT.name}: {OUT.stat().st_size:,} bytes, {len(nights)} nights, {still:.1%} of the made-up minutes stand still")
    for night in nights:
        if "average" in night:
            apart = max(abs(a - b) for one, other in zip(night["average"], night["halfVariance"]) for a, b in zip(one["weights"], other["weights"]))
            print(f"{night['day'][:10]}: the two ways differ by up to {apart:.3f} in a weight")


if __name__ == "__main__":
    with np.errstate(divide="ignore"):
        main()
