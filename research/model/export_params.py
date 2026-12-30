"""Fit the volatility model and write it out for the app.

The forecast is the study's (``common.py``): a table of how lively each hour and minute usually is, times a
regression on recent moves.  It is fitted on the squared 15-second moves of the official index over the weeks
before the study's holdout, and written to

  packages/core/src/pricing/volatility-params.json   the fitted numbers the app uses
  packages/core/src/pricing/volatility-golden.json   made-up prices and what the study's formulas answer for
                                                     them, so that a test can hold the app to it

A fit stays good for months: one made in August forecast as well in November as one made every week.

Usage: uv run --with httpx --with pandas --with pyarrow --with scipy python research/model/export_params.py
Then:  pnpm exec prettier --write packages/core/src/pricing/volatility-*.json
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "research/study"))
import common as c  # noqa: E402
import official  # noqa: E402

OUT = ROOT / "packages/core/src/pricing"
QUIET_FLOOR = 0.01  # a recent average counts as at least this share of the 24-hour average, and so does a label
LEVEL_FLOOR = 0.05  # and so does the forecast
MAX_BYTES = 250_000
STEPS = 60 // official.STEP  # moves added up per minute
LEFT = (1, 2, 5, 10, 11, 15, 22, 23, 45, 46, 60, 90)  # minutes to the close that the app is asked about


class Clock:
    """Boundary 0 is midnight UTC of ``start``, and boundary i ends the minute that began at i - 1."""

    def __init__(self, start: pd.Timestamp, boundary: np.ndarray) -> None:
        began = boundary + start.hour * 60 + start.minute - 1
        weekend = (began // c.DAY + start.dayofweek) % 7 >= 5
        self.hour, self.minute = (began % c.DAY) // 60 + 24 * weekend, began % 60


def season(tables: tuple[np.ndarray, np.ndarray], clock: Clock) -> np.ndarray:
    return (tables[0][clock.hour] * tables[1][clock.minute]) ** 2


def fit_season(variance: np.ndarray, clock: Clock) -> tuple[np.ndarray, np.ndarray]:
    """Usual size of a one-minute move by hour (24-47 at weekends) and by minute of the hour, scaled so
    that the average squared multiplier is one."""
    size = np.sqrt(variance)
    hours, minutes = (np.bincount(part, size) / np.bincount(part) / size.mean() for part in (clock.hour, clock.minute))
    return hours / np.sqrt(((hours[clock.hour] * minutes[clock.minute]) ** 2).mean()), minutes


def features(q: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """The regression inputs and the 24-hour average of squared moves without the time-of-day pattern."""
    day = c._rolling_mean(q, c.DAY)
    logs = [np.log(np.maximum(c._rolling_mean(q, lag), QUIET_FLOOR * day)) for lag in c.LAGS]
    return np.column_stack([np.ones(len(q)), *logs]), day


def fit_weights(q: np.ndarray, x: np.ndarray, day: np.ndarray, horizon: int) -> np.ndarray:
    """A regression of the log of the coming average on ``x``.  The first weight also carries what turns a
    forecast of the log into one of the average."""
    y = np.log(np.maximum(c._forward_mean(q, horizon), QUIET_FLOOR * day))
    rows = np.arange(len(q) - 1 - c.FIT_DAYS * c.DAY, len(q) - 1 - horizon, 5)
    rows = rows[np.isfinite(x[rows]).all(axis=1) & np.isfinite(y[rows])]
    assert len(rows) > 0.9 * c.FIT_DAYS * c.DAY / 5, f"only {len(rows)} rows are fit to use"
    beta, *_ = np.linalg.lstsq(x[rows], y[rows], rcond=None)
    beta[0] += np.log(np.exp(y[rows] - x[rows] @ beta).mean())
    return beta


def fit(until: pd.Timestamp) -> tuple[tuple[np.ndarray, np.ndarray], dict[int, np.ndarray]]:
    start = until - pd.Timedelta(days=official.LEARN_DAYS)
    return fit_on(official.Official(str(start.date()), until)._minute_variance(), start)


def fit_on(variance: np.ndarray, start: pd.Timestamp) -> tuple[tuple[np.ndarray, np.ndarray], dict[int, np.ndarray]]:
    """The tables and weights of any index.  ``variance`` is its squared moves by minute, ``official.LEARN_DAYS``
    days of them from midnight UTC of ``start``.  ``export_coins.py`` fits every other coin with it."""
    clock = Clock(start, np.arange(len(variance)))
    # Every day is measured against the four weeks before it, as a forecast would be.
    pattern = np.ones(len(variance))
    for day in range(c.SEASON_DAYS, official.LEARN_DAYS + 1):
        past, today = (np.arange(a * c.DAY + 1, min(b * c.DAY + 1, len(variance))) for a, b in ((day - c.SEASON_DAYS, day), (day, day + 1)))
        tables = fit_season(variance[past], Clock(start, past))
        pattern[today] = season(tables, clock)[today]
    q = variance / pattern
    x, average = features(q)
    return tables, {h: fit_weights(q, x, average, h) for h in c.HORIZONS}


def made_up(rng: np.random.Generator, sizes: np.ndarray, repeat: float, price: float = 50_000, digits: int = 2) -> tuple[np.ndarray, np.ndarray]:
    """The last price and the squared moves of each minute of a random walk with fat tails that starts at ``price``
    and is rounded to ``digits`` decimals: for Bitcoin a walk in cents.  ``repeat`` of its 15-second steps keep the
    last price."""
    steps = rng.standard_t(4, (len(sizes), STEPS)) * sizes[:, None] / np.sqrt(STEPS)
    steps[rng.random(steps.shape) < repeat] = 0.0
    prices = np.round(price * np.exp(np.cumsum(steps)), digits)
    moved = np.r_[0.0, (np.diff(np.log(prices)) ** 2)].reshape(-1, STEPS).sum(axis=1)
    return prices[STEPS - 1 :: STEPS], np.array([float(f"{m:.6g}") for m in moved])


def golden(name: str, start: str, minutes: tuple[np.ndarray, np.ndarray], asked: tuple[int, ...], tables, weights, digits: int = 2) -> dict:
    """What the study's formulas answer after each number of minutes in ``asked``.  Strikes have ``digits`` decimals."""
    closes, moved = minutes
    pattern = season(tables, Clock(pd.Timestamp(start), np.arange(len(closes) + max(LEFT))))
    x, day = features(np.r_[0.0, moved[1:]] / pattern[: len(closes)])  # nobody saw where the first minute began
    level = {h: np.maximum(np.exp(x @ weights[h]), LEVEL_FLOOR * day) for h in c.HORIZONS}
    volatility = c.Volatility(pattern, level, np.cumsum(np.insert(pattern, 0, 0.0)), first=c.DAY)
    cases = []
    for at in asked:
        for left in LEFT:
            variance = float(volatility.settlement_variance(np.array([at]), np.array([at + left]))[0])
            strike = round(closes[at] * np.exp((left % 5 - 2) * 0.6 * np.sqrt(variance)), digits)
            z = np.log(closes[at] / strike) / np.sqrt(variance)
            odds = {str(nu): float(c.student_cdf(z, nu)) for nu in (5, 8)}
            cases.append({"minute": at, "minutesLeft": left, "variance": variance, "strike": strike, "odds": odds})
    return {"name": name, "start": pd.Timestamp(start).isoformat(), "closes": closes.tolist(), "moved": moved.tolist(), "cases": cases}


