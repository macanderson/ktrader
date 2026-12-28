"""Our odds from the official index alone: where it stands, and how far it is likely to move.

``fetch/average.py`` recovers the index second by second.  The volatility forecast is the one of
``common.fit_volatility`` (a daily rhythm times a regression on recent moves, refitted every week on
the past), fed with the 15-second moves of the official index.  Bitstamp's minute closes jump between
bid and ask, which makes a calm market look livelier than it is.
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd

import common as c

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "fetch"))
import average  # noqa: E402

STEP = 15  # seconds between the prices whose squared moves are added up
NU = 8.0  # degrees of freedom of the Student t
LEARN_DAYS = c.SEASON_DAYS + c.FIT_DAYS + 1  # history needed before the first forecast


class Official:
    """The index and its forecast from ``history`` up to ``until``.  Time is a boundary index, as in ``common``."""

    def __init__(self, history: str, until: pd.Timestamp) -> None:
        first, now, _ = average.load(until)
        origin = pd.Timestamp(history, tz="UTC")
        self.start = (origin - c.GRID_START).days * c.DAY
        self.index = now[int(origin.timestamp()) - first :]  # the reading known at each second since ``history``
        self.days = (len(self.index) - 1) // 60 // c.DAY
        self.volatility = self._fit(origin.dayofweek)

    @property
    def first(self) -> int:
        """First boundary with a genuine forecast."""
        return self.start + LEARN_DAYS * c.DAY

    def price(self, t: np.ndarray, age: int = 0) -> np.ndarray:
        """The index as known ``age`` seconds before boundary ``t``."""
        return self.index[(np.asarray(t) - self.start) * 60 - age]

    def variance(self, t: np.ndarray, close: np.ndarray) -> np.ndarray:
        """Forecast variance of ln(official result / index now), before ``learned_scale``."""
        return self.volatility.settlement_variance(np.asarray(t) - self.start, np.asarray(close) - self.start)

    def _minute_variance(self) -> np.ndarray:
        """Squared 15-second moves added up, by the boundary the minute ends at.  Bitstamp fills the holes."""
        n = (len(self.index) - 1) // 60 + 1
        moves = np.diff(np.log(self.index[: (n - 1) * 60 + 1 : STEP])) ** 2
        out = np.r_[0.0, moves.reshape(n - 1, 60 // STEP).sum(axis=1)]
        bitstamp = np.log(c.load_spot().close[self.start : self.start + n])
        return np.where(np.isfinite(out), out, np.r_[0.0, np.diff(bitstamp) ** 2])

    def _fit(self, start_dow: int) -> c.Volatility:
        variance = self._minute_variance()
        n = len(variance)
        size = np.sqrt(variance)
        minute = np.arange(n)
        end_of = minute - 1  # the minute *ending* at boundary i started at i - 1
        weekend = (((end_of // c.DAY) + start_dow) % 7 >= 5).astype(int)
        bucket = (end_of % c.DAY) // 60 + 24 * weekend
        moh = end_of % 60
        season = np.ones(n)
        for d in range(c.SEASON_DAYS, n // c.DAY + 1):
            past = slice((d - c.SEASON_DAYS) * c.DAY + 1, d * c.DAY + 1)
            a, b, m = size[past], bucket[past], moh[past]
            by_bucket = np.bincount(b, a, 48) / np.maximum(np.bincount(b, minlength=48), 1) / a.mean()
            by_minute = np.bincount(m, a, 60) / np.maximum(np.bincount(m, minlength=60), 1) / a.mean()
            norm = ((by_bucket[b] * by_minute[m]) ** 2).mean()
            today = slice(d * c.DAY + 1, min((d + 1) * c.DAY + 1, n))
            season[today] = (by_bucket[bucket[today]] * by_minute[moh[today]]) ** 2 / norm

        q = variance / season
        rv = {lag: c._rolling_mean(q, lag) for lag in c.LAGS}
        x = np.column_stack([np.ones(n)] + [np.log(np.maximum(rv[lag], 0.01 * rv[1440])) for lag in c.LAGS])
        first = LEARN_DAYS * c.DAY
        level = {}
        for h in c.HORIZONS:
            y = np.log(np.maximum(c._forward_mean(q, h), 1e-13))
            out = np.full(n, np.nan)
            for t in range(first, n, c.REFIT_DAYS * c.DAY):
                rows = np.arange(t - c.FIT_DAYS * c.DAY, t - h, 5)  # labels end before t
                rows = rows[np.isfinite(x[rows]).all(axis=1) & np.isfinite(y[rows])]
                beta, *_ = np.linalg.lstsq(x[rows], y[rows], rcond=None)
                spread = (y[rows] - x[rows] @ beta).var()
                end = min(n, t + c.REFIT_DAYS * c.DAY)
                out[t:end] = np.exp(x[t:end] @ beta + 0.5 * spread)
            level[h] = np.maximum(out, 0.05 * rv[1440])
        return c.Volatility(season, level, np.cumsum(np.insert(season, 0, 0.0)), first)


def learned_scale(variance: np.ndarray, move: np.ndarray, minute: np.ndarray, day: np.ndarray, prior: float = 300) -> np.ndarray:
    """How much larger the squared moves were than forecast, by minute of the window, on all earlier days."""
    surprise = pd.DataFrame({"day": day, "minute": minute, "z2": np.minimum(move**2 / variance, 25)})
    by_day = surprise.groupby(["minute", "day"])["z2"].agg(["sum", "count"]).unstack(0).fillna(0).sort_index()
    total = by_day["sum"].cumsum().shift(1).fillna(0)
    count = by_day["count"].cumsum().shift(1).fillna(0)
    scale = ((total + prior) / (count + prior)).stack()
    return scale.reindex(pd.MultiIndex.from_arrays([day, minute])).fillna(1).to_numpy()


def odds(price: np.ndarray, strike: np.ndarray, variance: np.ndarray) -> np.ndarray:
    """Chance that the official result is at or above the strike."""
    return c.student_cdf(np.log(price / strike) / np.sqrt(variance), NU)
