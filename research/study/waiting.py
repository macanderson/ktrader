"""Do waiting orders earn money on the side our odds prefer?

At the full minutes 1 to 10 of a 15-minute window, compare our odds (``official.py``) with Kalshi's
middle price.  Where they differ by more than 5 cents, wait for one minute at the best price on the
side our odds prefer, and hold every fill to the result.  Waiting orders pay no fee.

Minute quotes do not show the queue, so the truth is bracketed: ``last`` counts a fill only when a
trade went through our price, ``first`` also when a trade touched it.

The rule was found on 3 September to 5 December 2026.  It, the measure and what counts as passing were
written down before the quotes of 20 February to 2 September were downloaded:
  pass    the middle of ``last`` and ``first`` is above zero by more than its 95% margin, and ``last``
          alone is not below zero by more than its margin
  strong  ``last`` alone is above zero by more than its margin

Usage: uv run --with httpx --with pandas --with pyarrow --with scipy python research/study/waiting.py --period found|fresh
"""

from __future__ import annotations

import argparse

import numpy as np
import pandas as pd

import common as c
import official as of

PERIODS = {  # start of the history the forecast learns from, first and last moment of the test
    "found": ("2026-06-20", None, c.HOLDOUT_15M),
    "fresh": ("2025-12-11", "2026-02-20", pd.Timestamp("2026-09-03T00:00:00Z")),
}
TINY = 1e-6


def load_quotes(period: str) -> pd.DataFrame:
    columns = ["ticker", "end_period_ts", "yes_bid_close", "yes_ask_close", "price_low", "price_high"]
    path = c.DATA / ("kalshi/kxbtc15m_candles_1m.parquet" if period == "found" else "kalshi/quotes")
    q = pd.read_parquet(path, columns=columns)
    q = q[q["end_period_ts"] <= PERIODS[period][2]]
    q["t"] = c.minute_index(q["end_period_ts"])
    q["ticker"] = q["ticker"].astype(str)
    return q.set_index(["ticker", "t"])


def panel(period: str) -> pd.DataFrame:
    """One row per window and full minute 1 to 14: the quote, our odds, and the trades of the minute after."""
    history, begin, end = PERIODS[period]
    index = of.Official(history, end)
    m = pd.read_parquet(c.DATA / "kalshi/kxbtc15m_markets.parquet")
    m = m[m["result"].isin(["yes", "no"]) & m["strike"].notna() & (m["close_time"] <= end)]
    o, x = c.minute_index(m["open_time"]), c.minute_index(m["close_time"])
    since = index.first if begin is None else max(index.first, c.minute_index([pd.Timestamp(begin, tz="UTC")])[0])
    keep = (x - o == 15) & (o >= since)
    m, o, x = m[keep], o[keep], x[keep]

    p = pd.DataFrame(
        {
            "ticker": np.repeat(m["ticker"].astype(str).to_numpy(), 14),
            "k": np.tile(np.arange(1, 15), len(m)),
            "o": np.repeat(o, 14),
            "x": np.repeat(x, 14),
            "strike": np.repeat(m["strike"].to_numpy(), 14),
            "settle": np.repeat(m["expiration_value"].to_numpy(), 14),
            "y": np.repeat(m["result"].eq("yes").to_numpy(float), 14),
        }
    )
    t = (p["o"] + p["k"]).to_numpy()
    quotes = load_quotes(period)
    now = quotes.reindex(pd.MultiIndex.from_arrays([p["ticker"], t]))
    after = quotes.reindex(pd.MultiIndex.from_arrays([p["ticker"], t + 1]))
    p["bid"], p["ask"] = now["yes_bid_close"].to_numpy(), now["yes_ask_close"].to_numpy()
    p["low"], p["high"] = after["price_low"].to_numpy(), after["price_high"].to_numpy()
    p["day"] = p["o"] // c.DAY
    p["index"] = index.price(t)
    good = p["bid"].gt(0) & p["ask"].lt(1) & p["index"].notna()
    p, t = p[good].reset_index(drop=True), t[good]
    variance = index.variance(t, p["x"].to_numpy())
    move = np.log(p["settle"] / p["index"]).to_numpy()
    p["variance"] = variance * of.learned_scale(variance, move, p["k"].to_numpy(), p["day"].to_numpy())
    p["mid"] = (p["bid"] + p["ask"]) / 2
    for age in (0, 3, 5):
        p[f"odds_{age}"] = of.odds(index.price(t, age), p["strike"].to_numpy(), p["variance"].to_numpy())
    return p