def main() -> None:
    tables, weights = fit(c.HOLDOUT_15M)
    params = {
        "fittedFrom": str((c.HOLDOUT_15M - pd.Timedelta(days=c.FIT_DAYS)).date()),
        "fittedTo": str(c.HOLDOUT_15M.date()),
        "prices": "Official Bitcoin index, squared moves over 15 seconds",
        "hours": tables[0].tolist(),
        "minutes": tables[1].tolist(),
        "lags": list(c.LAGS),
        "quietFloor": QUIET_FLOOR,
        "levelFloor": LEVEL_FLOOR,
        "horizons": [{"minutes": h, "weights": weights[h].tolist()} for h in c.HORIZONS],
    }

    # A Friday night running into Saturday, a crash followed by a market that barely moves, where the
    # floor under the forecast holds, and a price that stands still for eight minutes, where only the
    # floor under the recent averages does.
    rng = np.random.default_rng(20261228)
    minute = np.arange(c.DAY + 11)
    busy = made_up(rng, np.full(c.DAY + 121, 4e-4), repeat=0.02)
    calm = made_up(rng, np.where(minute < 300, 4e-3, 6e-7), repeat=0.3)
    still = made_up(rng, np.where(minute <= c.DAY + 2, 4e-4, 0.0), repeat=0.02)
    vectors = [
        golden("busy", "2026-12-03T23:30:00Z", busy, (c.DAY, c.DAY + 1, c.DAY + 31, c.DAY + 120), tables, weights),
        golden("calm", "2026-11-17T09:00:00Z", calm, (c.DAY, c.DAY + 10), tables, weights),
        golden("still", "2026-11-30T15:00:00Z", still, (c.DAY + 4, c.DAY + 10), tables, weights),
    ]

    written = {"volatility-params.json": params, "volatility-golden.json": vectors}
    for name, content in written.items():
        (OUT / name).write_text(json.dumps(content) + "\n")
        print(f"{name}: {(OUT / name).stat().st_size:,} bytes")
    assert sum((OUT / name).stat().st_size for name in written) < MAX_BYTES

    print(f"fitted on {params['fittedFrom']} to {params['fittedTo']}")
    for h in c.HORIZONS:
        print(f"{h:>3} min: " + " ".join(f"{w:+.3f}" for w in weights[h]))


if __name__ == "__main__":
    main()
