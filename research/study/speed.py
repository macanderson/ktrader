"""Does spot move before Kalshi's 15-minute Bitcoin contract, and how fast must a trader be?

Every matched window has two complete tapes on microsecond clocks: Kalshi's prints and Kraken's
BTC/USD trades.  Five questions, development period only (closes up to ``common.HOLDOUT_15M``):

  1  lead and lag   how much of a Kraken move is in Kalshi's price before and after it prints
  2  money          a taker who sees the move at t and gets the first fill at or after t + delay
  3  reverse        do Kalshi's price and order flow lead Kraken?
  4  edges in time  first two minutes, last two minutes, and the previous window's move
  5  speed needed   the slowest delay at which anything still pays

Kraken trades at about 27 distinct instants a minute, so its last price is four seconds old on
average.  Two consequences run through the whole script.  A move is always measured from one trade
to a later one, and Kalshi's price before the move is taken at the time of that first trade: what
Kalshi did in between is not counted as something a follower could still catch.  And timing below a
second can only be read from trades that are themselves close together ("fresh" moves).

Definitions
  order         all prints of one taker order: same microsecond, same side.
  quote proxy   there is no historical book.  The last taker buy marks the ask and the last taker
                sell marks the bid.  The mid used here is the last order's price moved half a tick
                towards the other side; it goes stale less than the average of the two.
  fill          the first taker order in our direction at or after decision + delay (none within
                10 seconds: no trade), at the best price that order got, for at most the contracts
                it got there.  We take the place of a real taker, which is kind to us; quotes that
                were stale and were cancelled without a trade are invisible, which is not.  Table 2f
                bounds the second effect.
  delay         from Kraken's own time stamp to the moment our order reaches Kalshi's matching
                engine: data feed, computing and order path together.
  price limit   an order that fills only if LIMIT is left after the fee against the value known at t.
  fair value    ln(spot / strike) over the forecast volatility, Student t with 8 degrees of freedom.
                Spot is Kraken's last trade plus half the gap seen at the open between the strike and
                Kraken; the age of that trade adds to the variance.  In the last minute the part of
                the average that is already fixed counts as fixed.  The volatility forecast is the shared
                one with two repairs, see ``volatility``.
  net           settled: outcome - price - fee.  Marked: mid 10 or 60 s after the fill - price - fee.
                Marked results assume that the later price is fair; they have far less noise.

The first run measures each window once and caches the result per window under
``data/study/speed/``; later runs only process windows that have arrived since.

Usage: uv run --with pandas --with pyarrow --with scipy python research/study/speed.py
"""

from __future__ import annotations

import argparse
import json
import shutil
import time

import numpy as np
import pandas as pd
from scipy.signal import fftconvolve
from scipy.stats import norm

import common as c

SECOND = 1_000_000  # both tapes are in microseconds after the window's open
CACHE = c.STUDY / "speed"
SPOT = "spot/kraken_windows"
VERSION = 9  # raise when a definition changes: old cache files are then ignored
EXPLORED = 80  # first lines of the Kalshi ledger: the windows looked at while the definitions were chosen
EXPLORED_LIMIT = 137  # the same for the rules with a price limit, which were added later
SINGLED_OUT = 777  # the same for the four rules of table 5d, frozen because they looked best then (with the unrepaired forecast)
FROZEN = (("late", 840.0, 5.0), ("late", 780.0, 5.0), ("early", 0.0, 5.0), ("early", 0.0, 3.0))  # rule, start of its region in s, edge in c

DELAYS = (0.0, 0.05, 0.1, 0.25, 0.5, 1.0, 2.0, 3.0, 5.0, 10.0)
SPANS = (0.25, 1.0, 3.0)  # seconds over which a Kraken move is measured
FRESH = 1.0  # a move is fresh if the trade it starts from is at most this much older than the span
SIZES = (1, 2, 3, 5, 10)  # basis points
GAPS = (2, 3, 5)  # cents by which Kalshi is behind the fair move of the last second
MAIN = (("move", 0.25, 3), ("move", 0.25, 5), ("move", 1.0, 3), ("move", 1.0, 5), ("move", 3.0, 5), ("gap", 1.0, 3))
AHEAD = (2.0, 1.0, 0.5, 0.25, 0.1)  # seconds before Kraken prints the move: hindsight, not a strategy
EDGES = (0.01, 0.02, 0.03, 0.05)  # fair value minus price minus fee
EARLY = (0, 5, 15, 30, 60, 120)
LATE = (780, 840, 855, 870, 885, 895, 900)
EARLY_RULE = ((0, 15), (15, 60), (60, 120))
LATE_RULE = ((780, 840), (840, 870), (870, 900))
LAGS = (-3, -1, -0.5, -0.25, -0.1, 0, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30)
CAP = 10.0  # bp: after news Kraken's last price can bounce by 50 bp and more, which would swamp the averages
QUIET = 10 * SECOND  # no second event of the same definition within this time
PATIENCE = 10 * SECOND
LIMIT = 0.01  # with a price limit: the fill must leave this much after the fee
BASIS_SD = 0.75e-4  # what is left of the Kraken-to-index gap after correcting for it (see table 0)
NU = 8.0
FIT_ROWS = 2000  # a weekly refit of the volatility model needs this many rows (normally about 10,000)


# --------------------------------------------------------------------------- #
# Windows, volatility, tapes
# --------------------------------------------------------------------------- #


def ledger(folder: str) -> list[dict]:
    return [json.loads(x) for x in (c.DATA / folder / "ledger.jsonl").read_text().splitlines()]


def matched() -> dict[str, int]:
    """Windows whose two tapes are complete and their place in the (random) download order."""
    spot = {e["ticker"] for e in ledger(SPOT)}
    return {e["ticker"]: i for i, e in enumerate(ledger("kalshi/tapes/full")) if e.get("complete") and e["ticker"] in spot}


def volatility(price: np.ndarray, stale: np.ndarray) -> c.Volatility:
    """``common.fit_volatility`` with its levels fitted again; Bitstamp's quiet tape breaks them twice.

    1  In five minutes that move a cent or two, or not at all, there is next to no realised
       variance.  The logarithm of the floor used there is so far out that it inflates the residual
       variance, and with it every forecast for ten minutes or less: the forecast even rises when
       ten minutes are left.  Here the floor is 1% of the past day's mean, as for the features, and
       the step from the mean logarithm to the mean comes from the residuals instead of from a
       normal distribution.
    2  Rows with a missing minute in the day before are left out, which leaves as few as 61 rows in
       May and a five-minute forecast that swings between 1 and 1,000 bp a minute.  With fewer than
       FIT_ROWS rows the coefficients of the week before stay in use.

    Chosen by the squared move to settlement alone, never by trades (table 0b).  Up to minute 13 it
    is 0.8 to 1.4 times the forecast in every month, against 0.4 to 3.2 times before.  With one
    minute left the forecast is still too low, partly because Bitstamp's last trade is not the index.
    """
    shared = c.fit_volatility(price, stale)
    n = len(price)
    r = np.append(0.0, np.diff(np.log(price)))
    q = r * r / shared.season
    past = {lag: c._rolling_mean(q, lag) for lag in c.LAGS}
    floor = 0.01 * past[1440]
    x = np.column_stack([np.ones(n)] + [np.log(np.maximum(past[lag], floor)) for lag in c.LAGS])
    missing = c._rolling_mean(stale.astype(float), 1440) > 0
    level = {}
    for h in c.HORIZONS:
        y = np.log(np.maximum(c._forward_mean(q, h), floor))
        out, fit = np.full(n, np.nan), None
        for t in range(shared.first, n, c.REFIT_DAYS * c.DAY):
            rows = np.arange(t - c.FIT_DAYS * c.DAY, t - h, 5)  # labels end before t
            rows = rows[np.isfinite(x[rows]).all(axis=1) & np.isfinite(y[rows]) & ~missing[rows]]
            if len(rows) >= FIT_ROWS or fit is None:
                beta, *_ = np.linalg.lstsq(x[rows], y[rows], rcond=None)
                fit = beta, np.exp(y[rows] - x[rows] @ beta).mean()
            end = min(n, t + c.REFIT_DAYS * c.DAY)
            out[t:end] = np.exp(x[t:end] @ fit[0]) * fit[1]
        level[h] = np.maximum(out, 0.05 * past[1440])
    return c.Volatility(shared.season, level, shared.cum_season, shared.first)


class Context:
    """Strike, outcome and volatility forecast of every development window."""

    def __init__(self) -> None:
        spot = c.load_spot()
        n = int(c.minute_index(pd.DatetimeIndex([c.HOLDOUT_15M]))[0]) + 1
        self.vol = volatility(spot.close[:n], spot.stale[:n])  # nothing sealed enters
        m = pd.read_parquet(c.DATA / "kalshi/kxbtc15m_markets.parquet", columns=["ticker", "strike", "expiration_value", "result", "open_time", "close_time", "volume"])
        m = m[(m["close_time"] <= c.HOLDOUT_15M) & m["result"].isin(["yes", "no"]) & m["strike"].notna()].sort_values("open_time")
        m["o"], m["x"] = c.minute_index(m["open_time"]), c.minute_index(m["close_time"])
        m = m[m["x"] - m["o"] == 15].reset_index(drop=True)
        m["y"] = m["result"].eq("yes").astype(float)
        m["day"] = m["o"] // c.DAY
        m["late_half"] = m["close_time"] >= pd.Timestamp("2026-09-01T00:00:00Z")
        follows = m["o"].diff().eq(15)
        m["prev"] = np.log(m["strike"] / m["strike"].shift(1)).where(follows)  # last window's official move
        m["sd_window"] = np.sqrt([self.variance(o, x, np.zeros(1))[0] if o >= self.vol.first else np.nan for o, x in zip(m["o"], m["x"], strict=True)])
        self.last, self.average = np.where(spot.stale, np.nan, spot.close)[:n], np.where(spot.stale, np.nan, spot.avg)[:n]
        self.markets = m.set_index("ticker")

    @staticmethod
    def basis_at_open(info: pd.Series, t: np.ndarray, ln: np.ndarray) -> float:
        """Half the gap between the strike and Kraken's own last minute: the other half does not persist."""
        return 0.5 * np.log(info.strike / np.exp(as_of(t, ln, np.arange(-59, 1) * SECOND)).mean())

    def variance(self, o: int, x: int, sec: np.ndarray, age: np.ndarray | float = 0.0) -> np.ndarray:
        """Variance of ln(final average / price now), ``sec`` seconds after the open.

        ``age`` is how many seconds old the price is; those seconds count as well.

        The level is the forecast made at the last whole minute.  Inside the averaging minute
        only the unfixed part counts: r**3 / 3 of a minute's variance with r of it left.
        """
        minute = np.clip(np.floor(sec / 60).astype(int), 0, x - o - 1)
        now = o + minute
        horizons = np.asarray(c.HORIZONS)
        nearest = horizons[np.abs(np.subtract.outer(x - now, horizons)).argmin(axis=1)]
        level = np.empty(len(sec))
        for h in c.HORIZONS:
            level[nearest == h] = self.vol.level[h][now[nearest == h]]
        season, cum = self.vol.season, self.vol.cum_season
        last = minute == x - o - 1
        rest = np.where(last, 0.0, (1 - (sec / 60 - minute)) * season[now + 1] + cum[x] - cum[np.minimum(now + 2, x)])
        r = np.clip(x - o - sec / 60, 0, 1)
        return level * (rest + season[x] * r**3 / 3 + season[now + 1] * r**2 * age / 60)


