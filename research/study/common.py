"""Shared foundations of the ktrader study: spot grid, volatility forecast, fair value,
Kalshi cost model and day-clustered statistics.

Every question in the study goes through this module, so that no strategy can look good
because it was given a kinder cost model or a naive standard error.

Conventions
  * Time is an integer *boundary index*: minutes since ``GRID_START``.  ``close[i]`` is the
    last price before boundary ``i``; a decision taken at boundary ``i`` may use anything
    indexed ``<= i`` and nothing later.
  * Kalshi settles on the average of the index over the 60 seconds before the close.
  * Prices are dollars per $1 contract; P&L is dollars per contract.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pandas as pd
from scipy import stats as sps

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "data"
STUDY = DATA / "study"
GRID_START = pd.Timestamp("2025-09-01T00:00:00Z")

# One-use holdouts.  Nothing on or after these instants may inform a choice.
HOLDOUT_15M = pd.Timestamp("2026-12-06T00:00:00Z")
HOLDOUT_HOURLY = pd.Timestamp("2026-12-17T00:00:00Z")

DAY = 1440


def minute_index(ts: pd.Series | pd.DatetimeIndex) -> np.ndarray:
    delta = pd.DatetimeIndex(ts) - GRID_START
    return np.asarray(delta // pd.Timedelta(minutes=1), dtype=np.int64)


# --------------------------------------------------------------------------- #
# Spot
# --------------------------------------------------------------------------- #


@dataclass(frozen=True)
class Spot:
    close: np.ndarray  # composite price at boundary i
    avg: np.ndarray  # composite average price over the minute ending at boundary i
    stale: np.ndarray  # True when neither venue traded in that minute


def load_spot() -> Spot:
    """Geometric mean of Coinbase and Bitstamp, ignoring minutes in which a venue did not trade."""
    frames = {
        name: pd.read_parquet(DATA / f"spot/{name}_btcusd_1m.parquet") for name in ("coinbase", "bitstamp")
    }
    n = max(minute_index(f["ts"]).max() for f in frames.values()) + 2
    closes, avgs = [], []
    for frame in frames.values():
        live = frame[frame["volume"] > 0]
        i = minute_index(live["ts"]) + 1  # a candle opening at m closes at boundary m + 1
        close, avg = np.full(n, np.nan), np.full(n, np.nan)
        close[i] = np.log(live["close"].to_numpy())
        avg[i] = np.log(live[["open", "high", "low", "close"]].to_numpy().mean(axis=1))
        closes.append(close)
        avgs.append(avg)
    with np.errstate(invalid="ignore"):
        stacked_c, stacked_a = np.vstack(closes), np.vstack(avgs)
        stale = np.isnan(stacked_c).all(axis=0)
        safe = np.where(stale, 0.0, 1.0)
        close = np.where(stale, np.nan, np.nansum(stacked_c, 0) / np.maximum((~np.isnan(stacked_c)).sum(0), 1) * safe)
        avg = np.where(stale, np.nan, np.nansum(stacked_a, 0) / np.maximum((~np.isnan(stacked_a)).sum(0), 1) * safe)
    close = pd.Series(close).ffill().bfill().to_numpy()
    avg = pd.Series(avg).fillna(pd.Series(close)).to_numpy()
    return Spot(close=np.exp(close), avg=np.exp(avg), stale=stale)


# --------------------------------------------------------------------------- #
# Volatility: seasonality x log-HAR, strictly walk-forward
# --------------------------------------------------------------------------- #

LAGS = (2, 5, 15, 30, 120, 480, 1440)
HORIZONS = (5, 15, 30, 60)
SEASON_DAYS = 28
FIT_DAYS = 42
REFIT_DAYS = 7


def _rolling_mean(x: np.ndarray, length: int) -> np.ndarray:
    c = np.cumsum(np.insert(x, 0, 0.0))
    out = np.full(len(x), np.nan)
    out[length - 1 :] = (c[length:] - c[:-length]) / length
    return out


def _forward_mean(x: np.ndarray, horizon: int) -> np.ndarray:
    """Mean of x over (i, i + horizon]."""
    c = np.cumsum(np.insert(x, 0, 0.0))
    out = np.full(len(x), np.nan)
    out[: len(x) - horizon] = (c[horizon + 1 :] - c[1 : len(x) - horizon + 1]) / horizon
    return out


@dataclass(frozen=True)
class Volatility:
    season: np.ndarray  # variance multiplier of the minute ending at boundary i
    level: dict[int, np.ndarray]  # forecast of deseasonalised variance per minute, by horizon
    cum_season: np.ndarray
    first: int  # first boundary with a genuine out-of-sample forecast

    def settlement_variance(self, t: np.ndarray, close: np.ndarray) -> np.ndarray:
        """Variance of ln(final 60 s average / price now), for a market closing at ``close``.

        Whole minutes before the averaging minute count fully; the averaging minute counts
        one third, because the average of a random walk over a minute has a third of its variance.
        """
        tau = close - t
        nearest = np.asarray(HORIZONS)[np.abs(np.subtract.outer(tau, HORIZONS)).argmin(axis=1)]
        level = np.empty(len(t))
        for h in HORIZONS:
            mask = nearest == h
            level[mask] = self.level[h][t[mask]]
        before = self.cum_season[close] - self.cum_season[t + 1]  # minutes t+1 .. close-1
        return level * (before + self.season[close] / 3.0)


def fit_volatility(price: np.ndarray, stale: np.ndarray) -> Volatility:
    n = len(price)
    r = np.zeros(n)
    r[1:] = np.log(price[1:] / price[:-1])
    size = np.abs(r)
    minute = np.arange(n)
    start_dow = GRID_START.dayofweek
    end_of = minute - 1  # the minute *ending* at boundary i started at i - 1
    hour = (end_of % DAY) // 60
    weekend = (((end_of // DAY) + start_dow) % 7 >= 5).astype(int)
    bucket = hour + 24 * weekend
    moh = end_of % 60

    season = np.ones(n)
    for d in range(SEASON_DAYS, n // DAY + 1):
        past = slice((d - SEASON_DAYS) * DAY + 1, d * DAY + 1)
        a, b, m = size[past], bucket[past], moh[past]
        total = a.mean()
        by_bucket = np.bincount(b, a, 48) / np.maximum(np.bincount(b, minlength=48), 1) / total
        by_minute = np.bincount(m, a, 60) / np.maximum(np.bincount(m, minlength=60), 1) / total
        norm = ((by_bucket[b] * by_minute[m]) ** 2).mean()
        today = slice(d * DAY + 1, min((d + 1) * DAY + 1, n))
        season[today] = (by_bucket[bucket[today]] * by_minute[moh[today]]) ** 2 / norm

    q = r * r / season
    rv = {lag: _rolling_mean(q, lag) for lag in LAGS}
    x = np.column_stack([np.ones(n)] + [np.log(np.maximum(rv[lag], 0.01 * rv[1440])) for lag in LAGS])
    bad = _rolling_mean(stale.astype(float), 1440) > 0
    first = (SEASON_DAYS + FIT_DAYS + 1) * DAY
    level: dict[int, np.ndarray] = {}
    for h in HORIZONS:
        y = np.log(np.maximum(_forward_mean(q, h), 1e-13))
        out = np.full(n, np.nan)
        for t in range(first, n, REFIT_DAYS * DAY):
            rows = np.arange(t - FIT_DAYS * DAY, t - h, 5)  # labels end before t
            rows = rows[np.isfinite(x[rows]).all(axis=1) & np.isfinite(y[rows]) & ~bad[rows]]
            beta, *_ = np.linalg.lstsq(x[rows], y[rows], rcond=None)
            resid = y[rows] - x[rows] @ beta
            end = min(n, t + REFIT_DAYS * DAY)
            out[t:end] = np.exp(x[t:end] @ beta + 0.5 * resid.var())
        level[h] = np.maximum(out, 0.05 * rv[1440])
    return Volatility(season, level, np.cumsum(np.insert(season, 0, 0.0)), first)


def student_cdf(z: np.ndarray, nu: float) -> np.ndarray:
    """CDF of a unit-variance Student t."""
    return sps.t.cdf(np.asarray(z) * np.sqrt(nu / (nu - 2.0)), nu)


# --------------------------------------------------------------------------- #
# Kalshi costs
# --------------------------------------------------------------------------- #


def taker_fee(price: np.ndarray) -> np.ndarray:
    """Per-contract fee of an order that fills immediately (0.07 x P x (1 - P))."""
    p = np.asarray(price, dtype=float)
    return np.ceil(0.07 * p * (1 - p) * 1e6 - 1e-9) / 1e6


def buy_yes(y: np.ndarray, ask: np.ndarray) -> np.ndarray:
    """Net P&L of buying YES at the ask."""
    return y - ask - taker_fee(ask)


def buy_no(y: np.ndarray, bid: np.ndarray) -> np.ndarray:
    """Net P&L of buying NO; the NO ask is 1 - YES bid."""
    return bid - y - taker_fee(bid)


# --------------------------------------------------------------------------- #
# Statistics: the unit of independence is the day, never the row
# --------------------------------------------------------------------------- #


def clustered(x: np.ndarray, cluster: np.ndarray) -> dict[str, float]:
    """Mean with a cluster-robust standard error."""
    x = np.asarray(x, dtype=float)
    if len(x) == 0:
        return {"n": 0, "days": 0, "mean": np.nan, "se": np.nan, "t": np.nan}
    mean = x.mean()
    sums = pd.Series(x - mean).groupby(np.asarray(cluster)).sum().to_numpy()
    g = len(sums)
    se = np.sqrt((sums**2).sum() * g / max(g - 1, 1)) / len(x)
    return {"n": len(x), "days": g, "mean": mean, "se": se, "t": mean / se if se > 0 else np.nan}


def logit(p: np.ndarray, eps: float = 1e-4) -> np.ndarray:
    p = np.clip(np.asarray(p, dtype=float), eps, 1 - eps)
    return np.log(p / (1 - p))


def logistic(x: np.ndarray, y: np.ndarray, cluster: np.ndarray, offset: np.ndarray | None = None) -> pd.DataFrame:
    """Logistic regression with day-clustered (sandwich) standard errors."""
    x, y = np.asarray(x, dtype=float), np.asarray(y, dtype=float)
    off = np.zeros(len(y)) if offset is None else offset
    beta = np.zeros(x.shape[1])
    for _ in range(60):
        mu = 1 / (1 + np.exp(-(off + x @ beta)))
        w = np.maximum(mu * (1 - mu), 1e-10)
        hess = (x * w[:, None]).T @ x
        step = np.linalg.solve(hess, x.T @ (y - mu))
        beta += step
        if np.abs(step).max() < 1e-9:
            break
    score = pd.DataFrame(x * (y - mu)[:, None]).groupby(np.asarray(cluster)).sum().to_numpy()
    g = len(score)
    inv = np.linalg.inv(hess)
    cov = inv @ (score.T @ score) @ inv * g / max(g - 1, 1)
    se = np.sqrt(np.diag(cov))
    return pd.DataFrame({"beta": beta, "se": se, "t": beta / se})


def scores(p: np.ndarray, y: np.ndarray) -> dict[str, float]:
    p = np.clip(np.asarray(p, dtype=float), 1e-4, 1 - 1e-4)
    return {
        "brier": float(np.mean((p - y) ** 2)),
        "logloss": float(-np.mean(y * np.log(p) + (1 - y) * np.log(1 - p))),
    }