class Fills:
    """Cents per filled contract with a day-clustered 95% margin, for the back and the front of the queue."""

    def __init__(self, p: pd.DataFrame, gap: np.ndarray, threshold: float, where: np.ndarray, once: bool = False) -> None:
        bid, ask, y = p["bid"].to_numpy(), p["ask"].to_numpy(), p["y"].to_numpy()
        buy, sell = where & (gap > threshold), where & (gap < -threshold)
        low, high = p["low"].to_numpy(), p["high"].to_numpy()
        self.day, self.parts = p["day"].to_numpy(), {}
        for name, slack in (("last", -TINY), ("first", TINY)):
            bought, sold = buy & (low < bid + slack), sell & (high > ask - slack)
            filled = bought | sold
            if once:
                filled &= pd.Series(filled).groupby(p["ticker"].to_numpy()).cumsum().to_numpy() <= 1
            self.parts[name] = (100 * np.where(bought, y - bid, ask - y), filled)

    def _influence(self, name: str) -> tuple[float, pd.Series]:
        pnl, f = self.parts[name]
        mean = pnl[f].mean()
        return mean, pd.Series(pnl[f] - mean).groupby(self.day[f]).sum() / f.sum()

    def result(self, name: str) -> tuple[float, float]:
        if name == "middle":
            (a, da), (b, db) = self._influence("last"), self._influence("first")
            mean, days = (a + b) / 2, da.add(db, fill_value=0) / 2
        else:
            mean, days = self._influence(name)
        return mean, 1.96 * np.sqrt((days**2).sum() * len(days) / max(len(days) - 1, 1))

    def line(self) -> str:
        out = []
        for name in ("last", "middle", "first"):
            mean, margin = self.result(name)
            count = "" if name == "middle" else f" ({self.parts[name][1].sum():,} fills)"
            out.append(f"{name} {mean:+.2f} ±{margin:.2f}{count}")
        return "  ".join(out)


def main() -> None:
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("--period", choices=PERIODS, required=True)
    p = panel(a.parse_args().period)
    early = p["k"].le(10).to_numpy() & p["bid"].gt(0.02).to_numpy() & p["ask"].lt(0.98).to_numpy()
    mid, y, day = p["mid"].to_numpy(), p["y"].to_numpy(), p["day"].to_numpy()
    gap = p["odds_0"].to_numpy() - mid
    print(f"{p['ticker'].nunique():,} windows over {len(np.unique(day))} days, {len(p):,} quotes")

    print("\nCents per filled contract, minutes 1-10, one minute at the best price, held to the result, no fee")
    main_rule = Fills(p, gap, 0.05, early)
    print(f"THE RULE, odds differ by more than 5c     {main_rule.line()}")
    for threshold in (0.03, 0.08):
        print(f"  more than {100 * threshold:.0f}c                            {Fills(p, gap, threshold, early).line()}")
    for age in (3, 5):
        print(f"  5c, index {age} seconds old               {Fills(p, p[f'odds_{age}'].to_numpy() - mid, 0.05, early).line()}")
    print(f"  5c, first fill of a window only         {Fills(p, gap, 0.05, early, once=True).line()}")
    print(f"  any difference at all                   {Fills(p, gap, 0, early).line()}")
    both = pd.concat([p, p], ignore_index=True)
    side = np.repeat([1.0, -1.0], len(p))
    print(f"  no opinion: both sides                  {Fills(both, side, 0, np.tile(early, 2)).line()}")
    print("\nThe rule by month")
    month = (c.GRID_START + pd.to_timedelta(day, "D")).strftime("%Y-%m").to_numpy()
    for one in np.unique(month):
        print(f"  {one}   {Fills(p, gap, 0.05, early & (month == one)).line()}")
    print("\nThe rule by price paid")
    paid = np.where(gap > 0, p["bid"], 1 - p["ask"])
    for low, high in ((0.02, 0.25), (0.25, 0.5), (0.5, 0.75), (0.75, 0.98)):
        print(f"  {100 * low:2.0f}-{100 * high:2.0f}c    {Fills(p, gap, 0.05, early & (paid >= low) & (paid < high)).line()}")

    print("\nBuying at once instead, after the fee")
    for threshold in (0.02, 0.04):
        yes = (p["odds_0"] - p["ask"] - c.taker_fee(p["ask"]) > threshold).to_numpy()
        no = (p["bid"] - p["odds_0"] - c.taker_fee(p["bid"]) > threshold).to_numpy()
        r = c.clustered(np.where(yes, c.buy_yes(y, p["ask"]), c.buy_no(y, p["bid"]))[yes | no], day[yes | no])
        print(f"  worth more than {100 * threshold:.0f}c after costs: {100 * r['mean']:+.2f} ±{196 * r['se']:.2f} ({r['n']:,} trades)")

    def loss(q: np.ndarray) -> np.ndarray:
        q = np.clip(q, 1e-4, 1 - 1e-4)
        return -(y * np.log(q) + (1 - y) * np.log(1 - q))

    r = c.clustered(loss(p["odds_0"].to_numpy()) - loss(mid), day)
    edge = c.logit(p["odds_0"].to_numpy(), 1e-3) - c.logit(mid, 1e-3)
    f = c.logistic(edge[:, None], y, day, offset=c.logit(mid, 1e-3))
    print(f"\nOur odds against Kalshi's middle price: log loss x1000 {1000 * r['mean']:+.2f} ±{1960 * r['se']:.2f} (above zero = worse)")
    print(f"Share of our disagreement that turns out right: {f.beta[0]:.3f} (t {f.t[0]:.1f})")


if __name__ == "__main__":
    main()