def read_parts(folder: str, wanted: set[str], columns: list[str]):
    """Tape parts that contain wanted windows, one frame per part."""
    for part in sorted((c.DATA / folder).glob("part-*.parquet")):
        names = pd.read_parquet(part, columns=["ticker"])["ticker"]
        if names.cat.categories.isin(wanted).any():
            f = pd.read_parquet(part, columns=["ticker", "time", *columns])
            f["ticker"] = f["ticker"].astype(str)
            yield f[f["ticker"].isin(wanted)]


def micros(times: pd.Series, open_time: pd.Timestamp) -> np.ndarray:
    t = times.dt.tz_convert(None).to_numpy(dtype="datetime64[us]").astype(np.int64)
    return t - int(open_time.timestamp()) * SECOND


def instants(kraken: pd.DataFrame, open_time: pd.Timestamp) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Time and ln price of the last Kraken trade at each instant, and the signed dollars taken there."""
    s = kraken.sort_values("time", kind="stable")
    t, ln = micros(s["time"], open_time), np.log(s["price"].to_numpy())
    last = np.append(t[1:] != t[:-1], True)
    flow = np.where(s["taker_buy"], 1.0, -1.0) * (s["size"] * s["price"]).to_numpy()
    return t[last], ln[last], np.add.reduceat(flow, np.append(0, np.flatnonzero(last)[:-1] + 1))


def as_of(t: np.ndarray, values: np.ndarray, at: np.ndarray) -> np.ndarray:
    """Latest value at or before each instant (the first value before the start)."""
    return values[np.maximum(np.searchsorted(t, at, side="right") - 1, 0)]


# --------------------------------------------------------------------------- #
# One window on one clock
# --------------------------------------------------------------------------- #


class Window:
    def __init__(self, ctx: Context, ticker: str, kalshi: pd.DataFrame, kraken: pd.DataFrame) -> None:
        self.ticker, self.info = ticker, ctx.markets.loc[ticker]
        self.y = float(self.info.y)
        self.st, self.ln, self.sflow = instants(kraken, self.info.open_time)

        k = kalshi
        t, yes = micros(k["time"], self.info.open_time), k["taker_yes"].to_numpy(bool)
        order = np.lexsort((yes, t))
        t, yes, p, n = t[order], yes[order], k["yes_mills"].to_numpy()[order] / 1000, k["count"].to_numpy(float)[order]
        start = np.flatnonzero(np.append(True, (t[1:] != t[:-1]) | (yes[1:] != yes[:-1])))
        low, high = np.minimum.reduceat(p, start), np.maximum.reduceat(p, start)
        self.t, self.yes = t[start], yes[start]
        self.best, self.worst = np.where(self.yes, low, high), np.where(self.yes, high, low)
        self.n = np.add.reduceat(n, start)
        at_best = p == np.repeat(self.best, np.diff(np.append(start, len(p))))
        self.n_best = np.add.reduceat(np.where(at_best, n, 0.0), start)
        self.paid = np.add.reduceat(np.where(yes, p, 1 - p) * n, start)
        tick = np.where((self.worst > 0.9) | (self.worst < 0.1), 0.001, 0.01)
        self.mid = self.worst + np.where(self.yes, -tick / 2, tick / 2)
        self.ask = pd.Series(np.where(self.yes, self.worst, np.nan)).ffill().to_numpy()
        self.bid = pd.Series(np.where(self.yes, np.nan, self.worst)).ffill().to_numpy()
        self.buys, self.sells = np.append(np.flatnonzero(self.yes), -1), np.append(np.flatnonzero(~self.yes), -1)

        self.basis = ctx.basis_at_open(self.info, self.st, self.ln)
        self.grid = np.arange(0, 9000) / 10  # decisions and fair values on a 0.1 second grid
        self.var = ctx.variance(int(self.info.o), int(self.info.x), self.grid)
        at = (self.grid * SECOND).astype(np.int64)
        self.blur = ctx.variance(int(self.info.o), int(self.info.x), self.grid, (at - self.stamp(at)) / SECOND)
        self.fair = self._fair()

    def spot(self, t: np.ndarray) -> np.ndarray:
        """ln of the last Kraken price at or before t."""
        return as_of(self.st, self.ln, t)

    def stamp(self, t: np.ndarray) -> np.ndarray:
        """When that price was traded."""
        return as_of(self.st, self.st, t)

    def last(self, series: np.ndarray, t: np.ndarray) -> np.ndarray:
        """Latest Kalshi value at or before t; NaN before the first print."""
        i = np.searchsorted(self.t, t, side="right") - 1
        return np.where(i >= 0, series[np.maximum(i, 0)], np.nan)

    def slot(self, t: np.ndarray) -> np.ndarray:
        """Grid point at or before t."""
        return np.clip(np.asarray(t) // (SECOND // 10), 0, len(self.grid) - 1).astype(int)

    def _fair(self) -> np.ndarray:
        spot = np.exp(self.spot((self.grid * SECOND).astype(np.int64)) + self.basis)
        ticks = np.exp(self.spot(np.arange(841, 901) * SECOND) + self.basis)  # one index value a second
        known = np.clip(np.floor(self.grid - 840), 0, 60).astype(int)
        total = np.append(0.0, np.cumsum(ticks))[known]  # only values stamped at or before the grid time
        expected = np.where(known > 0, (total + (60 - known) * spot) / 60, spot)
        z = np.log(expected / self.info.strike) / np.sqrt(self.blur + BASIS_SD**2)
        return c.student_cdf(z, NU)

    def slope(self, t: np.ndarray, mid: np.ndarray) -> np.ndarray:
        """Dollars the contract should gain per unit of ln spot, from its own price and the time left."""
        return norm.pdf(norm.ppf(np.clip(mid, 0.02, 0.98))) / np.sqrt(self.var[self.slot(t)])

    # -- trading ---------------------------------------------------------- #

    def next_order(self, buy: np.ndarray, t: np.ndarray) -> np.ndarray:
        """First taker order of the given side at or after t, -1 if there is none."""
        i = self.buys[np.searchsorted(self.t[self.buys[:-1]], t)]
        j = self.sells[np.searchsorted(self.t[self.sells[:-1]], t)]
        return np.where(buy, i, j)

    def trade(self, t: np.ndarray, d: np.ndarray, slope: np.ndarray, value: np.ndarray, age: np.ndarray, delay: float) -> dict[str, np.ndarray]:
        """Buy YES (d = +1) or NO (d = -1) at the first fill at or after t + delay.

        ``value`` is what a YES contract is worth according to what was known at t.  ``room`` is
        what it leaves at the fill, after the fee: an order with a price limit fills only if
        there is enough room.
        """
        want = t + int(delay * SECOND)
        i = self.next_order(d > 0, want)
        ok = (i >= 0) & (self.t[i] - want <= PATIENCE)
        i, t, d, slope, value, age, want = i[ok], t[ok], d[ok], slope[ok], value[ok], age[ok], want[ok]
        price = np.where(d > 0, self.best[i], 1 - self.best[i])
        fee = c.taker_fee(price)
        filled = self.t[i]
        out = {"sec": t / SECOND, "d": d, "pay": price, "fee": fee, "n": self.n_best[i], "wait": (filled - want) / SECOND, "age": age}
        out["room"] = np.where(d > 0, value, 1 - value) - price - fee
        won = np.where(d > 0, self.y, 1 - self.y)
        out["settled"] = won - price - fee
        for h in (10, 60):
            later = filled + h * SECOND
            j = self.next_order(d < 0, later)  # we sell to the next taker's counterparty
            open_ = (j >= 0) & (later < 900 * SECOND)
            got = np.where(open_, np.where(d > 0, self.best[j], 1 - self.best[j]), won)
            out[f"exit{h}"] = got - price - fee - np.where(open_, c.taker_fee(got), 0.0)
            mid = self.last(self.mid, later)
            mark = np.where(later < 900 * SECOND, np.where(d > 0, mid, 1 - mid), won)
            out[f"mark{h}"] = mark - price - fee
            out[f"on{h}"] = d * slope * (self.spot(np.minimum(later, 900 * SECOND)) - self.spot(t))  # spot kept going
        # most favourable reading of a tape without a book: the last traded quote still stood when we arrived
        quote = np.where(d > 0, self.last(self.ask, want), 1 - self.last(self.bid, want))
        mid = self.last(self.mid, want + 10 * SECOND)
        out["best10"] = np.where(want + 10 * SECOND < 900 * SECOND, np.where(d > 0, mid, 1 - mid), won) - quote - c.taker_fee(quote)
        return out


# --------------------------------------------------------------------------- #
# Measurements, one dictionary of tables per window
# --------------------------------------------------------------------------- #

STEP = 10_000  # 10 ms grid for the response function
RESPONSE_LAGS = np.array([-30000, -20000, -10000, -5000, -2000, -1000, -500, -250, -100, -50, -20, 0, 20, 50, 100, 150, 250, 500, 1000, 2000, 5000, 10000, 15000])


def response(w: Window) -> dict[str, np.ndarray]:
    """Kalshi's price change per unit of Kraken price change, by lag, on a 10 ms grid.

    Kalshi changes are divided by the contract's slope, so 1.0 means "as much as it should".
    Kraken changes are capped, or a single news window would decide the result.
    """
    g = np.arange(0, 840 * SECOND, STEP)
    mid = w.last(w.mid, g)
    use = (mid > 0.10) & (mid < 0.90)
    slope = w.slope(g, np.nan_to_num(mid, nan=0.5))
    dk = np.clip(np.nan_to_num(np.diff(mid)) / slope[:-1] * 1e4, -30, 30)
    dc = np.clip(np.diff(w.spot(g)) * 1e4, -CAP, CAP)
    both = use[:-1] & use[1:]
    x = np.where(both, dc, 0.0)
    n, k = len(x), int(np.abs(RESPONSE_LAGS).max() * 1000 / STEP)
    out = {}
    for name, target in (("kalshi", np.where(both, dk, 0.0)), ("kraken", dc)):
        full = fftconvolve(target, x[::-1])[n - 1 - k : n + k]
        cum = np.cumsum(full)
        at = RESPONSE_LAGS * 1000 // STEP + k
        out[name] = cum[at] - cum[at[0]]
        if name == "kalshi":
            fine = full[k - 50 : k + 101]  # -500 ms .. +1000 ms
    return {"lag": RESPONSE_LAGS, **out, "power": np.full(len(at), (x * x).sum())}, {"lag": np.arange(-500, 1001, 10), "kalshi": fine, "power": np.full(151, (x * x).sum())}


JUMP_BINS = np.arange(-300, 500, 10)  # ms, for counting orders
JUMP_ENDS = np.append(JUMP_BINS + 10, [1000, 2000, 5000, 10000])  # ms, for prices


def jumps(w: Window) -> dict[str, np.ndarray]:
    """Kalshi around Kraken jumps whose moment is known to a tenth of a second.

    Between 1 and 10 bp between two trades at most 0.1 s apart, after a second without a move.
    """
    before, since = np.append(w.ln[0], w.ln[:-1]), np.append(0, np.diff(w.st))
    size = (w.ln - before) * 1e4
    drift = (before - w.spot(w.st - SECOND)) * 1e4
    sharp = (np.abs(size) >= 1) & (np.abs(size) <= CAP) & (since <= SECOND // 10) & (np.abs(drift) < 0.5)
    at = np.flatnonzero(sharp & (w.st > 2 * SECOND) & (w.st < 840 * SECOND))
    mid = w.last(w.mid, w.st[at] - SECOND // 2)
    at, mid = at[(mid > 0.1) & (mid < 0.9)], mid[(mid > 0.1) & (mid < 0.9)]
    along, against, path, own = (np.zeros(len(JUMP_ENDS)) for _ in range(4))
    want = 0.0
    for j, m in zip(at, mid, strict=True):
        t, d = w.st[j], np.sign(size[j])
        a, b = np.searchsorted(w.t, [t + JUMP_BINS[0] * 1000, t + (JUMP_BINS[-1] + 10) * 1000])
        k = (w.t[a:b] - t - JUMP_BINS[0] * 1000) // 10_000
        np.add.at(along, k[w.yes[a:b] == (d > 0)], 1)
        np.add.at(against, k[w.yes[a:b] != (d > 0)], 1)
        ends = t + JUMP_ENDS * 1000 - 1
        slope = w.slope(np.array([t]), np.array([m]))[0]
        path += d * (w.last(w.mid, ends) - m)
        own += d * slope * (w.spot(ends) - before[j])
        want += slope * abs(size[j]) / 1e4
    return {"ms": JUMP_ENDS, "along": along, "against": against, "path": path, "own": own, "want": np.full(len(JUMP_ENDS), want), "events": np.full(len(JUMP_ENDS), len(at))}


def spaced(t: np.ndarray, hits: np.ndarray, gap: int = QUIET) -> np.ndarray:
    """Drop hits that follow a kept one by less than ``gap``."""
    keep, free = [], -np.inf
    for j in hits:
        if t[j] >= free:
            keep.append(j)
            free = t[j] + gap
    return np.asarray(keep, dtype=int)


def moves(w: Window) -> tuple[list[dict], list[dict]]:
    """Event study and trades after Kraken moves, and after moves Kalshi has not followed yet."""
    paths, trades = [], []
    t = w.st
    inside = (t >= 5 * SECOND) & (t < 840 * SECOND)
    for span in SPANS:
        back = w.stamp(t - int(span * SECOND))  # the trade the move starts from
        age = (t - back) / SECOND - span
        start, now = w.last(w.mid, back), w.last(w.mid, t)
        move = w.ln - w.spot(back)
        slope = w.slope(t, np.nan_to_num(start, nan=0.5))
        live = inside & (start > 0.10) & (start < 0.90)
        rules = [("move", s, live & (np.abs(move) * 1e4 >= s), np.sign(move)) for s in SIZES]
        if span == 1.0:
            behind = slope * move - (now - start)
            rules += [("gap", g, live & (behind * np.sign(move) * 100 >= g), np.sign(move)) for g in GAPS]
        for rule, size, hit, d in rules:
            at = spaced(t, np.flatnonzero(hit))
            if not len(at):
                continue
            tt, dd, sl = t[at], d[at], slope[at]
            e = {"rule": rule, "span": span, "size": size, "sec": tt / SECOND, "want": sl * np.abs(move[at]), "age": age[at]}
            ask0, bid0 = w.last(w.ask, back[at]), w.last(w.bid, back[at])
            for h in LAGS:
                u = tt + int(h * SECOND)
                e[f"k{h}"] = dd * (w.last(w.mid, u) - start[at])
                ask, bid = w.last(w.ask, u) - ask0, w.last(w.bid, u) - bid0
                e[f"m{h}"] = dd * (ask + bid) / 2
                e[f"f{h}"] = np.where(dd > 0, ask, -bid)  # the side the move runs into: ask on the way up
                e[f"c{h}"] = dd * sl * (w.spot(u) - w.spot(back[at]))
            paths.append(e)
            value = np.clip(start[at] + sl * move[at], 0.01, 0.99)  # price before the move plus the fair move
            for delay in DELAYS:
                trades.append({"rule": rule, "span": span, "size": size, "delay": delay, **w.trade(tt, dd, sl, value, age[at], delay)})
            for lead in AHEAD if (rule, span, size) in MAIN and rule == "move" else ():
                trades.append({"rule": "ahead move", "span": span, "size": size, "delay": -lead, **w.trade(tt, dd, sl, value, age[at], -lead)})
    return paths, trades


REVERSE = ((0.25, 0.25), (0.25, 1.0), (1.0, 1.0), (1.0, 5.0), (5.0, 5.0), (5.0, 30.0))


def reverse(w: Window) -> tuple[list[dict], list[dict]]:
    """Moments for regressing Kraken's next move on Kalshi's last move and flow, given Kraken's own.

    Only at moments when Kraken has just traded: otherwise Kalshi would "predict" that Kraken's old
    last price is about to be replaced.  Second part: large Kalshi orders while Kraken trades but
    does not move.
    """
    g = w.st[(w.st >= 30 * SECOND) & (w.st < 840 * SECOND)]
    signed = np.append(0.0, np.cumsum(np.where(w.yes, 1.0, -1.0) * w.paid))
    own = np.append(0.0, np.cumsum(w.sflow))
    moments = []
    for back, ahead in REVERSE:
        t = g[spaced(g, np.arange(len(g)), int(back * SECOND))]
        t0, t1 = t - int(back * SECOND), t + int(ahead * SECOND)
        m0, m1 = w.last(w.mid, t0), w.last(w.mid, t)
        ok = (m0 > 0.1) & (m0 < 0.9) & (m1 > 0.05) & (m1 < 0.95)
        t, t0, t1, m0, m1 = t[ok], t0[ok], t1[ok], m0[ok], m1[ok]
        x = np.column_stack(
            [
                np.clip((w.spot(t) - w.spot(t0)) * 1e4, -2 * CAP, 2 * CAP),
                np.clip((m1 - m0) / w.slope(t, m0) * 1e4, -30, 30),
                (signed[np.searchsorted(w.t, t, side="right")] - signed[np.searchsorted(w.t, t0, side="right")]) / 1e3,
                (own[np.searchsorted(w.st, t, side="right")] - own[np.searchsorted(w.st, t0, side="right")]) / 1e5,
            ]
        )
        y = np.clip((w.spot(t1) - w.spot(t)) * 1e4, -2 * CAP, 2 * CAP)
        moments.append({"back": back, "ahead": ahead, "rows": len(t), "xx": (x.T @ x).ravel().tolist(), "xy": (x.T @ y).tolist(), "yy": float(y @ y)})
    size = w.paid
    stake = np.minimum(w.best, 1 - w.best) * w.n
    events = []
    for floor in (100, 1000):
        still = (np.abs(w.spot(w.t) - w.spot(w.t - SECOND)) * 1e4 < 0.3) & (w.t - w.stamp(w.t) <= SECOND)
        prior = w.last(w.mid, w.t - 1)
        hit = still & (stake >= floor) & (prior > 0.1) & (prior < 0.9) & (w.t > 5 * SECOND) & (w.t < 840 * SECOND)
        at = spaced(w.t, np.flatnonzero(hit))
        if len(at):
            d = np.where(w.yes[at], 1.0, -1.0)
            e = {"floor": floor, "sec": w.t[at] / SECOND, "dollars": size[at]}
            for h in (0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60):
                e[f"c{h}"] = d * (w.spot(w.t[at] + int(h * SECOND)) - w.spot(w.t[at])) * 1e4
                e[f"k{h}"] = d * (w.last(w.mid, w.t[at] + int(h * SECOND)) - prior[at]) * 100
            events.append(e)
    return moments, events


def edges(w: Window) -> tuple[list[dict], list[dict]]:
    """Quality of prices in the first and last two minutes, and trading them against fair value."""
    rows, trades = [], []
    won = np.where(w.yes, w.y, 1 - w.y) * w.n
    fee = c.taker_fee(w.paid / w.n) * w.n
    for a, b in [*zip(EARLY[:-1], EARLY[1:], strict=True), *zip(LATE[:-1], LATE[1:], strict=True)]:
        k = (w.t >= a * SECOND) & (w.t < b * SECOND)
        g = np.arange(a, b) * SECOND + SECOND // 2
        mid, fair = w.last(w.mid, g), w.fair[w.slot(g)]
        ok = np.isfinite(mid)
        if not k.any() or not ok.any():
            continue
        later = np.minimum(w.t[k] + 60 * SECOND, 900 * SECOND - 1)
        mark = np.where(w.yes[k], w.last(w.mid, later), 1 - w.last(w.mid, later)) * w.n[k]
        rows.append(
            {
                "from": a, "to": b, "contracts": w.n[k].sum(), "paid": w.paid[k].sum(), "won": won[k].sum(), "fee": fee[k].sum(), "mark": mark.sum(), "orders": k.sum(),
                "mid": mid[ok].mean(), "fair": fair[ok].mean(), "gap": np.abs(mid - fair)[ok].mean(), "bias": (mid - fair)[ok].mean(),
                "brier_mid": ((mid - w.y) ** 2)[ok].mean(), "brier_fair": ((fair - w.y) ** 2)[ok].mean(), "mid_end": mid[ok][-1], "fair_end": fair[ok][-1], "mid_first": mid[ok][0], "fair_first": fair[ok][0],
            }
        )  # fmt: skip
    g = (w.grid * SECOND).astype(np.int64)
    ask, bid = w.last(w.ask, g), w.last(w.bid, g)
    with np.errstate(invalid="ignore"):
        up, down = w.fair - ask - c.taker_fee(ask), bid - w.fair - c.taker_fee(bid)
    for name, regions in (("early", EARLY_RULE), ("late", LATE_RULE)):
        for a, b in regions:
            where = (w.grid >= a) & (w.grid < b)
            for edge in EDGES:
                hit = np.flatnonzero(where & (np.fmax(up, down) > edge))
                if not len(hit):
                    continue
                j = hit[:1]
                d = np.where(np.nan_to_num(up[j], nan=-9) >= np.nan_to_num(down[j], nan=-9), 1.0, -1.0)
                mid = np.where(d > 0, ask[j], bid[j])
                for delay in DELAYS:
                    trades.append({"rule": name, "span": float(a), "size": edge * 100, "delay": delay, **w.trade(g[j], d, w.slope(g[j], mid), w.fair[j], (g[j] - w.stamp(g[j])) / SECOND, delay)})
    for delay in DELAYS:  # both sides at the open, for the previous-window rules
        for d in (1.0, -1.0):
            trades.append({"rule": "open", "span": 0.0, "size": d, "delay": delay, **w.trade(np.zeros(1, dtype=np.int64), np.array([d]), np.zeros(1), w.fair[:1], np.zeros(1), delay)})
    return rows, trades


OPENING = (0.5, 1, 2, 3, 5, 10, 15, 30, 60, 120)


def opening(w: Window) -> dict[str, float]:
    """Contracts traded, spread, mid and fair value in the first seconds."""
    out = {"first": w.t[0] / SECOND, "size": w.n[0]}
    for h in OPENING:
        at = np.array([int(h * SECOND)])
        out |= {f"n{h:g}": w.n[w.t <= at[0]].sum(), f"ask{h:g}": w.last(w.ask, at)[0], f"bid{h:g}": w.last(w.bid, at)[0], f"mid{h:g}": w.last(w.mid, at)[0], f"fair{h:g}": w.fair[w.slot(at)][0]}
    return out


def clocks(w: Window) -> dict[str, np.ndarray]:
    """Arrivals around whole minutes on each exchange's own clock, 10 ms bins from -500 to +500 ms."""
    out = {"ms": np.arange(-500, 500, 10)}
    for name, t in (("kalshi", w.t), ("kraken", w.st)):
        r = (t[(t > SECOND) & (t < 899 * SECOND)] + SECOND // 2) % (60 * SECOND)
        out[name] = np.bincount(r[r < SECOND] // 10_000, minlength=100)
    return out


def measure(ctx: Context, ticker: str, kalshi: pd.DataFrame, kraken: pd.DataFrame) -> dict[str, pd.DataFrame]:
    w = Window(ctx, ticker, kalshi, kraken)
    coarse, fine = response(w)
    paths, trades = moves(w)
    moments, whales = reverse(w)
    quality, more = edges(w)
    near = np.exp(w.spot(np.arange(841, 901) * SECOND)).mean()
    size = {"contracts": w.n.sum(), "paid": w.paid.sum(), "orders": len(w.t), "kraken": ((w.st >= 0) & (w.st < 900 * SECOND)).sum(), "age": (w.grid - w.stamp((w.grid * SECOND).astype(np.int64)) / SECOND).mean(), "basis": w.basis * 1e4, "basis_close": np.log(w.info.expiration_value / near) * 1e4}
    tables = {
        "windows": pd.DataFrame([size]),
        "response": pd.DataFrame(coarse),
        "fine": pd.DataFrame(fine),
        "jumps": pd.DataFrame(jumps(w)),
        "clocks": pd.DataFrame(clocks(w)),
        "paths": pd.concat([pd.DataFrame(x) for x in paths], ignore_index=True) if paths else pd.DataFrame(),
        "trades": pd.concat([pd.DataFrame(x) for x in trades + more], ignore_index=True),
        "moments": pd.DataFrame(moments),
        "whales": pd.concat([pd.DataFrame(x) for x in whales], ignore_index=True) if whales else pd.DataFrame(),
        "quality": pd.DataFrame(quality),
        "openings": pd.DataFrame([opening(w)]),
    }
    return {k: v.assign(ticker=ticker) for k, v in tables.items() if len(v)}


TABLES = ("response", "fine", "jumps", "clocks", "paths", "trades", "moments", "whales", "quality", "openings", "windows")


def batches() -> list[str]:
    """Finished batches: "windows" is written last, so an interrupted run leaves nothing behind that counts."""
    return sorted(f.stem.split("-")[1] for f in (CACHE / f"v{VERSION}").glob("windows-*.parquet"))


def load(name: str) -> pd.DataFrame:
    files = [CACHE / f"v{VERSION}" / f"{name}-{b}.parquet" for b in batches()]
    return pd.concat([pd.read_parquet(f) for f in files if f.exists()], ignore_index=True)


def save(name: str, batch: str, f: pd.DataFrame) -> None:
    small = f.select_dtypes("float64").columns.difference(["span", "size", "delay", "back", "ahead"])  # keys stay exact
    f[small] = f[small].astype("float32")
    f.to_parquet(CACHE / f"v{VERSION}" / f"{name}-{batch}.parquet", index=False)


def update_cache(ctx: Context, rebuild: bool) -> None:
    """Measure the windows that are not cached yet."""
    if rebuild:
        shutil.rmtree(CACHE / f"v{VERSION}", ignore_errors=True)
    (CACHE / f"v{VERSION}").mkdir(parents=True, exist_ok=True)
    done = set(load("windows")["ticker"]) if batches() else set()
    new = (set(matched()) & set(ctx.markets.index)) - done
    if new:
        spot = {k: g for f in read_parts(SPOT, new, ["price", "size", "taker_buy"]) for k, g in f.groupby("ticker")}
        for part in read_parts("kalshi/tapes/full", new, ["yes_mills", "count", "taker_yes"]):
            found = [measure(ctx, k, g, spot.pop(k)) for k, g in part.groupby("ticker") if k in spot]
            if not found:
                continue
            batch = str(time.time_ns())
            for name in TABLES:
                save(name, batch, pd.concat([x[name] for x in found if name in x], ignore_index=True))


# --------------------------------------------------------------------------- #
# Report
# --------------------------------------------------------------------------- #


def ratio(num: pd.Series, den: pd.Series, cluster: pd.Series) -> tuple[float, float]:
    """Sum over sum with a cluster-robust standard error."""
    r = num.sum() / den.sum()
    e = (num - r * den).groupby(cluster.to_numpy()).sum().to_numpy()
    return r, np.sqrt((e**2).sum() * len(e) / max(len(e) - 1, 1)) / abs(den.sum())


def cents(x: pd.Series, day: pd.Series, scale: float = 100) -> str:
    s = c.clustered(x.to_numpy(float), day.to_numpy())
    return f"{scale * s['mean']:+.2f} ±{1.96 * scale * s['se']:.2f}" if s["days"] > 1 else "-"


def t_of(x: pd.Series, day: pd.Series) -> float:
    return c.clustered(x.to_numpy(float), day.to_numpy())["t"]


def slope_of(x: pd.Series, y: pd.Series, day: pd.Series) -> str:
    """Slope of y on x (with an intercept) and its 95% margin with day clusters."""
    a = np.column_stack([np.ones(len(x)), x.to_numpy(float)])
    inv = np.linalg.inv(a.T @ a)
    b = inv @ a.T @ y.to_numpy(float)
    score = pd.DataFrame(a * (y.to_numpy(float) - a @ b)[:, None]).groupby(day.to_numpy()).sum().to_numpy()
    se = np.sqrt((inv @ (score.T @ score) @ inv)[1, 1] * len(score) / max(len(score) - 1, 1))
    return f"{b[1]:+.2f} ±{1.96 * se:.2f}"


def show(title: str, frame: pd.DataFrame, note: str = "") -> None:
    print(f"\n== {title}")
    if note:
        print(note)
    print(frame.to_string(index=False))


def crossing(m: pd.Series) -> str:
    """Delay at which a falling result reaches zero, linear between the measured delays."""
    x, y = m.index.to_numpy(float), m.to_numpy(float)
    below = np.flatnonzero(y <= 0)
    if not len(below):
        return f"after {x[-1]:g} s"
    j = below[0]
    return "never above 0" if j == 0 else f"{1000 * (x[j - 1] + (x[j] - x[j - 1]) * y[j - 1] / (y[j - 1] - y[j])):.0f} ms"


def label(rule: str, span: float, size: float) -> str:
    fresh = ", fresh" if rule.startswith("fresh") else ""
    if rule.endswith("move"):
        return f">={size:g} bp in {span:g} s{fresh}"
    if rule.endswith("gap"):
        return f"Kalshi {size:g}c behind{fresh}"
    return f"{span:g}s, edge >{size:g}c"


def with_fresh(f: pd.DataFrame) -> pd.DataFrame:
    """Add the main signals again, limited to moves that start from a recent Kraken trade."""
    main = pd.MultiIndex.from_frame(f[["rule", "span", "size"]]).isin(MAIN)
    g = f[main & (f["age"] <= FRESH)]
    return pd.concat([f, g.assign(rule="fresh " + g["rule"])], ignore_index=True)


class Report:
    def __init__(self, ctx: Context) -> None:
        self.markets, self.ctx, self.tried = ctx.markets, ctx, {}
        done, windows = set(load("windows")["ticker"]), matched()
        self.info = self.markets.loc[[t for t in windows if t in done], ["day", "late_half", "close_time", "y", "o", "prev", "sd_window"]].copy()
        self.info["place"] = [windows[t] for t in self.info.index]
        self.info["unseen"] = self.info["place"] >= EXPLORED
        self.n = len(self.info)
        self.trades = with_fresh(self.get("trades"))

    def get(self, name: str) -> pd.DataFrame:
        f = load(name)
        return f.merge(self.info, left_on="ticker", right_index=True)

    # 0 ------------------------------------------------------------------- #
    def sample(self) -> None:
        w = self.get("windows")
        rows = []
        for name, g in (("all", w), ("Apr-Aug", w[~w["late_half"]]), ("Sep-Dec", w[w["late_half"]])):
            off = g["basis_close"] - g["basis"]
            rows.append(
                {
                    "period": name, "windows": len(g), "days": g["day"].nunique(), "Kalshi orders/window": f"{g['orders'].mean():,.0f}", "contracts/window": f"{g['contracts'].mean():,.0f}",
                    "Kraken instants/minute": f"{g['kraken'].mean() / 15:.0f}", "age of its last trade, mean s": f"{g['age'].mean():.1f}",
                    "index minus Kraken bp, median": f"{g['basis_close'].median():.2f}", "left after correction bp (robust sd)": f"{1.4826 * (off - off.median()).abs().median():.2f}",
                }
            )  # fmt: skip
        show("0  sample", pd.DataFrame(rows))
        d = pd.read_parquet(c.STUDY / "m15_dev.parquet", columns=["k", "o", "x", "spot", "settle", "var", "close_time", "stale", "oos"])
        d = d[d["oos"] & ~d["stale"] & d["settle"].notna() & d["k"].isin([1, 4, 5, 10, 13, 14]) & (d["close_time"] > pd.Timestamp("2026-04-01T00:00:00Z"))]
        d["month"], move = d["close_time"].dt.strftime("%m %b"), np.log(d["settle"] / d["spot"]) ** 2
        rows = []
        for name, var in (("shared", d["var"]), ("repaired", self.ctx.vol.settlement_variance((d["o"] + d["k"]).to_numpy(), d["x"].to_numpy()))):
            f = (move / var).groupby([d["k"], d["month"]]).mean().unstack().round(2)
            rows.append(f.rename_axis("minute", axis=0).reset_index().assign(forecast=name))
        f = pd.concat(rows)
        show("0b  is the volatility forecast right?  squared move to settlement over the forecast variance, mean", f[["forecast", *f.columns.drop("forecast")]], "1 is right, below 1 means the forecast was too high, above 1 too low; Bitstamp minutes, every development window")

    # 1 ------------------------------------------------------------------- #
    def lead_lag(self) -> None:
        r = self.get("response")
        rows = []
        for lag in RESPONSE_LAGS:
            row = {"ms after the Kraken print": lag}
            for name, g in (("all", r), ("Apr-Aug", r[~r["late_half"]]), ("Sep-Dec", r[r["late_half"]])):
                at, end = g[g["lag"] == lag], g[g["lag"] == RESPONSE_LAGS[-1]]
                share, se = ratio(at["kalshi"].reset_index(drop=True), end["kalshi"].reset_index(drop=True), end["day"])
                row[f"Kalshi done, {name}"] = f"{100 * share:.0f}% ±{196 * se:.0f}"
            at, end = r[r["lag"] == lag], r[r["lag"] == RESPONSE_LAGS[-1]]
            row["cents per fair cent"] = f"{at['kalshi'].sum() / at['power'].sum():.2f}"
            row["Kraken itself"] = f"{at['kraken'].sum() / at['power'].sum():.2f}"
            rows.append(row)
        show("1a  every Kraken price change: how much of Kalshi's response has happened", pd.DataFrame(rows), "100% = the response from 30 s before to 15 s after the print; contracts at 10-90c, minutes 0-14")

        f = self.get("fine")
        f["month"] = f["close_time"].dt.strftime("%Y-%m")
        rows = []
        for month, g in f.groupby("month"):
            a = g.groupby("lag")["kalshi"].sum() / g["power"].groupby(g["lag"]).sum()
            smooth = a.rolling(3, center=True).mean()
            near = a[(a.index >= -200) & (a.index <= 500)].cumsum()
            rows.append({"month": month, "windows": g["ticker"].nunique(), "strongest response at ms": int(smooth.idxmax()), "half of the response within -200..500 ms done by ms": int((near / near.iloc[-1] >= 0.5).idxmax())})
        show("1b  timing of the response by month (a clock offset would shift it)", pd.DataFrame(rows))

        p = with_fresh(self.get("paths"))
        p = p.assign(**{f"b{h}": 2 * p[f"m{h}"] - p[f"f{h}"] for h in LAGS})
        for kind, name in (("k", "Kalshi, last order moved half a tick"), ("m", "Kalshi, mean of last buy and last sell"), ("f", "Kalshi, last order in the direction of the move (what a follower pays)"), ("b", "Kalshi, last order against the move"), ("c", "Kraken itself, in the same units")):
            rows = []
            for (rule, span, size), g in p.groupby(["rule", "span", "size"]):
                rows.append({"event": label(rule, span, size), "events": len(g), "per window": f"{len(g) / self.n:.2f}", "fair move c": f"{100 * g['want'].mean():.1f}", **{f"{h:g}s": f"{g[f'{kind}{h}'].sum() / g['want'].sum():.2f}" for h in LAGS}})
            show(f"1c  path around the moment t the move is complete, as a share of the fair move: {name}", pd.DataFrame(rows))
        rows = []
        for key in (("move", 1.0, 1), *MAIN[:5], *((f"fresh {r}", a, b) for r, a, b in MAIN[:5])):
            g = p[(p["rule"] == key[0]) & (p["span"] == key[1]) & (p["size"] == key[2])]
            if len(g) < 5:
                continue
            row = {"event": label(*key)}
            for h in (0, 0.05, 0.1, 0.25, 0.5, 1, 2, 5):
                share, se = ratio(g[f"k{h}"], g["k10"], g["day"])
                row[f"{h:g}s"] = f"{100 * share:.0f}% ±{196 * se:.0f}"
            rows.append(row)
        show("1d  share of Kalshi's own 10-second adjustment that is already done", pd.DataFrame(rows))

    def clocks(self) -> None:
        g = self.get("clocks")
        g = g.groupby(g["ms"] // 50 * 50)[["kalshi", "kraken"]].sum()
        count, g = g, g / g[g.index < 0].mean()
        rows = pd.DataFrame({"ms": g.index, "Kalshi": g["kalshi"].round(2), "Kraken": g["kraken"].round(2), "Kraken trades": count["kraken"]})
        show("1e  arrivals around whole minutes on each exchange's own clock, 50 ms bins (1.00 = the half second before)", rows[(rows["ms"] >= -150) & (rows["ms"] < 400)].T.reset_index().rename(columns=str))
        raw = self.get("jumps")
        sums = {name: g.groupby("ms")[["along", "against", "path", "own", "want", "events"]].sum() for name, g in (("all", raw), ("Apr-Aug", raw[~raw["late_half"]]), ("Sep-Dec", raw[raw["late_half"]]))}
        j = sums["all"]
        n = j["events"].iloc[0]
        out = pd.DataFrame({"until ms": j.index, "orders along": (j["along"] / n).round(3), "orders against": (j["against"] / n).round(3), "Kraken": (j["own"] / j["want"]).round(2), "Kalshi, share of the fair move": (j["path"] / j["want"]).round(2)})
        for name, x in sums.items():
            out[f"share of its move by 10 s, {name}"] = (x["path"] / x.loc[10000, "path"]).round(2)
        out["still to come by 10 s, c"] = (100 * (j.loc[10000, "path"] - j["path"]) / n).round(2)
        out.loc[out["until ms"] >= 1000, ["orders along", "orders against"]] = np.nan
        out = out[((out["until ms"] >= -200) & (out["until ms"] <= 100)) | out["until ms"].isin([150, 200, 250, 300, 400, 500]) | (out["until ms"] >= 1000)]
        note = f"a jump = 1 to {CAP:g} bp between two trades at most 0.1 s apart, after a second without a move; worth {100 * j['want'].iloc[0] / n:.1f}c on average; orders are Kalshi taker orders per 10 ms, in the 10 ms before the time shown"
        show(f"1f  Kalshi around {int(n):,} Kraken jumps whose moment is known to a tenth of a second ({int(sums['Apr-Aug']['events'].iloc[0])} Apr-Aug, {int(sums['Sep-Dec']['events'].iloc[0])} Sep-Dec)", out.fillna("-"), note)

    # 2 ------------------------------------------------------------------- #
    def pick(self, key: tuple, delay: float | None = None) -> pd.DataFrame:
        t = self.trades
        k = (t["rule"] == key[0]) & (t["span"] == key[1]) & (t["size"] == key[2])
        return t[k & (t["delay"] == delay)] if delay is not None else t[k]

    def grid(self, title: str, keys: list, column: str, note: str = "") -> None:
        rows = []
        for key in keys:
            g = self.pick(key)
            if g.empty:
                continue
            rows.append({"signal": label(*key), "trades": int(g[g["delay"] == 0]["pay"].size), **{f"{d:g}s": cents(x[column], x["day"]) for d, x in g[g[column].notna()].groupby("delay")}})
        show(title, pd.DataFrame(rows), note)

    def money(self) -> None:
        keys = [("move", span, size) for span in SPANS for size in SIZES] + [("gap", 1.0, g) for g in GAPS] + [(f"fresh {r}", a, b) for r, a, b in MAIN]
        note = "cents per contract after the entry fee, one contract per signal, ± is the 95% margin with day clusters"
        self.grid("2a  follow the Kraken move, valued at Kalshi's mid 10 s after the fill, by delay", keys, "mark10", note)
        self.grid("2f  the same if the last traded quote had still been there when the order arrived", keys, "best10", "most favourable reading: a tape shows no quote that moved without a trade")
        self.grid("2b  the same, valued at the mid 60 s after the fill", keys, "mark60", note)
        self.grid("2c  the same, held to settlement", keys, "settled", note)
        self.grid("2d  the same, sold to the next buyer 10 s later (two fees)", keys, "exit10", note)
        self.grid("2e  the same, sold 60 s later (two fees)", keys, "exit60", note)

        rows = []
        for _, span, size in MAIN[:5]:
            g = pd.concat([self.pick(("ahead move", span, size)), self.pick(("move", span, size), 0.0)])
            rows.append({"signal": label("move", span, size), "trades": int((g["delay"] == 0).sum()), **{f"{d:+g}s" if d else "0s": cents(x["mark10"], x["day"]) for d, x in g.groupby("delay")}})
        show("2g  hindsight: the same trade placed before Kraken printed the move, valued 10 s after the fill, after the fee", pd.DataFrame(rows), "nobody could do this with Kraken's tape; it shows how far ahead of the tape one would have to be")

        rows = []
        for key in MAIN:
            for delay in (0.0, 0.05, 0.1, 0.25, 0.5, 1.0, 3.0):
                g = self.pick(key, delay)
                if len(g) < 5:
                    continue
                gross = g["mark10"] + g["fee"]
                rows.append({"signal": label(*key), "delay": f"{delay:g}s", "n": len(g), "gross at +10 s": cents(gross, g["day"]), "price was stale": cents(gross - g["on10"], g["day"]), "spot kept going": cents(g["on10"], g["day"]), "fee": f"{100 * g['fee'].mean():.2f}", "stale minus fee": cents(gross - g["on10"] - g["fee"], g["day"]), "spot kept going, 60 s": cents(g["on60"], g["day"])})
        show("2h  where the money comes from (cents)", pd.DataFrame(rows), "gross = mid 10 s after the fill minus the price paid; 'spot kept going' = Kraken's move after t times the contract's slope")

        rows = []
        for key in MAIN:
            g = self.pick(key, 0.1)
            for name, x in (("Apr-Aug", g[~g["late_half"]]), ("Sep-Dec", g[g["late_half"]])):
                if len(x) > 4:
                    rows.append({"signal": label(*key), "period": name, "signals": len(self.pick(key, 0.0)[self.pick(key, 0.0)["late_half"] == (name == "Sep-Dec")]), "fills": len(x), "median wait ms": f"{1000 * x['wait'].median():.0f}", "90% within ms": f"{1000 * x['wait'].quantile(0.9):.0f}", "median price c": f"{100 * x['pay'].median():.0f}", "median size at best price": f"{x['n'].median():.0f}", "mean size": f"{x['n'].mean():.0f}"})
        show("2i  how long after decision + 0.1 s the next taker order in our direction prints", pd.DataFrame(rows))

        rows = []
        for key in MAIN[:4]:
            for delay in (0.05, 0.25, 1.0, 3.0):
                g = self.pick(key, delay)
                left = pd.cut(15 - g["sec"] / 60, [0, 2, 5, 10, 15.1], labels=["1-2", "2-5", "5-10", "10-15"])
                rows.append({"signal": label(*key), "delay": f"{delay:g}s", **{f"{k} min left": f"{cents(x['mark10'], x['day'])} (n {len(x)})" for k, x in g.groupby(left, observed=False)}})
        show("2j  by minutes left, valued 10 s after the fill, after the fee", pd.DataFrame(rows))

        rows = []
        for key in MAIN:
            for delay in (0.0, 0.05, 0.1, 0.25, 0.5, 3.0):
                g = self.pick(key, delay)
                a, b, f = g[~g["late_half"]], g[g["late_half"]], g[g["unseen"]]
                rows.append({"signal": label(*key), "delay": f"{delay:g}s", "all": cents(g["mark10"], g["day"]), "t": f"{t_of(g['mark10'], g['day']):.1f}", "Apr-Aug": cents(a["mark10"], a["day"]) if len(a) > 2 else "-", "Sep-Dec": cents(b["mark10"], b["day"]) if len(b) > 2 else "-", "windows not used for exploring": cents(f["mark10"], f["day"]) if len(f) > 2 else "-", "n": f"{len(a)}+{len(b)}"})
        show("2k  both halves, valued 10 s after the fill, after the fee", pd.DataFrame(rows))

        rows = []
        windows = {"all": self.n, "Sep-Dec": int(self.info["late_half"].sum())}
        for key in MAIN:
            for delay in (0.05, 0.1, 0.25):
                g = self.pick(key, delay)
                row = {"signal": label(*key), "delay": f"{delay:g}s"}
                for name, x in (("all", g), ("Sep-Dec", g[g["late_half"]])):
                    if len(x) < 3:
                        continue
                    r, se = ratio(x["mark10"] * x["n"], x["n"], x["ticker"])
                    day = 96 / windows[name]
                    row |= {f"{name}: fills/day": f"{len(x) * day:.0f}", "median size " + name: f"{x['n'].median():.0f}", f"contracts/day {name}": f"{x['n'].sum() * day:,.0f}", f"stake $/day {name}": f"{(x['n'] * x['pay']).sum() * day:,.0f}", f"net c, size-weighted {name}": f"{100 * r:+.2f} ±{196 * se:.2f}", f"net $/day {name}": f"{(x['n'] * x['mark10']).sum() * day:+,.0f}"}
                rows.append(row)
        show("2l  what was on offer: contracts at the best price of the first order we replace, scaled to 96 windows a day", pd.DataFrame(rows), "valued 10 s after the fill, after the fee, if every one of these fills had been ours")

    def limited(self) -> None:
        """The same rules with a price limit: no fill unless at least LIMIT is left after the fee."""
        rows = []
        late = [(name, float(a), 3.0) for name, regions in (("early", EARLY_RULE), ("late", LATE_RULE)) for a, _ in regions]
        for key in [("move", 0.25, 2), *MAIN, *late]:
            for delay in (0.05, 0.1, 0.25, 0.5, 1.0, 3.0) if key[0] in ("move", "gap") else (0.1, 1.0, 3.0):
                g = self.pick(key, delay)
                x = g[g["room"] >= LIMIT]
                if len(x) < 10:
                    continue
                a, b, f = x[~x["late_half"]], x[x["late_half"]], x[x["place"] >= EXPLORED_LIMIT]
                r, se = ratio(x["mark10"] * x["n"], x["n"], x["ticker"])
                rows.append(
                    {
                        "signal": f"{key[0]} {label(*key)}", "delay": f"{delay:g}s", "signals": len(g), "filled": len(x), "room c": f"{100 * x['room'].mean():.1f}",
                        "+10 s": cents(x["mark10"], x["day"]), "t": f"{t_of(x['mark10'], x['day']):.1f}", "+10 s Apr-Aug": cents(a["mark10"], a["day"]) if len(a) > 2 else "-", "+10 s Sep-Dec": cents(b["mark10"], b["day"]) if len(b) > 2 else "-",
                        "+10 s by size": f"{100 * r:+.2f} ±{196 * se:.2f}", "+60 s": cents(x["mark60"], x["day"]), "+60 s, later windows": f"{cents(f['mark60'], f['day'])} (n {len(f)})" if len(f) > 2 else "-", "settled": cents(x["settled"], x["day"]), "contracts/day": f"{96 * x['n'].sum() / self.n:,.0f}",
                    }
                )  # fmt: skip
        self.tried["2m price limit"] = len(rows)
        show(f"2m  with a price limit: filled only if {100 * LIMIT:g}c is left after the fee, against the value known at t", pd.DataFrame(rows), "cents per filled contract after the entry fee; 'later windows' arrived after this rule was first looked at")

    def minutes(self) -> None:
        """The slow version on the quote panel: far more windows, whole minutes instead of seconds."""
        d = pd.read_parquet(c.STUDY / "m15_dev.parquet", columns=["ticker", "k", "o", "x", "y", "day", "bid", "ask", "z", "var", "stale", "spot"])
        d = d[(d["bid"] > 0) & (d["ask"] < 1) & ~d["stale"]].sort_values(["ticker", "k"])
        d["mid"], d["p_model"] = (d["bid"] + d["ask"]) / 2, self.model(d)
        g = d.groupby("ticker")
        before, after = g["k"].shift(1) == d["k"] - 1, g["k"].shift(-1) == d["k"] + 1
        d["was"], d["model_was"], d["next"] = g["mid"].shift(1).where(before), g["p_model"].shift(1).where(before), g["mid"].shift(-1).where(after)
        d["bp"] = 1e4 * np.log(d["spot"] / g["spot"].shift(1))
        d = d[d["was"].between(0.1, 0.9) & d["next"].notna()]
        s = np.sign(d["bp"])
        d["moved"], d["fair"], d["after"] = s * (d["mid"] - d["was"]), s * (d["p_model"] - d["model_was"]), s * (d["next"] - d["mid"])
        d["net"] = np.where(s > 0, c.buy_yes(d["y"], d["ask"]), c.buy_no(d["y"], d["bid"]))
        rows = []
        for size in (5, 10, 20):
            for name, k in (("all", d["fair"] > -9), ("Kalshi more than 2c behind", d["fair"] - d["moved"] > 0.02), ("more than 4c behind", d["fair"] - d["moved"] > 0.04)):
                x = d[k & (d["bp"].abs() >= size)]
                rows.append({"spot move in the minute": f">={size} bp", "Kalshi at the end of the minute": name, "n": len(x), "Kalshi moved c": cents(x["moved"], x["day"]), "model moved c": cents(x["fair"], x["day"]), "Kalshi in the next minute c": cents(x["after"], x["day"]), "buy with the move, hold: net c": cents(x["net"], x["day"]), "t": f"{t_of(x['net'], x['day']):.1f}"})
        self.tried["2n whole minutes"] = len(rows)
        show("2n  the slow version: after a large spot minute, at the quotes of 3 September to 5 December", pd.DataFrame(rows), f"{d['ticker'].nunique():,} windows, minutes 1-14; bought at the ask that stood at the end of the minute, no delay")

    # 3 ------------------------------------------------------------------- #
    def reverse(self) -> None:
        m = self.get("moments")
        names = ["Kraken move", "Kalshi move", "Kalshi flow $1k", "Kraken flow $100k"]
        rows = []
        for (back, ahead), g in m.groupby(["back", "ahead"]):
            xx = np.stack([np.asarray(v, dtype=float).reshape(4, 4) for v in g["xx"]])
            xy = np.stack([np.asarray(v, dtype=float) for v in g["xy"]])
            for cols in ([0], [0, 1], [0, 1, 2, 3]):
                a = xx[:, cols][:, :, cols].sum(axis=0)
                b = np.linalg.solve(a, xy[:, cols].sum(axis=0))
                score = pd.DataFrame(xy[:, cols] - np.einsum("ijk,k->ij", xx[:, cols][:, :, cols], b)).groupby(g["day"].to_numpy()).sum().to_numpy()
                inv = np.linalg.inv(a)
                se = np.sqrt(np.diag(inv @ (score.T @ score) @ inv) * len(score) / max(len(score) - 1, 1))
                rows.append({"known: last s": back, "predict: next s": ahead, "R2 %": f"{100 * b @ xy[:, cols].sum(axis=0) / g['yy'].sum():.2f}", "sd to explain bp": f"{np.sqrt(g['yy'].sum() / g['rows'].sum()):.2f}", **{names[k]: f"{v:+.3f} (t {v / e:.1f})" for k, v, e in zip(cols, b, se, strict=True)}})
        show("3a  Kraken's next move in bp explained by what happened just before, at moments when Kraken has just traded", pd.DataFrame(rows).fillna(""), "Kalshi move is in bp of spot (price change over the contract's slope); all variables known at t")
        w = self.get("whales")
        rows = []
        for floor, g in w.groupby("floor"):
            for kind, name in (("c", "Kraken bp"), ("k", "Kalshi c")):
                rows.append({"orders with at least $ at risk": floor, "n": len(g), "after": name, **{f"{h:g}s": f"{g[f'{kind}{h}'].mean():+.3f} (t {t_of(g[f'{kind}{h}'], g['day']):.1f})" for h in (0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60)}})
        show("3b  after a large Kalshi order while Kraken had traded within the last second without moving (in the order's direction)", pd.DataFrame(rows), "at risk = contracts x min(price, 1 - price)")

    # 4 ------------------------------------------------------------------- #
    def first_trades(self) -> pd.DataFrame:
        """First trade of every window since September (open of its first minute candle) and Bitstamp's fair value then."""
        d = pd.read_parquet(c.DATA / "kalshi/kxbtc15m_candles_1m.parquet", columns=["ticker", "end_period_ts", "price_open"])
        m = self.markets.sort_values("o").reset_index()
        own = np.log(m["strike"] / self.ctx.average[m["o"]]).clip(-0.003, 0.003)  # the index against Bitstamp's last minute
        basis = 0.5 * own + 0.5 * own.ewm(halflife=8).mean()
        m["fair"] = c.student_cdf((np.log(self.ctx.last[m["o"]] / m["strike"]) + basis) / np.sqrt(m["sd_window"] ** 2 + BASIS_SD**2), NU)
        d = d.merge(m[["ticker", "open_time", "y", "day", "prev", "sd_window", "fair"]], on="ticker")
        d = d[(d["end_period_ts"] - d["open_time"]) == pd.Timedelta(minutes=1)]
        return d[np.isfinite(d["fair"]) & d["price_open"].between(0.02, 0.98)]

    def panel(self, minutes: tuple[int, ...], one_sided: bool = False) -> pd.DataFrame:
        """Quotes, Bitstamp fair value and outcome at whole minutes, 3 September to 5 December."""
        d = pd.read_parquet(c.STUDY / "m15_dev.parquet", columns=["ticker", "k", "o", "x", "y", "day", "bid", "ask", "z", "var", "stale", "oos"])
        bid, ask = d["bid"] > 0, d["ask"] < 1  # false where there is no quote at all
        d = d[((bid | ask) if one_sided else (bid & ask)) & ~d["stale"] & d["oos"] & d["k"].isin(minutes)]
        return d.assign(mid=(d["bid"] + d["ask"]) / 2, p_model=self.model(d))

    def model(self, d: pd.DataFrame) -> np.ndarray:
        """The panel's fair value with the repaired forecast in place of the shared one."""
        var = self.ctx.vol.settlement_variance((d["o"] + d["k"]).to_numpy(), d["x"].to_numpy())
        return c.student_cdf((d["z"] * np.sqrt(d["var"] / var)).to_numpy(), NU)

    def edges(self) -> None:
        q = self.get("quality")
        rows = []
        for (a, b), g in q.groupby(["from", "to"]):
            r, se = ratio(g["won"] - g["paid"], g["contracts"], g["ticker"])
            k, ke = ratio(g["mark"] - g["paid"], g["contracts"], g["ticker"])
            row = {"seconds": f"{a}-{b}", "windows": len(g), "contracts/window": f"{g['contracts'].sum() / self.n:,.0f}", "taker won minus paid c": f"{100 * r:+.2f} ±{196 * se:.2f}", "60 s later minus paid c": f"{100 * k:+.2f} ±{196 * ke:.2f}", "fee c": f"{100 * g['fee'].sum() / g['contracts'].sum():.2f}", "|mid - fair| c": f"{100 * g['gap'].mean():.1f}", "Brier mid": f"{g['brier_mid'].mean():.4f}", "Brier fair": f"{g['brier_fair'].mean():.4f}", "fair better by (t)": f"{t_of(g['brier_mid'] - g['brier_fair'], g['day']):+.1f}", "share of the gap the outcome confirms": slope_of(g["fair"] - g["mid"], g["y"] - g["mid"], g["day"])}
            x = np.column_stack([np.ones(len(g)), c.logit(g["mid_end"], 0.01)])
            if b <= 840 and len(g) > 30:
                fit = c.logistic(x, g["y"].to_numpy(), g["day"].to_numpy())
                row["calibration slope at the end"] = f"{fit.beta[1]:.2f} ±{1.96 * fit.se[1]:.2f}"
            rows.append(row)
        show("4a  quality of prices in the first and last two minutes", pd.DataFrame(rows).fillna("-"), "taker columns are weighted by contracts, before the fee; calibration slope: 1 = calibrated; share of the gap between mid and fair value that the outcome confirms: 0 = the market was right, 1 = fair value was right")

        first, d, rows = self.first_trades(), self.panel((1, 2, 13, 14)), []
        for name, price, model, y, day in [("first trade", first["price_open"], first["fair"], first["y"], first["day"])] + [(f"after minute {k}", g["mid"], g["p_model"], g["y"], g["day"]) for k, g in d.groupby("k")]:
            fit = c.logistic(np.column_stack([np.ones(len(y)), c.logit(price, 0.01)]), y.to_numpy(), day.to_numpy())
            high = price >= 0.5  # win rate of whichever side is the favourite
            gain = pd.Series(np.where(high, y - price, price - y), index=y.index)
            rows.append({"moment": name, "windows": len(y), "calibration slope": f"{fit.beta[1]:.3f} ±{1.96 * fit.se[1]:.3f}", "favourite won minus price c": cents(gain, day), "Brier price": f"{((price - y) ** 2).mean():.4f}", "Brier fair": f"{((model - y) ** 2).mean():.4f}", "fair better by (t)": f"{t_of((price - y) ** 2 - (model - y) ** 2, day):+.1f}", "|price - fair| c": f"{100 * (price - model).abs().mean():.1f}", "share of the gap the outcome confirms": slope_of(model - price, y - price, day)})
        show("4b  the same with every window from 3 September to 5 December: first trade, and quote mids at whole minutes", pd.DataFrame(rows), "fair value from Bitstamp's one-minute candles; last column: 0 = the market's price was right, 1 = fair value was right")

        for name, regions in (("early", EARLY_RULE), ("late", LATE_RULE)):
            keys = [(name, float(a), e * 100) for a, _ in regions for e in EDGES]
            note = f"regions start at {', '.join(str(a) for a, _ in regions)} s; at most one trade per window, region and edge; cents after the entry fee"
            self.grid(f"4c  {name}: buy the side fair value calls cheap, held to settlement", keys, "settled", note)
            self.grid(f"4d  {name}: the same, valued at the mid 60 s after the fill" if name == "early" else f"4d  {name}: the same, valued at the mid 10 s after the fill", keys, "mark60" if name == "early" else "mark10", note)

        rows = []
        for name, regions, column in (("early", EARLY_RULE, "mark60"), ("late", LATE_RULE, "mark10")):
            for a, _ in regions:
                for edge in EDGES:
                    for delay in (0.1, 3.0):
                        g = self.pick((name, float(a), edge * 100), delay)
                        halves = {"Apr-Aug": g[~g["late_half"]], "Sep-Dec": g[g["late_half"]]}
                        rows.append({"signal": f"{name} {label(name, a, edge * 100)}", "delay": f"{delay:g}s", "n": "+".join(str(len(x)) for x in halves.values()), **{f"{what}, {half}": cents(x[col], x["day"]) if len(x) > 2 else "-" for what, col in (("marked", column), ("settled", "settled")) for half, x in halves.items()}})
        show("4e  both halves of the early and late rules (marked: 60 s after an early fill, 10 s after a late one)", pd.DataFrame(rows))

        rows = []
        for k, g in self.panel((1, 2, 13, 14), one_sided=True).groupby("k"):
            for edge in EDGES:
                up = (g["ask"] < 1) & (g["p_model"] - g["ask"] - c.taker_fee(g["ask"]) > edge)
                down = (g["bid"] > 0) & (g["bid"] - g["p_model"] - c.taker_fee(g["bid"]) > edge)
                net = pd.Series(np.where(up, c.buy_yes(g["y"], g["ask"]), c.buy_no(g["y"], g["bid"])), index=g.index)[up | down]
                pay, day = pd.Series(np.where(up, g["ask"], 1 - g["bid"]), index=g.index)[up | down], g["day"][up | down]
                row = {"after minute": k, "edge": f">{100 * edge:g}c", "windows quoted": len(g), "trades": len(net), "net c": cents(net, day), "t": f"{t_of(net, day):.1f}"}
                for name, x in (("price up to 5c", pay <= 0.05), ("price above 5c", pay > 0.05)):
                    row |= {f"{name}: trades": int(x.sum()), f"{name}: net c": cents(net[x], day[x]) if x.sum() > 20 else "-"}
                rows.append(row)
        self.tried["4f fair value at whole minutes"] = len(rows)
        show("4f  the same rule at the minute marks of the quote panel (3 September to 5 December), filled at the quote itself, held to settlement", pd.DataFrame(rows))

    def previous(self) -> None:
        """Price of the reversal side at the open (tapes) against how often it wins (all windows)."""
        m = self.markets
        m = m[(m["close_time"] > pd.Timestamp("2026-04-01T00:00:00Z")) & m["prev"].notna() & m["sd_window"].notna()]
        size = (m["prev"] / m["sd_window"]).abs()
        flip = pd.Series(np.where(m["prev"] > 0, 1 - m["y"], m["y"]), index=m.index)
        t = self.trades[(self.trades["rule"] == "open") & self.trades["prev"].notna()].copy()
        t["scaled"] = (t["prev"] / t["sd_window"]).abs()
        t["fade"] = t["d"] == -np.sign(t["prev"])
        rows = []
        for low in (0.0, 0.5, 1.0, 1.5):
            k = size >= low
            s = c.clustered(flip[k].to_numpy(), m["day"][k].to_numpy())
            for delay in (0.1, 1.0, 3.0, 10.0):
                g = t[(t["delay"] == delay) & (t["scaled"] >= low)]
                for name, win, x in (("reversal", s["mean"], g[g["fade"]]), ("momentum", 1 - s["mean"], g[~g["fade"]])):
                    if len(x) < 5:
                        continue
                    cost = c.clustered((x["pay"] + x["fee"]).to_numpy(float), x["day"].to_numpy())
                    net, se = win - cost["mean"], np.hypot(s["se"], cost["se"])
                    rows.append({"previous move": f">={low:g} sd", "bet": name, "delay": f"{delay:g}s", "all windows": s["n"], "wins": f"{100 * win:.1f}% ±{196 * s['se']:.1f}", "tape windows": len(x), "price paid c": f"{100 * x['pay'].mean():.1f}", "fee c": f"{100 * x['fee'].mean():.2f}", "expected net c": f"{100 * net:+.2f} ±{196 * se:.2f}", "settled on tape c": cents(x["settled"], x["day"]), "60 s later c": cents(x["mark60"], x["day"])})
        self.tried["4i previous window"] = len(rows)
        show("4i  betting on or against the previous window at the open", pd.DataFrame(rows), "expected net = win rate over all windows since April minus the average cost on the tapes")

    def first_print(self) -> None:
        """Rules for the first trade of a window, on every window since September."""
        d = self.first_trades()
        p, rows = d["price_open"], []
        for worse in (0.0, 0.005):
            up, down = d["fair"] - p - worse - c.taker_fee(p + worse), p - worse - d["fair"] - c.taker_fee(p - worse)
            net = pd.Series(np.where(up > down, c.buy_yes(d["y"], p + worse), c.buy_no(d["y"], p - worse)), index=d.index)
            for edge in EDGES:
                k = np.maximum(up, down) > edge
                rows.append({"bet": f"fair value, edge >{100 * edge:g}c", "price": "first trade" if not worse else "half a cent worse", "windows": len(d), "trades": int(k.sum()), "net c": cents(net[k], d["day"][k]), "t": f"{t_of(net[k], d['day'][k]):.1f}"})
            size = (d["prev"] / d["sd_window"]).abs()
            for low in (0.0, 0.5, 1.0, 1.5):
                x = d[(size >= low) & (d["prev"] != 0)]
                for name, side in (("against", -1), ("with", 1)):
                    buy = side * x["prev"] > 0
                    net = pd.Series(np.where(buy, c.buy_yes(x["y"], x["price_open"] + worse), c.buy_no(x["y"], x["price_open"] - worse)), index=x.index)
                    rows.append({"bet": f"{name} the previous window, move >={low:g} sd", "price": "first trade" if not worse else "half a cent worse", "windows": len(d), "trades": len(x), "net c": cents(net, x["day"]), "t": f"{t_of(net, x['day']):.1f}"})
        self.tried["4g first trade"] = len(rows)
        show("4g  the first trade of every window, 3 September to 5 December, held to settlement", pd.DataFrame(rows), "fair value from Bitstamp's one-minute candles; price = open of the first minute candle, whichever side it was on; the fair-value rows are flattered: a first trade far from fair value is often on the other side of a wide spread")

        # Marks after a minute and settled results of the early rules disagree; which one to believe?
        n, per = self.get("openings"), "per 1c of gap at second {:g}"
        early = self.trades[(self.trades["rule"] == "early") & (self.trades["span"] == 0) & (self.trades["delay"] == 0.1)]
        rows = [{"sample": "tapes", "fair value from": "Kraken trades", "gap": f"trades in seconds 0-15, edge >{size:g}c, net", "windows": len(g), "up to a minute later c": cents(g["mark60"], g["day"]), "after that c": cents(g["settled"] - g["mark60"], g["day"])} for size, g in early.groupby("size")]
        for h in (1, 5, 10, 15, 30):
            g = n[n[f"mid{h}"].notna()]
            gap = g[f"fair{h}"] - g[f"mid{h}"]
            rows.append({"sample": "tapes", "fair value from": "Kraken trades", "gap": per.format(h), "windows": len(g), "up to a minute later c": slope_of(gap, g["mid60"] - g[f"mid{h}"], g["day"]), "after that c": slope_of(gap, g["y"] - g["mid60"], g["day"])})
        for k, g in self.panel((1, 2)).groupby("k"):
            x = d.merge(g[["ticker", "mid"]], on="ticker")
            gap = x["fair"] - x["price_open"]
            rows.append({"sample": "all since 3 September", "fair value from": "Bitstamp minutes", "gap": f"per 1c of gap at the first trade, to minute {k}", "windows": len(x), "up to a minute later c": slope_of(gap, x["mid"] - x["price_open"], x["day"]), "after that c": slope_of(gap, x["y"] - x["mid"], x["day"])})
        show("4h  does a gap at the open say anything that the price a minute later does not?", pd.DataFrame(rows), "trades: net result split at the mid 60 s after the fill; 'per 1c' rows: regression slopes with day-clustered margins, split at second 60 (last row: 120)")

    def forming(self) -> None:
        n = self.get("openings")
        rows = [{"after the open": f"{h:g} s", "contracts traded so far, median": f"{n[f'n{h:g}'].median():,.0f}", "mean": f"{n[f'n{h:g}'].mean():,.0f}", "ask minus bid c, mean": f"{100 * (n[f'ask{h:g}'] - n[f'bid{h:g}']).mean():.1f}", "|mid - fair| c": f"{100 * (n[f'mid{h:g}'] - n[f'fair{h:g}']).abs().mean():.1f}", "windows with a price": int(n[f"mid{h:g}"].notna().sum())} for h in OPENING]
        show("4j  how fast a market forms", pd.DataFrame(rows), f"first trade: median {n['first'].median():.2f} s after the open, 90% within {n['first'].quantile(0.9):.1f} s, median size {n['size'].median():.1f} contracts")

    # 5 ------------------------------------------------------------------- #
    def verdict(self) -> None:
        t = self.trades[~self.trades["rule"].isin(["open", "ahead move"])]
        rows = []
        for key, g in t.groupby(["rule", "span", "size", "delay"]):
            if len(g) < 20 or g["day"].nunique() < 10:
                continue
            for column in ("settled", "mark10", "mark60", "exit10", "exit60"):
                a, b = g.loc[~g["late_half"], column], g.loc[g["late_half"], column]
                rows.append({"rule": key[0], "signal": label(*key[:3]), "delay": key[3], "value": column, "n": len(g), "net c": 100 * g[column].mean(), "t": t_of(g[column], g["day"]), "Apr-Aug c": 100 * a.mean(), "Sep-Dec c": 100 * b.mean()})
        f = pd.DataFrame(rows)
        f["both"] = (f["Apr-Aug c"] > 0) & (f["Sep-Dec c"] > 0)
        self.tried["2 and 4c-d signal and delay"] = len(f) // 5
        print(f"\n== 5  rules tried: {sum(self.tried.values())} ({', '.join(f'{k} {v}' for k, v in self.tried.items())}); the last group valued in 5 ways gives {len(f):,} results")
        out = []
        for name, delays in (("instant (impossible)", (0.0,)), *((f"{d:g} s", (d,)) for d in DELAYS[1:])):
            g = f[f["delay"].isin(delays)]
            for column in ("mark10", "settled"):
                x = g[g["value"] == column]
                best = x.loc[x["t"].idxmax()]
                out.append({"delay": name, "valued by": column, "variants": len(x), "net above 0": int((x["net c"] > 0).sum()), "t > 3 and both halves > 0": int(((x["t"] > 3) & x["both"]).sum()), "t < -3": int((x["t"] < -3).sum()), "best by t": f"{best['rule']} {best['signal']}", "its net c": round(best["net c"], 2), "its t": round(best["t"], 1), "n": best["n"]})
        show("5a  is anything left at each speed?", pd.DataFrame(out))
        rows = []
        for key in MAIN:
            row = {"signal": label(*key)}
            for name, g in (("all", t), ("Apr-Aug", t[~t["late_half"]]), ("Sep-Dec", t[t["late_half"]])):
                x = g[(g["rule"] == key[0]) & (g["span"] == key[1]) & (g["size"] == key[2])]
                m, up = x.groupby("delay")["mark10"].mean() * 100, x.groupby("delay").apply(lambda q: 100 * (q["mark10"].mean() + 1.96 * c.clustered(q["mark10"].to_numpy(float), q["day"].to_numpy())["se"]), include_groups=False)
                row |= {f"zero at, {name}": crossing(m), f"upper 95% limit at zero, {name}": crossing(up)}
            rows.append(row)
        show("5b  the delay at which the average result, valued 10 s after the fill, falls to zero", pd.DataFrame(rows), "linear between the measured delays; the upper limit is the most favourable reading of the data")
        top = f[(f["net c"] > 0) & f["both"]].sort_values("t", ascending=False).head(25)
        show("5c  the 25 strongest positive variants", top.round(2))

    def frozen(self) -> None:
        """The best-looking rules, tested on windows that arrived after they were singled out."""
        old = self.info["place"] < SINGLED_OUT
        rows = []
        for key in FROZEN:
            for delay in (0.1, 3.0):
                g = self.pick(key, delay)
                first, later = g[g["place"] < SINGLED_OUT], g[g["place"] >= SINGLED_OUT]
                if len(later) < 20:
                    continue
                row = {"rule": f"{key[0]} {label(*key)}", "delay": f"{delay:g}s"}
                for name, x in (("first", first), ("later", later), ("later, Apr-Aug", later[~later["late_half"]]), ("later, Sep-Dec", later[later["late_half"]]), ("all", g)):
                    row |= {f"{name}: n": len(x), f"{name}: net c": cents(x["settled"], x["day"]), f"{name}: t": f"{t_of(x['settled'], x['day']):.1f}"}
                rows.append(row)
        show(f"5d  the four best-looking rules, frozen after {old.sum()} windows, on the {(~old).sum()} windows that arrived later; held to settlement", pd.DataFrame(rows), "tapes arrive in random order, so this tests whether the choice was luck, not whether anything changed with time; the rules were frozen before the volatility forecast was repaired, the numbers here use the repaired one")
        g = self.pick(FROZEN[0], 0.1)
        at_start = g["sec"] < FROZEN[0][1] + 0.05
        rows = []
        for what, x in (("all", g), ("triggered at second 840 itself", g[at_start]), ("triggered later", g[~at_start]), ("price paid up to 5c", g[g["pay"] <= 0.05]), ("price paid 5 to 50c", g[(g["pay"] > 0.05) & (g["pay"] <= 0.5)]), ("price paid above 50c", g[g["pay"] > 0.5])):
            row = {"trades": what}
            for name, q in (("all windows", x), ("first", x[x["place"] < SINGLED_OUT]), ("later", x[x["place"] >= SINGLED_OUT])):
                row |= {f"{name}: n": len(q), f"{name}: paid c": f"{100 * q['pay'].mean():.1f}", f"{name}: won %": f"{100 * (q['settled'] + q['pay'] + q['fee']).mean():.1f}", f"{name}: net c": cents(q["settled"], q["day"]) if len(q) > 5 else "-"}
            rows.append(row)
        show(f"5e  where the result of the best-looking rule comes from ({label(*FROZEN[0])}, delay 0.1s, settled)", pd.DataFrame(rows))


SECTIONS = ("sample", "lead_lag", "clocks", "money", "limited", "minutes", "reverse", "edges", "first_print", "previous", "forming", "verdict", "frozen")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--rebuild", action="store_true", help="measure every window again")
    ap.add_argument("--only", default="", help=f"comma-separated sections: {','.join(SECTIONS)}")
    args = ap.parse_args()
    pd.set_option("display.width", 400, "display.max_columns", 60, "display.max_rows", 500, "display.max_colwidth", 60)
    began = time.monotonic()
    ctx = Context()
    update_cache(ctx, args.rebuild)
    r = Report(ctx)
    print(f"KXBTC15M, {r.n} matched windows closing {r.info['close_time'].min():%d %b} to {r.info['close_time'].max():%d %b %Y}")
    for name in args.only.split(",") if args.only else SECTIONS:
        getattr(r, name)()
    print(f"\ntook {time.monotonic() - began:.0f} s")


if __name__ == "__main__":
    main()
