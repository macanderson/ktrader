"""Build the KXBTC15M study panel: one row per window and elapsed minute.

Writes ``data/study/m15_dev.parquet`` and ``data/study/m15_holdout.parquet``.  The holdout
is written to its own file and must be read exactly once, by the final evaluation.

Each row holds only information available ``k`` minutes after the window opened, plus the
outcome columns ``y`` and ``settle``.  ``k = 0`` rows carry the first quote of the window.

Usage: uv run --with pandas --with pyarrow --with scipy python research/study/panel_15m.py
"""

from __future__ import annotations

import numpy as np
import pandas as pd

import common as c

NU = 8.0


def boundary_index_values(markets: pd.DataFrame, n: int) -> np.ndarray:
    """Official 60-second index average at each quarter-hour boundary (NaN where unknown)."""
    value = np.full(n, np.nan)
    close = c.minute_index(markets["close_time"])
    settle = markets["expiration_value"].to_numpy()
    ok = np.isfinite(settle) & (close < n)
    value[close[ok]] = settle[ok]
    open_ = c.minute_index(markets["open_time"])
    strike = markets["strike"].to_numpy()
    ok = np.isfinite(strike) & (open_ < n)
    value[open_[ok]] = strike[ok]
    return value


def smooth_basis(index: np.ndarray, spot_avg: np.ndarray, half_life: float) -> np.ndarray:
    """EWMA over quarter-hour boundaries of ln(official average / our composite average)."""
    at = np.flatnonzero(np.isfinite(index))
    raw = pd.Series(np.log(index[at] / spot_avg[at])).clip(-0.003, 0.003)
    smoothed = raw.ewm(halflife=half_life).mean().to_numpy()
    out = np.full(len(index), np.nan)
    out[at] = smoothed
    return pd.Series(out).ffill().to_numpy()


def main() -> None:
    c.STUDY.mkdir(parents=True, exist_ok=True)
    spot = c.load_spot()
    n = len(spot.close)
    vol = c.fit_volatility(spot.close, spot.stale)

    markets = pd.read_parquet(c.DATA / "kalshi/kxbtc15m_markets.parquet")
    markets = markets[markets["result"].isin(["yes", "no"]) & markets["strike"].notna()].copy()
    markets["o"] = c.minute_index(markets["open_time"])
    markets["x"] = c.minute_index(markets["close_time"])
    markets = markets[(markets["x"] - markets["o"] == 15) & (markets["x"] < n - 1)].sort_values("x")
    index = boundary_index_values(markets, n)

    dev_cut = c.minute_index(pd.DatetimeIndex([c.HOLDOUT_15M]))[0]
    at = np.flatnonzero(np.isfinite(index[:dev_cut]))
    gap = np.log(index[at] / spot.avg[at])
    print("basis: predicting the next boundary's ln(index/composite), rmse in bp, development period")
    best = (np.inf, 0.0)
    for hl in (0.25, 0.5, 1, 2, 4, 8, 16, 48):
        pred = pd.Series(gap).ewm(halflife=hl).mean().shift(1).to_numpy()
        err = (gap - pred)[200:]
        rmse = float(np.sqrt(np.nanmean(np.clip(err, -0.003, 0.003) ** 2)) * 1e4)
        best = min(best, (rmse, hl))
        print(f"   half-life {hl:>5} boundaries: {rmse:.3f}")
    basis = smooth_basis(index, spot.avg, best[1])

    rows = markets.loc[markets.index.repeat(15), ["ticker", "o", "x", "strike", "expiration_value", "result", "close_time"]]
    rows = rows.reset_index(drop=True)
    rows["k"] = np.tile(np.arange(15), len(markets))
    t = (rows["o"] + rows["k"]).to_numpy()
    o, x = rows["o"].to_numpy(), rows["x"].to_numpy()
    rows["y"] = rows["result"].eq("yes").astype(float)
    rows["settle"] = rows["expiration_value"]
    rows["spot"] = spot.close[t] * np.exp(basis[o])
    rows["var"] = vol.settlement_variance(t, x)
    rows["sd_window"] = np.sqrt(vol.settlement_variance(o, x))
    rows["z"] = np.log(rows["spot"] / rows["strike"]) / np.sqrt(rows["var"])
    rows["p_model"] = c.student_cdf(rows["z"].to_numpy(), NU)
    for lag in (1, 2, 3, 4):  # official window returns before this one, oldest known at the open
        rows[f"r{lag}"] = np.log(index[o - 15 * (lag - 1)] / index[o - 15 * lag])
    rows["stale"] = (np.cumsum(np.insert(spot.stale, 0, 0))[t + 1] - np.cumsum(np.insert(spot.stale, 0, 0))[t - 60]) > 0
    rows["oos"] = t >= vol.first

    candles = pd.read_parquet(c.DATA / "kalshi/kxbtc15m_candles_1m.parquet")
    candles["t"] = c.minute_index(candles["end_period_ts"])
    quote = candles.set_index(["ticker", "t"])
    now = quote[["yes_bid_close", "yes_ask_close", "volume"]].rename(
        columns={"yes_bid_close": "bid", "yes_ask_close": "ask", "volume": "vol"}
    )
    nxt = quote[["yes_bid_open", "yes_ask_open", "yes_bid_low", "yes_bid_high", "yes_ask_low", "yes_ask_high"]]
    nxt = nxt.rename(columns=lambda name: name.replace("yes_", "") + "_next")
    key = pd.MultiIndex.from_arrays([rows["ticker"], t])
    rows = pd.concat([rows, now.reindex(key).reset_index(drop=True)], axis=1)
    key_next = pd.MultiIndex.from_arrays([rows["ticker"], t + 1])
    rows = pd.concat([rows, nxt.reindex(key_next).reset_index(drop=True)], axis=1)
    first = rows["k"].eq(0)
    rows.loc[first, "bid"] = rows.loc[first, "bid_open_next"]
    rows.loc[first, "ask"] = rows.loc[first, "ask_open_next"]
    rows["mid"] = (rows["bid"] + rows["ask"]) / 2
    rows["day"] = (o // c.DAY).astype(np.int32)
    rows["hour"] = ((o % c.DAY) // 60).astype(np.int8)
    rows["weekend"] = ((rows["day"] + c.GRID_START.dayofweek) % 7) >= 5
    rows = rows.drop(columns=["result", "expiration_value"])

    dev = rows[rows["close_time"] <= c.HOLDOUT_15M]
    hold = rows[rows["close_time"] > c.HOLDOUT_15M]
    dev.to_parquet(c.STUDY / "m15_dev.parquet", index=False)
    hold.to_parquet(c.STUDY / "m15_holdout.parquet", index=False)
    quoted = dev[dev["bid"].notna()]
    print(f"development: {dev.ticker.nunique():,} windows, {quoted.ticker.nunique():,} with quotes over {quoted.day.nunique()} days")
    print(f"holdout (sealed): {hold.ticker.nunique():,} windows over {hold.day.nunique()} days")


if __name__ == "__main__":
    main()
