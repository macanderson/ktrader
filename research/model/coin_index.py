"""The official index of any coin, second by second, and how much it moved minute by minute.

Kalshi relays the index as the average of the last 60 readings.  ``fetch/official_index.py`` stores that average
for every coin, and ``fetch/average.py`` shows how the readings themselves come back out of it.  Bitcoin has its
own, older files and its own loader (``study/official.py``).  This is the same for every other coin.
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "research/fetch"))
import average  # noqa: E402

DATA = ROOT / "data/kalshi"
STEP = 15  # seconds between the readings whose squared moves are added up, as in ``study/official.py``
CHART = 10_800  # the readings are recovered one chart of three hours at a time, as for Bitcoin
SHORTEST = 3_600  # a stretch without a gap has to be this long to give its readings back


def sums_of(coin: str, first: int, last: int) -> tuple[np.ndarray, np.ndarray, int]:
    """Seconds from ``first`` to ``last``, the trailing 60-second sum at each in steps of the index, and the
    number of decimals of one step.  ``data/kalshi/index/<COIN>/`` counts first, the older single file after it."""
    between = [("ts", ">=", first), ("ts", "<=", last)]
    files = [*sorted((DATA / "index" / coin).glob("*.parquet")), DATA / f"coins/{coin}_average.parquet"]
    parts = [pd.read_parquet(p, columns=["ts", "n", "dec"], filters=between) for p in files if p.exists()]
    rows = pd.concat(parts) if parts else pd.DataFrame({"ts": [], "n": [], "dec": []})
    if rows.empty:
        raise FileNotFoundError(f"no index of {coin} between {first} and {last} under {DATA}")
    if rows["dec"].nunique() != 1:
        raise ValueError(f"{coin}: the files disagree on the decimals of the index")
    rows = rows.drop_duplicates("ts").sort_values("ts")
    return rows["ts"].to_numpy(np.int64), rows["n"].to_numpy(np.int64), int(rows["dec"].iloc[0])


def index_of(coin: str, start: pd.Timestamp, until: pd.Timestamp) -> tuple[np.ndarray, int]:
    """The index in dollars at every second from ``start`` to ``until``, NaN where unknown, and its decimals."""
    first, last = int(start.timestamp()), int(until.timestamp())
    ts, sums, decimals = sums_of(coin, first - CHART, last)
    index = np.full(last - first + 1, np.nan)
    cut = np.flatnonzero(np.r_[True, (np.diff((ts - 1) // CHART) != 0) | (np.diff(ts) != 1), True])
    for a, b in zip(cut[:-1], cut[1:]):
        if b - a >= SHORTEST:
            second = ts[a:b] - first
            # ``average.readings`` counts in cents: 100 steps to the dollar.
            index[second[second >= 0]] = average.readings(sums[a:b])[second >= 0] * 100 / 10**decimals
    return index, decimals


def minute_variance(index: np.ndarray) -> tuple[np.ndarray, float]:
    """Squared 15-second moves added up, by the boundary the minute ends at, and the share of minutes that had a
    hole.  A minute with a hole gets the average of the minutes without one among the 60 that end with it, and
    the last such average when all 60 have one."""
    n = (len(index) - 1) // 60 + 1
    moves = np.diff(np.log(index[: (n - 1) * 60 + 1 : STEP])) ** 2
    own = pd.Series(np.r_[0.0, moves.reshape(n - 1, 60 // STEP).sum(axis=1)])
    filled = own.fillna(own.rolling(60, min_periods=1).mean().ffill())
    return filled.to_numpy(), float(own.isna().mean())
