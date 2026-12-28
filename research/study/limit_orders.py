"""Do resting (maker) orders on KXBTC15M earn money?

A maker posts a price, pays no fee and earns the spread, and loses when the price runs through
the order.  Development period only (nothing closing after 5 December 2026 is read).

  A  how well can the best bid and ask be rebuilt from the trade tape?  (checked against candles)
  B  what did the average resting order earn, and under which conditions?
  C  what would a bot earn that rests one order per side and reprices with a delay?
  D  what does such a bot mean in dollars, inventory, worst day and capital?
  E  two larger samples: some 1,450 random instants of the exchange-wide tape (August to mid
     November), and one-minute orders in every window since 3 September (minute candles).
     Also: does resting first make a trade cheaper that somebody wants to do anyway?

Data for A to D: complete trade tapes and Kraken trades of the same randomly drawn windows,
minute quotes where they exist, and the study's walk-forward volatility forecast.  There is no
historical order book, so queue positions are assumptions and are always shown side by side.

Clock.  A bot looks at the world every 50 ms and uses only data stamped at or before that instant.
Its order (new price or cancel) takes effect ``delay`` seconds later; until then the old order can
still be hit.  Orders are post-only: one that would cross the market on arrival is rejected.

One order per side and price: an order holds ``size`` contracts, and once it is filled the bot
waits for the next price change before it posts that side again.

Fair value = market mid from the tape + two small leans, both measured in part A: the part of
recent Kraken moves the market has not followed yet (LEAD), and the direction of the very latest
taker orders on Kalshi itself (FLOW).  They were fitted on these same windows, which flatters every
rule that uses them a little.  Kraken trades only some 25 times a minute, so leads and lags below a
second cannot be measured well with it.

Fill rules (the truth lies between them; a result that needs "touch" is a loss)
  touch      the whole order fills with the first print at its price
  queue Q    first come, first served: Q contracts must trade at the price before the order fills
  share Q    the order gets size / Q of every print at its price
  through    nothing fills until a print trades strictly beyond the price (pessimistic)
"queue 50" is an order almost at the front, "queue 10,000" one at the back; which of them a real
bot would get cannot be known from this data.  Published recordings of the order book show about
2,000 contracts at each best price: some 3,000 early in a window, 1,500 with five minutes left and
600 in the last two.  Under every rule a print beyond the price fills whatever is left of the order.

A gain is valued twice: at settlement (unbiased, but one coin flip per window) and at the market
mid 60 seconds later (far less noise).  A rule has to be positive in both.

Per-window results are cached under data/study/limit_orders, so a rerun only processes windows
that arrived since.  Each cache is keyed by a hash of the code that computes it.

Usage: uv run --with pandas --with pyarrow --with scipy python research/study/limit_orders.py
"""

from __future__ import annotations

import argparse
import hashlib
import inspect
import json
import time
from collections.abc import Callable, Iterator
from functools import cached_property

import numpy as np
import pandas as pd
import pyarrow.parquet as pq
from scipy.signal import lfilter
from scipy.special import ndtri

import common as c

pd.set_option("display.width", 280, "display.max_columns", 60, "display.max_rows", 400)

CACHE = c.STUDY / "limit_orders"
SEC = 1_000_000  # microseconds
MINUTE = 60 * SEC
STEP = 50_000  # the bot looks at the world every 50 ms
SIZE = 50  # contracts per order in the main grid
HORIZONS = (1, 10, 60)
MEASURES = ("n", "settled", "d1", "d10", "d60")
USABLE_LAG = SEC // 4  # condition slices use information at least this old
SPLIT = pd.Timestamp("2026-09-01T00:00:00Z")  # April-August against September-December

# --------------------------------------------------------------------------- #
# Conditions of part B: name -> labels.  Every label is one slice, and every slice is counted.
# --------------------------------------------------------------------------- #

FIVE = ["strongly against", "against", "flat", "in favour", "strongly in favour"]
SLICES: dict[str, list[str]] = {
    "minutes left": ["0-1", "1-2", "2-5", "5-10", "10-15"],
    "cheap side price": ["<2c", "2-5c", "5-10c", "10-20c", "20-35c", "35-50c"],
    "price the maker paid": ["<2c", "2-10c", "10-30c", "30-50c", "50-70c", "70-90c", "90-98c", ">98c"],
    "apparent spread": ["1 step", "2 steps", "3+ steps"],
    "order size (burst)": ["<10", "10-100", "100-500", "500-2,000", ">2,000"],
    "traded at this price before": ["<100", "100-500", "500-2,000", "2,000-10,000", ">10,000"],
    "seconds since Kraken jump": ["<1", "1-3", "3-10", "10-30", ">30"],
    "Kraken last 1s": FIVE,
    "Kraken last 5s": FIVE,
    "Kraken last 30s": FIVE,
    "Kraken last 1s, no lag": FIVE,
    "fair value (tape + Kraken)": FIVE,
    "tape last 5s": FIVE,
    "trading speed": ["<0.5x", "0.5-1x", "1-2x", ">2x"],
    "hour (New York)": ["0-3", "3-6", "6-9", "9-12", "12-15", "15-18", "18-21", "21-24"],
    "weekend": ["weekday", "weekend"],
}
OFFSET = dict(zip(SLICES, np.cumsum([0] + [len(v) for v in SLICES.values()])[:-1].tolist()))
N_SLICES = sum(len(v) for v in SLICES.values())

# --------------------------------------------------------------------------- #
# Bots of parts C and D
# --------------------------------------------------------------------------- #

DELAYS = (0.1, 0.25, 0.5, 1.0, 3.0)
# When does a side quote?  x is fair value minus the market mid in half price steps, signed so that
# positive favours the order.
#   always           both sides, all the time
#   jump             both sides pulled for JUMP_PAUSE seconds after any Kraken jump
#   calm             both sides, but only while the market price has not moved for CALM seconds
#   x>-0.3, x>-0.1   a side is pulled while fair value leans against it by that much
#   x>0.1, x>0.3     a side is posted only while fair value leans towards it by that much
GUARDS = ("always", "jump", "calm", "x>-0.3", "x>-0.1", "x>0.1", "x>0.3")
LEVELS = (0, 1)  # price steps behind the best price
BOTS = [(g, b, d) for g in GUARDS for b in LEVELS for d in DELAYS]
# a person: slower hands, or an order that is set once a minute and left alone
BOTS += [("always", b, d) for b in LEVELS for d in (5.0, 10.0)]
BOTS += [("once a minute", b, 5.0) for b in (0, 1, 3, 5)] + [("once a minute", 0, d) for d in (3.0, 10.0)]
N_RULES_TRIED = len(BOTS)
BOTS += [("always", 0, d) for d in (-0.25, -0.1, 0.0)]  # impossible speeds: yardsticks, not strategies
FILL = (
    "touch",
    "queue 50",
    "queue 200",
    "queue 500",
    "queue 2,000",
    "queue 10,000",
    "share 500",
    "share 2,000",
    "share 10,000",
    "through",
)
LEFT_EDGES = (0, 60, 120, 300, 600, 900)  # seconds before the close
ZONES = ("below 10c", "10-50c", "50-90c", "90-98c", "98c and up")  # price paid for the side bought
ZONE_EDGES = (100, 500, 901, 980)
KEEP = (0, 1, 3, 4)  # measures kept for bots
LEAD = (0.10, 0.6)  # share of a Kraken move still to come: a * exp(-age / tau seconds)
FLOW = (0.3, 0.15, 200)  # half steps per unit of signed volume share, its memory in seconds, damping
AGES = (0, 1, 2, 4, 8, 16, 32, 64, 128)  # age bins of Kraken moves, in 50 ms steps
JUMP = 2.0  # a Kraken move over one second beyond this many forecast standard deviations
JUMP_PAUSE = 3.0
CALM = 2.0
JOIN_DELAYS = (0.0, 1.0, 3.0, 5.0, 10.0)  # part E: seconds between the full minute and the order's arrival
MIN_LOSSES = 10  # a rule is judged only if it lost, and won, in at least this many windows
# Report C6: a lead that turned up while ranking, and how many windows were on hand at that moment.
# Windows arrive in one random order, so all later ones are a fresh sample for it.
LATE_BOTS = (("x>-0.1", 0, 0.5), ("always", 0, 0.25), ("x>0.1", 1, 3.0))
SEEN = 767
JUDGED_UNDER = ("queue 500", "share 2,000", "queue 2,000", "through")  # fill rules of the ranking

# Part D: name -> (guard, steps behind, delay, stop seconds before the close, zones quoted)
MONEY: dict[str, tuple[str, int, float, int, tuple[int, ...]]] = {
    "quotes all the time": ("always", 0, 0.25, 0, (0, 1, 2, 3, 4)),
    "pulls on fair value, stops 2 min early": ("x>-0.1", 0, 0.25, 120, (0, 1, 2, 3, 4)),
    "posts only when fair value leans its way": ("x>0.1", 0, 0.25, 0, (0, 1, 2, 3, 4)),
}
SIZES = (10, 50, 200)
MONEY_FILL = ("touch", "queue 500", "queue 2,000", "share 2,000", "through")
PER_DAY = 95  # windows a day: 96 quarter hours, minus 105 minutes every Thursday without windows
LIMIT = 10  # the bot stops adding at this many order sizes of net position
MONEY_STATS = ("contracts", "settled $", "after 60s $", "position at close", "largest position", "capital $")


def step_up(p: np.ndarray) -> np.ndarray:
    """Distance to the next price step above ``p`` (tenths of a cent)."""
    return np.where((p < 100) | (p >= 900), 1, 10)


def step_down(p: np.ndarray) -> np.ndarray:
    return np.where((p <= 100) | (p > 900), 1, 10)


# --------------------------------------------------------------------------- #
# Loading: one window at a time, both tapes on one clock
# --------------------------------------------------------------------------- #


def micros(ts: pd.Series | pd.DatetimeIndex) -> np.ndarray:
    return pd.DatetimeIndex(ts).tz_localize(None).to_numpy(dtype="datetime64[us]").astype(np.int64)


def ledger(folder: str, complete: bool) -> set[str]:
    path = c.DATA / folder / "ledger.jsonl"
    rows = [json.loads(x) for x in path.read_text().splitlines()]
    return {r["ticker"] for r in rows if r.get("complete") or not complete}


def parts_by_ticker(folder: str, wanted: set[str]) -> dict[str, str]:
    where: dict[str, str] = {}
    for part in sorted((c.DATA / folder).glob("part-*.parquet")):
        column = pq.read_table(part, columns=["ticker"])["ticker"].combine_chunks()
        for t in column.unique().to_pylist():
            if t in wanted:
                where.setdefault(t, str(part))
    return where


def split(part: str, columns: list[str]) -> dict[str, pd.DataFrame]:
    f = pd.read_parquet(part, columns=["ticker", *columns])
    return {str(k): g for k, g in f.groupby(f["ticker"].astype(str), sort=False)}


def load_meta() -> pd.DataFrame:
    """Settled development-period windows, indexed by ticker."""
    m = pd.read_parquet(
        c.DATA / "kalshi/kxbtc15m_markets.parquet",
        columns=["ticker", "open_time", "close_time", "result", "price_level_structure"],
    )
    m = m[(m["close_time"] <= c.HOLDOUT_15M) & m["result"].isin(["yes", "no"])]
    # the price grid (0.1c below 10c and above 90c, else 1c) must hold for the whole sample
    assert (
        m[m["close_time"] > pd.Timestamp("2026-04-01T00:00:00Z")]["price_level_structure"] == "tapered_deci_cent"
    ).all()
    return m.assign(ticker=m["ticker"].astype(str)).set_index("ticker")


def load_candles() -> pd.DataFrame:
    q = pd.read_parquet(
        c.DATA / "kalshi/kxbtc15m_candles_1m.parquet",
        columns=["ticker", "end_period_ts", "yes_bid_close", "yes_ask_close", "price_low", "price_high", "volume"],
    )
    q = q[q["end_period_ts"] <= c.HOLDOUT_15M]
    return q.assign(ticker=q["ticker"].astype(str))


class Windows:
    """Development-period windows present in both ledgers, with everything known about them."""

    def __init__(self) -> None:
        self.meta = load_meta()
        both = ledger("kalshi/tapes/full", True) & ledger("spot/kraken_windows", False) & set(self.meta.index)
        self.tape_part = parts_by_ticker("kalshi/tapes/full", both)
        self.spot_part = parts_by_ticker("spot/kraken_windows", both)
        self.tickers = sorted(set(self.tape_part) & set(self.spot_part), key=lambda t: (self.tape_part[t], t))
        panel = pd.read_parquet(c.STUDY / "m15_dev.parquet", columns=["ticker", "k", "var"])
        panel = panel[panel["ticker"].isin(self.tickers)]
        self.var = panel.pivot(index="ticker", columns="k", values="var")
        q = load_candles()
        self.candles = dict(tuple(q[q["ticker"].isin(self.tickers)].groupby("ticker")))
        self._spot: dict[str, dict[str, pd.DataFrame]] = {}

    def spot(self, ticker: str) -> pd.DataFrame:
        part = self.spot_part[ticker]
        if part not in self._spot:
            while len(self._spot) >= 6:
                self._spot.pop(next(iter(self._spot)))
            self._spot[part] = split(part, ["time", "price"])
        return self._spot[part][ticker]

    def build(self, ticker: str, tape: pd.DataFrame) -> Window:
        return Window(
            tape, self.spot(ticker), self.meta.loc[ticker], self.var.loc[ticker].to_numpy(), self.candles.get(ticker)
        )


# --------------------------------------------------------------------------- #
# Rebuilding the quotes
# --------------------------------------------------------------------------- #


def quotes_two_sided(p: np.ndarray, buy: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Bid = last taker sell, ask = last taker buy, each pushed away when the other crosses it."""
    big = 1_000_000
    g = np.cumsum(buy)
    ask = np.maximum.accumulate(np.where(buy, p, p + step_up(p)) + g * big) - g * big
    g = np.cumsum(~buy)
    bid = -(np.maximum.accumulate(-np.where(buy, p - step_down(p), p) + g * big) - g * big)
    return bid, ask


def quotes_last_print(p: np.ndarray, buy: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """One-step market around the last print: a taker buy shows the ask, a taker sell the bid."""
    return np.where(buy, p - step_down(p), p), np.where(buy, p, p + step_up(p))


# --------------------------------------------------------------------------- #
# Helpers of the simulation
# --------------------------------------------------------------------------- #


def shifted(x: np.ndarray, steps: int, fill: float) -> np.ndarray:
    """``x`` delayed by ``steps``; a negative delay (seeing the future) exists only as a yardstick."""
    out = np.full_like(x, fill)
    if steps >= 0:
        out[steps:] = x[: len(x) - steps]
    else:
        out[:steps] = x[-steps:]
    return out


def bucket(x: np.ndarray, edges: tuple[float, ...]) -> np.ndarray:
    return np.searchsorted(np.asarray(edges, dtype=float), x, side="right")


def fading(x: np.ndarray, seconds: float) -> np.ndarray:
    """Running sum over the grid that forgets with the given time constant."""
    return lfilter([1.0], [1.0, -np.exp(-STEP / SEC / seconds)], x)


def capped(x: np.ndarray, start: np.ndarray, cap: float) -> np.ndarray:
    """Portion of each ``x`` that fits under ``cap``, accumulating from ``start`` of its order."""
    total = np.cumsum(x)
    before = total - x
    before = before - before[start]
    return np.minimum(before + x, cap) - np.minimum(before, cap)


def fills(beyond: np.ndarray, n: np.ndarray, start: np.ndarray, size: float) -> np.ndarray:
    """Contracts filled per print under each fill rule; ``beyond`` marks prints past our price."""
    out = np.empty((len(FILL), len(n)))
    for i, rule in enumerate(FILL):
        kind, _, q = rule.partition(" ")
        queue = float(q.replace(",", "")) if q else 0.0
        if kind == "touch":
            out[i] = capped(np.full(len(n), size), start, size)
        elif kind == "through":
            out[i] = capped(np.where(beyond, size, 0.0), start, size)
        elif kind == "share":
            out[i] = capped(np.where(beyond, size, n * min(1.0, size / queue)), start, size)
        else:
            x = np.where(beyond, queue + size, n)
            out[i] = capped(x, start, queue + size) - capped(x, start, queue)
    return out


def within_limit(f: np.ndarray, limit: float) -> np.ndarray:
    """Fills that keep the running position inside +-limit."""
    position, out = 0.0, []
    for x in f.tolist():
        x = min(x, limit - position) if x > 0 else max(x, -limit - position)
        position += x
        out.append(x)
    return np.array(out)


# --------------------------------------------------------------------------- #
# A stretch of trading: prints, quotes on a 50 ms grid, bots
# --------------------------------------------------------------------------- #


class Stretch:
    """Prints between two instants and the quotes they imply."""

    x: np.ndarray  # fair value minus mid in half price steps, + = up
    jump_age: np.ndarray  # seconds since the last Kraken jump

    def __init__(self, tape: pd.DataFrame, begin: int, end: int, yes_won: bool) -> None:
        self.open, self.close, self.y = int(begin), int(end), 1000.0 * yes_won
        t = micros(tape["time"])
        keep = (t >= begin) & (t < end)
        order = np.argsort(t[keep], kind="stable")
        self.t = t[keep][order]
        self.p = tape["yes_mills"].to_numpy()[keep][order].astype(np.int64)
        self.n = tape["count"].to_numpy(dtype=float)[keep][order]
        self.buy = tape["taker_yes"].to_numpy(dtype=bool)[keep][order]
        self.bid, self.ask = quotes_last_print(self.p, self.buy)
        self.grid = np.arange(self.open, self.close + 1, STEP, dtype=np.int64)
        self.size = len(self.grid)
        self.place(self.t, self.bid, self.ask)

    def place(self, et: np.ndarray, eb: np.ndarray, ea: np.ndarray) -> None:
        """Quotes known at every grid instant, from time-ordered quote events."""
        j = np.searchsorted(et, self.grid, side="right") - 1
        self.first = int(np.argmax(j >= 0))
        self.gb, self.ga = np.where(j >= 0, eb[j], 0), np.where(j >= 0, ea[j], 1000)
        self.mid = (self.gb + self.ga) / 2.0
        self.event_t, self.event_mid = et, (eb + ea) / 2.0

    def value_after(self, t: np.ndarray, seconds: float) -> np.ndarray:
        """Market mid ``seconds`` after ``t``; the settlement value once the window has closed."""
        at = t + int(seconds * SEC)
        j = np.searchsorted(self.event_t, at, side="right") - 1
        return np.where(at >= self.close, self.y, self.event_mid[j])

    @cached_property
    def quiet_for(self) -> np.ndarray:
        """Seconds since the market price last changed."""
        k = np.arange(self.size)
        moved = np.concatenate([[True], np.diff(self.mid) != 0])
        return (k - np.maximum.accumulate(np.where(moved, k, 0))) * STEP / SEC

    def targets(self, guard: str, behind: int) -> tuple[np.ndarray, np.ndarray]:
        """Price the bot wants on each side at every grid instant; 0 or 1000 means no order."""
        bid, ask = self.gb.copy(), self.ga.copy()
        if guard == "once a minute":
            minute = MINUTE // STEP
            hold = np.maximum(np.arange(self.size) // minute * minute, self.first)
            bid, ask = bid[hold], ask[hold]
        for _ in range(behind):
            bid, ask = bid - step_down(np.maximum(bid, 1)), ask + step_up(np.minimum(ask, 999))
        good_bid = good_ask = np.arange(self.size) >= self.first
        if guard == "jump":
            good_bid = good_ask = good_bid & (self.jump_age > JUMP_PAUSE)
        elif guard == "calm":
            good_bid = good_ask = good_bid & (self.quiet_for >= CALM)
        elif guard.startswith("x>"):
            need = float(guard[2:])
            good_bid, good_ask = good_bid & (self.x > need), good_ask & (-self.x > need)
        return np.where(good_bid & (bid > 0), bid, 0), np.where(good_ask & (ask < 1000), ask, 1000)

    def simulate(self, guard: str, behind: int, delay: float, size: float) -> tuple[np.ndarray, np.ndarray, int]:
        """Signed fills (+ = bought YES) per fill rule and print, our price, and messages sent."""
        want_bid, want_ask = self.targets(guard, behind)
        steps, k = int(round(delay * SEC / STEP)), (self.t - self.open) // STEP
        signed, price, messages = np.zeros((len(FILL), len(self.t))), np.zeros(len(self.t)), 0
        sides = ((want_bid, 0, self.ga, 1, ~self.buy), (want_ask, 1000, self.gb, -1, self.buy))
        for want, none, other, sign, hits in sides:
            q = shifted(want, steps, none)  # the order resting at each grid instant
            change = np.concatenate([[True], np.diff(q) != 0])
            number, begin = np.cumsum(change) - 1, np.flatnonzero(change)
            messages += len(begin) - 1
            crossing = sign * (q[begin] - other[begin]) >= 0  # post-only: rejected on arrival
            at = np.where(crossing[number], none, q)[k]
            i = np.flatnonzero(hits & (at != none) & (sign * (at - self.p) >= 0))
            if len(i):
                no = number[k[i]]
                start = np.searchsorted(no, no, side="left")  # first print this order meets
                signed[:, i] = sign * fills(sign * (at[i] - self.p[i]) > 0, self.n[i], start, size)
                price[i] = at[i]
        return signed, price, messages


class Window(Stretch):
    """A whole 15-minute window with Kraken, volatility and minute quotes."""

    def __init__(
        self, tape: pd.DataFrame, spot: pd.DataFrame, meta: pd.Series, var: np.ndarray, candles: pd.DataFrame | None
    ) -> None:
        begin, end = micros(pd.DatetimeIndex([meta["open_time"], meta["close_time"]]))
        super().__init__(tape, begin, end, meta["result"] == "yes")
        self.when = meta["open_time"]
        self.check = np.empty((0, 7))
        if candles is not None:  # refresh the tape's quotes with the minute quotes
            ct = micros(candles["end_period_ts"])
            cb, ca = (np.rint(candles[k].to_numpy(dtype=float) * 1000) for k in ("yes_bid_close", "yes_ask_close"))
            ok = (cb > 0) & (ca < 1000) & (ca > cb) & (ct > self.t[0]) & (ct < self.close)
            ct, cb, ca = ct[ok], cb[ok].astype(np.int64), ca[ok].astype(np.int64)
            j = np.searchsorted(self.t, ct, side="left") - 1
            b2, a2 = quotes_two_sided(self.p, self.buy)
            self.check = np.column_stack([(self.close - ct) / SEC, cb, ca, self.bid[j], self.ask[j], b2[j], a2[j]])
            et = np.concatenate([self.t, ct])
            order = np.argsort(et, kind="stable")
            self.place(et[order], np.concatenate([self.bid, cb])[order], np.concatenate([self.ask, ca])[order])

        # Kraken, and how far the market's mid should still move because of it and of recent takers
        self.st, self.sp = micros(spot["time"]), np.log(spot["price"].to_numpy())
        lead = self.open - np.arange(30 * SEC // STEP, 0, -1) * STEP
        at = np.searchsorted(self.st, np.concatenate([lead, self.grid]), side="right") - 1
        self.s, self.pad = self.sp[np.maximum(at, 0)], len(lead)
        self.half = np.where((self.mid < 100) | (self.mid > 900), 0.5, 5.0)
        self.left = (self.close - self.grid) / SEC
        k = np.minimum((self.grid - self.open) // MINUTE, 14)
        per_minute = var[k] / (15 - k - 2 / 3)
        self.sd1 = np.sqrt(per_minute / 60)  # forecast standard deviation of a one-second move
        T = np.maximum(self.left, 1.0) / 60  # the last minute counts through its average
        sd = np.sqrt(per_minute * np.where(T >= 1, T - 2 / 3, T**3 / 3))
        z = ndtri(np.clip(self.mid, 0.5, 999.5) / 1000)
        # price change (tenths of a cent) per unit of Kraken log return, at the market's own odds
        self.slope = 1000 * np.exp(-z * z / 2) / np.sqrt(2 * np.pi) / sd * np.minimum(1.0, T)
        moves = np.diff(self.s[self.pad - 1 :]) * np.concatenate([[0.0], self.slope[:-1]])
        seen = np.minimum((self.t - self.open) // STEP + 1, self.size - 1)  # a print counts from the next look on
        signed, volume = (
            fading(np.bincount(seen, v, self.size), FLOW[1]) for v in (np.where(self.buy, self.n, -self.n), self.n)
        )
        self.flow = signed / (volume + FLOW[2])  # -1 (all takers sell) to 1 (all buy)
        self.x = LEAD[0] * fading(moves, LEAD[1]) / self.half + FLOW[0] * self.flow
        one = SEC // STEP
        r = (self.s[self.pad :] - self.s[self.pad - one : -one]) / self.sd1
        last = np.maximum.accumulate(np.where(np.abs(r) > JUMP, np.arange(self.size), -(10**6)))
        self.jump_age = (np.arange(self.size) - last) * STEP / SEC

    def spot_return(self, at: np.ndarray, seconds: float) -> np.ndarray:
        """Kraken log return over the ``seconds`` before ``at``, in forecast standard deviations."""
        now = self.sp[np.maximum(np.searchsorted(self.st, at, side="right") - 1, 0)]
        then = self.sp[np.maximum(np.searchsorted(self.st, at - int(seconds * SEC), side="right") - 1, 0)]
        g = np.clip((at - self.open) // STEP, 0, self.size - 1)
        return (now - then) / (self.sd1[g] * np.sqrt(seconds))

    # ---- part A ---- #

    def absorption(self) -> np.ndarray:
        """Regression sums: the mid's next two seconds on past Kraken moves by age, and on taker flow."""
        at = np.arange(self.first + 200, self.size - 1, 2)
        at = at[(self.left[at] > 60) & (self.mid[at] > 100) & (self.mid[at] < 900)]
        now = self.pad + at
        x = np.column_stack(
            [
                *((self.s[now - a] - self.s[now - b]) * self.slope[at] for a, b in zip(AGES[:-1], AGES[1:])),
                self.flow[at] * self.half[at],
            ]
        )
        y = self.mid[np.minimum(at + 2 * SEC // STEP, self.size - 1)] - self.mid[at]
        return np.column_stack([x.T @ x, x.T @ y])

    # ---- part B ---- #

    def slices(self) -> np.ndarray:
        """Sums of contracts and maker's gains (cents) for every slice."""
        t, p, n, buy = self.t, self.p, self.n, self.buy
        side = np.where(buy, -1.0, 1.0)  # +1: the maker bought YES
        gain = np.empty((len(MEASURES), len(t)))
        gain[0] = 1.0
        gain[1] = side * (self.y - p) / 10
        for i, h in enumerate(HORIZONS):
            gain[2 + i] = side * (self.value_after(t, h) - p) / 10
        gain *= n

        early = t - USABLE_LAG
        lag = np.clip((early - self.open) // STEP, 0, self.size - 1)
        burst = np.flatnonzero(np.concatenate([[True], (np.diff(t) != 0) | (np.diff(buy.astype(int)) != 0)]))
        burst_size = np.repeat(np.add.reduceat(n, burst), np.diff(np.append(burst, len(t))))
        b2, a2 = quotes_two_sided(p, buy)
        spread = np.concatenate([[1], np.rint((a2 - b2)[:-1] / step_up(b2[:-1]))])
        run = np.cumsum(np.concatenate([[True], np.diff(self.bid) != 0]))
        traded = np.empty(len(t))
        for s in (True, False):  # contracts already traded at this price and side since it became best
            i = np.flatnonzero(buy == s)
            if len(i):
                total = np.cumsum(n[i]) - n[i]
                traded[i] = total - total[np.searchsorted(run[i], run[i], side="left")]
        paid = np.where(buy, 1000 - p, p)
        k = np.arange(len(t))
        elapsed = np.clip((t - self.open) / SEC, 10, 120)
        speed = ((k - np.searchsorted(t, t - 10 * SEC)) / 10 + 0.05) / (
            (k - np.searchsorted(t, t - 120 * SEC)) / elapsed + 0.05
        )
        ny = self.when.tz_convert("America/New_York")
        five = (-1.0, -0.25, 0.25, 1.0)
        tape5 = (self.mid[lag] - self.mid[np.maximum(lag - 5 * SEC // STEP, self.first)]) / (2 * self.half[lag])
        level = {
            "minutes left": bucket((self.close - t) / MINUTE, (1, 2, 5, 10)),
            "cheap side price": bucket(np.minimum(p, 1000 - p), (20, 50, 100, 200, 350)),
            "price the maker paid": bucket(paid, (20, 100, 300, 500, 700, 900, 980)),
            "apparent spread": np.clip(spread, 1, 3).astype(int) - 1,
            "order size (burst)": bucket(burst_size, (10, 100, 500, 2000)),
            "traded at this price before": bucket(traded, (100, 500, 2000, 10000)),
            "seconds since Kraken jump": bucket(self.jump_age[lag], (1, 3, 10, 30)),
            "Kraken last 1s": bucket(side * self.spot_return(early, 1), five),
            "Kraken last 5s": bucket(side * self.spot_return(early, 5), five),
            "Kraken last 30s": bucket(side * self.spot_return(early, 30), five),
            "Kraken last 1s, no lag": bucket(side * self.spot_return(t, 1), five),
            "fair value (tape + Kraken)": bucket(side * self.x[lag], (-0.3, -0.1, 0.1, 0.3)),
            "tape last 5s": bucket(side * tape5, (-1.5, -0.4, 0.4, 1.5)),
            "trading speed": bucket(speed, (0.5, 1, 2)),
            "hour (New York)": np.full(len(t), ny.hour // 3),
            "weekend": np.full(len(t), int(ny.dayofweek >= 5)),
        }
        out = np.zeros((N_SLICES, len(MEASURES)))
        for name, code in level.items():
            size = len(SLICES[name])
            for i in range(len(MEASURES)):
                out[OFFSET[name] : OFFSET[name] + size, i] = np.bincount(code, gain[i], size)
        return out

    # ---- part C ---- #

    def tally(self, signed: np.ndarray, price: np.ndarray) -> np.ndarray:
        """Contracts and gains (cents) by fill rule, time left and price paid."""
        used = np.flatnonzero(price > 0)
        out = np.zeros((len(FILL), len(LEFT_EDGES) - 1, len(ZONES), len(MEASURES)))
        t, q, s = self.t[used], price[used], signed[:, used]
        sign = np.sign(s.sum(axis=0))  # +1 bought YES, -1 sold YES (bought NO)
        gain = np.empty((len(MEASURES), len(used)))
        gain[0] = 1.0
        gain[1] = sign * (self.y - q) / 10
        for i, h in enumerate(HORIZONS):
            gain[2 + i] = sign * (self.value_after(t, h) - q) / 10
        when = bucket((self.close - t) / SEC, LEFT_EDGES[1:-1])
        zone = bucket(np.where(sign > 0, q, 1000 - q), ZONE_EDGES)
        where, size = when * len(ZONES) + zone, np.abs(s)
        for w in np.unique(where):
            m = where == w
            out[:, w // len(ZONES), w % len(ZONES)] = size[:, m] @ gain[:, m].T
        return out

    # ---- part D ---- #

    def money(
        self, guard: str, behind: int, delay: float, stop: int, zones: tuple[int, ...], size: float
    ) -> np.ndarray:
        """Per fill rule: contracts, dollars, positions and peak capital, with a position limit."""
        signed, price, _ = self.simulate(guard, behind, delay, size)
        sign = np.sign(signed.sum(axis=0))
        zone = bucket(np.where(sign > 0, price, 1000 - price), ZONE_EDGES)
        keep = (price > 0) & (self.close - self.t > stop * SEC) & np.isin(zone, zones)
        t, q, out = self.t[keep], price[keep] / 1000, np.zeros((len(MONEY_FILL), len(MONEY_STATS)))
        later = self.value_after(t, 60) / 1000
        for r, rule in enumerate(MONEY_FILL):
            f = within_limit(signed[FILL.index(rule)][keep], LIMIT * size)
            if not len(f):
                continue
            position = np.cumsum(f)
            yes, no = np.cumsum(np.maximum(f, 0)), np.cumsum(np.maximum(-f, 0))
            # a pair of YES and NO is netted by the exchange and returns its dollar at once
            outlay = np.cumsum(np.where(f > 0, q, 1 - q) * np.abs(f)) - np.minimum(yes, no)
            capital = max(outlay.max(), 0.0) + size  # plus the collateral of the two resting orders
            out[r] = [
                np.abs(f).sum(),
                f @ (self.y / 1000 - q),
                f @ (later - q),
                position[-1],
                np.abs(position).max(),
                capital,
            ]
        return out

    # ---- part E ---- #

    def joins(self) -> np.ndarray:
        """An order that joins the best price seen at a full minute and rests for 60 seconds.

        By minute (1-14), side (buys YES, buys NO) and delay: our price, the price of taking when
        the order arrives and one minute later, contracts traded at our price while the order
        rested, was the price touched, did it run through.  The last three are NaN when the order
        would have crossed the market on arrival.
        """
        out = np.full((14, 2, len(JOIN_DELAYS), 6), np.nan)
        for k in range(1, 15):
            g = k * MINUTE // STEP
            if g < self.first:
                continue
            for d, delay in enumerate(JOIN_DELAYS):
                now = g + int(delay * SEC) // STEP
                later = min(now + MINUTE // STEP, self.size - 1)
                a, b = np.searchsorted(self.t, self.grid[[now, later]])
                p, n, buy = self.p[a:b], self.n[a:b], self.buy[a:b]
                sides = ((self.gb[g], self.ga, 1, ~buy), (self.ga[g], self.gb, -1, buy))
                for s, (q, other, sign, hits) in enumerate(sides):
                    if not 0 < q < 1000:
                        continue
                    own = (
                        (q, other[now], other[later])
                        if sign > 0
                        else (1000 - q, 1000 - other[now], 1000 - other[later])
                    )
                    out[k - 1, s, d, :3] = own
                    if own[0] < own[1]:
                        beyond = sign * (q - p) > 0
                        until = int(np.argmax(beyond)) if beyond.any() else len(p)
                        traded = n[:until][(p[:until] == q) & hits[:until]].sum()
                        out[k - 1, s, d, 3:] = traded, (sign * (q - p) >= 0).any(), beyond.any()
        return out


# --------------------------------------------------------------------------- #
# Per-window work, cached
# --------------------------------------------------------------------------- #


def main_grid(w: Window) -> dict[str, np.ndarray]:
    bots = np.empty((len(BOTS), len(FILL), len(LEFT_EDGES) - 1, len(ZONES), len(KEEP)), dtype=np.float32)
    messages = np.empty(len(BOTS))
    for i, (guard, behind, delay) in enumerate(BOTS):
        signed, price, messages[i] = w.simulate(guard, behind, delay, SIZE)
        bots[i] = w.tally(signed, price)[..., KEEP]
    check = np.full((15, 7), np.nan)
    check[: len(w.check)] = w.check[:15]
    prints = np.array([len(w.t), w.n.sum()])
    return {
        "slices": w.slices(),
        "absorption": w.absorption(),
        "bots": bots,
        "messages": messages,
        "check": check,
        "joins": w.joins(),
        "prints": prints,
    }


def money_grid(w: Window) -> dict[str, np.ndarray]:
    return {"money": np.stack([[w.money(*bot, size) for size in SIZES] for bot in MONEY.values()])}


SHARED = (
    Stretch,
    Window,
    fills,
    capped,
    fading,
    shifted,
    bucket,
    within_limit,
    quotes_two_sided,
    quotes_last_print,
    step_up,
    step_down,
)
SETTINGS = (FILL, ZONE_EDGES, LEAD, FLOW, JUMP, JUMP_PAUSE, CALM, STEP, USABLE_LAG, JOIN_DELAYS)


def cached(
    ws: Windows, name: str, work: Callable[[Window], dict[str, np.ndarray]], settings: object, limit: int | None
) -> tuple[pd.DataFrame, dict[str, np.ndarray]]:
    """Run ``work`` on windows not seen before; return the results of all windows."""
    code = "".join(inspect.getsource(x) for x in (*SHARED, work)) + repr((settings, SETTINGS))
    folder, began = CACHE / f"{name}-{hashlib.sha1(code.encode()).hexdigest()[:10]}", time.monotonic()
    folder.mkdir(parents=True, exist_ok=True)
    have = {t for f in folder.glob("batch-*.npz") for t in np.load(f)["ticker"].tolist()}
    usable = [t for t in ws.tickers if t in ws.var.index and np.isfinite(ws.var.loc[t]).all()]
    by_part: dict[str, list[str]] = {}
    for t in [t for t in usable if t not in have][:limit]:
        by_part.setdefault(ws.tape_part[t], []).append(t)
    for part, tickers in by_part.items():
        tapes = split(part, ["time", "yes_mills", "count", "taker_yes"])
        rows = [work(ws.build(t, tapes[t])) for t in tickers]
        stacked = {k: np.stack([r[k] for r in rows]) for k in rows[0]}
        np.savez_compressed(folder / f"batch-{time.time_ns()}.npz", ticker=np.array(tickers), **stacked)
        print(f"  {name}: {len(tickers)} new windows, {time.monotonic() - began:.0f}s", flush=True)
    loaded = [dict(np.load(f)) for f in sorted(folder.glob("batch-*.npz"))]
    data = {k: np.concatenate([x[k] for x in loaded]) for k in loaded[0]}
    meta = ws.meta.loc[data.pop("ticker"), ["open_time", "close_time", "result"]].copy()
    meta["day"], meta["late"] = meta["close_time"].dt.floor("D"), meta["close_time"] >= SPLIT
    return meta, data


# --------------------------------------------------------------------------- #
# Statistics: ratio of sums, errors clustered by day
# --------------------------------------------------------------------------- #


def ratio(gain: np.ndarray, n: np.ndarray, day: np.ndarray) -> tuple[float, float, float]:
    """Gain per contract, its 95% margin, and t."""
    if n.sum() <= 0:
        return np.nan, np.nan, np.nan
    r = gain.sum() / n.sum()
    se = c.clustered(gain - r * n, day)["se"] / n.mean()
    return r, 1.96 * se, (r / se if se > 0 else np.nan)


def ratios(gain: np.ndarray, n: np.ndarray, day: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """``ratio`` for many columns at once: gain per contract and t."""
    code, days = pd.factorize(day)
    total = n.sum(axis=0)
    with np.errstate(divide="ignore", invalid="ignore"):
        r = gain.sum(axis=0) / total
        sums = np.zeros((len(days), gain.shape[1]))
        np.add.at(sums, code, gain - r * n)
        se = np.sqrt((sums**2).sum(axis=0) * len(days) / max(len(days) - 1, 1)) / total
        return r, r / se


def cell(gain: np.ndarray, n: np.ndarray, day: np.ndarray) -> str:
    r, m, _ = ratio(np.asarray(gain, dtype=float), np.asarray(n, dtype=float), np.asarray(day))
    return "-" if not np.isfinite(r) else f"{r:+.2f} ±{m:.2f}"


def show(title: str, rows: list[dict] | pd.DataFrame) -> None:
    print(f"\n== {title}")
    print(pd.DataFrame(rows).to_string(index=False))


# --------------------------------------------------------------------------- #
# Reports A and B
# --------------------------------------------------------------------------- #


def report_quotes(data: dict[str, np.ndarray], late: np.ndarray) -> None:
    q = data["check"].reshape(-1, 7)
    q = q[np.isfinite(q[:, 0])]
    step = np.where((q[:, 1] < 100) | (q[:, 1] >= 900), 1, 10)
    rows = []
    for name, b, a in (("around the last print (used)", 3, 4), ("last taker buy and last taker sell", 5, 6)):
        bid_ok, ask_ok = q[:, b] == q[:, 1], q[:, a] == q[:, 2]
        gap = np.abs(q[:, b] + q[:, a] - q[:, 1] - q[:, 2]) / 2
        rows.append(
            {
                "estimate": name,
                "minute quotes checked": len(q),
                "bid exact": f"{bid_ok.mean():.1%}",
                "ask exact": f"{ask_ok.mean():.1%}",
                "both exact": f"{(bid_ok & ask_ok).mean():.1%}",
                "mid within 1 step": f"{(gap <= step).mean():.1%}",
                "mean error of mid, c": f"{gap.mean() / 10:.3f}",
            }
        )
    show("A1 best bid and ask rebuilt from the tape, against minute candles", rows)
    spread = np.rint((q[:, 2] - q[:, 1]) / step)
    print(
        f"true spread at those minutes: 1 step {np.mean(spread == 1):.1%}, "
        f"2 steps {np.mean(spread == 2):.1%}, wider {np.mean(spread > 2):.1%}"
    )
    rows = []
    for name, m in (("April-August", ~late), ("September-December", late)):
        s = data["absorption"][m].sum(axis=0)
        b = np.linalg.solve(s[:, :-1], s[:, -1])
        rows.append(
            {
                "period": name,
                **{
                    f"{lo * STEP / SEC:g}-{hi * STEP / SEC:g}s old": f"{100 * v:.0f}%"
                    for lo, hi, v in zip(AGES[:-1], AGES[1:], b)
                },
                "latest takers all one way": f"{b[-1]:+.2f} half steps",
            }
        )
    show(
        "A2 what still moves the Kalshi mid within the next 2 seconds: "
        "share of a Kraken move by its age, and the latest takers' direction",
        rows,
    )


def report_average(meta: pd.DataFrame, data: dict[str, np.ndarray]) -> None:
    s, day, late = data["slices"], meta["day"].to_numpy(), meta["late"].to_numpy()
    total = s[:, : len(SLICES["minutes left"])].sum(axis=1)
    rows = []
    for name, m in (("all", np.ones(len(s), bool)), ("April-August", ~late), ("September-December", late)):
        x = total[m]
        rows.append(
            {
                "period": name,
                "windows": len(x),
                "contracts M": f"{x[:, 0].sum() / 1e6:.0f}",
                **{
                    k: cell(x[:, i], x[:, 0], day[m])
                    for i, k in ((2, "after 1s"), (3, "after 10s"), (4, "after 60s"), (1, "settled"))
                },
            }
        )
    show("B1 average resting order, cents per contract", rows)
    rows, keep = [], []
    for name, labels in SLICES.items():
        for j, label in enumerate(labels):
            x = s[:, OFFSET[name] + j]
            v = {
                (k, h): ratio(x[m, i], x[m, 0], day[m])
                for i, k in ((4, "60s"), (1, "settled"))
                for h, m in (("all", slice(None)), ("Apr-Aug", ~late), ("Sep-Dec", late))
            }
            text = {f"{k} {h}": "-" if not np.isfinite(r[0]) else f"{r[0]:+.2f} ±{r[1]:.2f}" for (k, h), r in v.items()}
            row = {
                "condition": name,
                "level": label,
                "share": f"{x[:, 0].sum() / total[:, 0].sum():.0%}",
                "after 1s": cell(x[:, 2], x[:, 0], day),
                "after 10s": cell(x[:, 3], x[:, 0], day),
                **text,
            }
            rows.append(row)
            if all(v[k, h][0] > 0 for k in ("60s", "settled") for h in ("Apr-Aug", "Sep-Dec")):
                keep.append(
                    {
                        "condition": name,
                        "level": label,
                        "share": row["share"],
                        **text,
                        "t 60s": f"{v['60s', 'all'][2]:.1f}",
                        "t settled": f"{v['settled', 'all'][2]:.1f}",
                        "windows lost": int((x[:, 1] < 0).sum()),
                    }
                )
    show(f"B2 average resting order by condition ({N_SLICES} slices)", rows)
    show("B3 slices that are positive in both halves, after 60 seconds and at settlement", keep)


# --------------------------------------------------------------------------- #
# Report C
# --------------------------------------------------------------------------- #

N, SETTLED, D60 = KEEP.index(0), KEEP.index(1), KEEP.index(4)
SHOWN = ("touch", "queue 500", "queue 2,000", "through")


def two_values(x: np.ndarray, day: np.ndarray) -> dict[str, str]:
    """After 60 seconds and at settlement under the four main fill rules; x: windows x rules x measures."""
    return {
        f"{r}, {name}": cell(x[:, FILL.index(r), k], x[:, FILL.index(r), N], day)
        for r in SHOWN
        for name, k in (("60s", D60), ("settled", SETTLED))
    }


def break_even(x: np.ndarray, k: int) -> float:
    """Contracts that may be ahead of the order before measure ``k`` turns negative (interpolated)."""
    rules = [(0, 0)] + [(int(r.split()[1].replace(",", "")), j) for j, r in enumerate(FILL) if r.startswith("queue")]
    total = x.sum(axis=0)
    before = (0, 0.0)
    for ahead, j in rules:  # "touch" is a queue of zero
        gain = total[j, k] / total[j, N]
        if gain < 0:
            return before[0] + (ahead - before[0]) * before[1] / (before[1] - gain)
        before = (ahead, gain)
    return np.inf


def break_even_queue(x: np.ndarray, k: int) -> str:
    q = break_even(x, k)
    return "none" if q == 0 else "over 10,000" if np.isinf(q) else f"{q:,.0f}"


def report_bots(meta: pd.DataFrame, data: dict[str, np.ndarray], all_windows: pd.DataFrame) -> int:
    day, late, b = meta["day"].to_numpy(), meta["late"].to_numpy(), data["bots"]
    everything = b.sum(axis=(3, 4), dtype=float)
    one_behind = (("always", 1, 0.25), ("calm", 1, 0.25), ("x>-0.1", 1, 0.25))
    for title, k in (("after 60 seconds", D60), ("at settlement", SETTLED)):
        rows = []
        for i, (guard, behind, delay) in enumerate(BOTS):
            if behind and guard != "once a minute" and (guard, behind, delay) not in one_behind:
                continue
            x = everything[:, i]
            rows.append(
                {
                    "quotes": guard,
                    "behind": behind,
                    "delay s": delay,
                    "contracts/window": f"{x[:, FILL.index('share 2,000'), N].mean():,.0f}",
                    **{r: cell(x[:, j, k], x[:, j, N], day) for j, r in enumerate(FILL)},
                    "breaks even with ahead": break_even_queue(x, k),
                }
            )
        show(
            f"C1 bots with {SIZE}-contract orders, cents per contract {title} "
            "(contracts/window under share 2,000; delays of 0 s and less are impossible)",
            rows,
        )

    chosen = [
        BOTS.index(x)
        for x in (
            ("always", 0, 0.25),
            ("calm", 0, 0.25),
            ("x>-0.1", 0, 0.25),
            ("x>0.1", 0, 0.25),
            ("once a minute", 0, 5.0),
        )
    ]
    halves = (("Apr-Aug", ~late), ("Sep-Dec", late))
    show(
        "C2 the two halves",
        [
            {"quotes": BOTS[i][0], "delay s": BOTS[i][2], "period": h, **two_values(everything[m, i], day[m])}
            for i in chosen
            for h, m in halves
        ],
    )

    rows = []
    for i in (chosen[0], chosen[2]):
        by_time, by_price = b[:, i].sum(axis=3, dtype=float), b[:, i].sum(axis=2, dtype=float)
        parts = [
            (f"{lo // 60}-{hi // 60} min left", by_time[:, :, j])
            for j, (lo, hi) in enumerate(zip(LEFT_EDGES[:-1], LEFT_EDGES[1:]))
        ]
        parts += [("paid " + z, by_price[:, :, j]) for j, z in enumerate(ZONES)]
        rows += [
            {
                "quotes": BOTS[i][0],
                "where": where,
                **two_values(x, day),
                **{
                    f"breaks even with ahead, {m}": break_even_queue(x, k)
                    for m, k in (("60s", D60), ("settled", SETTLED))
                },
            }
            for where, x in parts
        ]
    show("C3 where the 0.25 s bots win and lose", rows)
    seen = first_windows(meta)
    tried = report_ranking(b, day, late, ~meta.index.isin(seen)) + report_late_cheap_side(meta, b, seen, all_windows)

    # already counted among the strategies of report_ranking
    rows = []
    for i in (chosen[0], chosen[2], chosen[3]):
        for j, stop in enumerate(LEFT_EDGES[:4]):
            x = b[:, i][:, :, j:].sum(axis=(2, 3), dtype=float)
            contracts = f"{x[:, FILL.index('share 2,000'), N].mean():,.0f}"
            key = {"quotes": BOTS[i][0], "stops s before the close": stop, "contracts/window": contracts}
            rows.append({**key, **two_values(x, day)})
    show("C9 the 0.25 s bots when they stop quoting before the close", rows)

    rows = []
    for guard in GUARDS:
        row = {"quotes": guard}
        for lo, hi in ((120, 900), (120, 300), (300, 600), (600, 900)):
            span = slice(LEFT_EDGES.index(lo), LEFT_EDGES.index(hi))
            worse = {}
            for d in DELAYS:
                x = b[:, BOTS.index((guard, 0, d))][:, :, span].sum(axis=(2, 3), dtype=float)
                worse[d] = min(break_even(x, D60), break_even(x, SETTLED))
            best = max(worse, key=worse.get)
            row[f"{lo // 60}-{hi // 60} min left"] = f"{worse[best]:,.0f} ({best:g} s)"
        rows.append(row)
    show("C10 contracts that may be ahead before one of the two measures turns negative; best delay of each rule", rows)
    speeds = [
        f"{BOTS[i][0]} {data['messages'][:, i].mean() / 900:.1f}"
        for i in range(0, len(GUARDS) * len(LEVELS) * len(DELAYS), len(LEVELS) * len(DELAYS))
    ]
    print(f"\norder messages per second at 0.1 s delay, one step or none behind: {', '.join(speeds)}")
    return tried


def first_windows(meta: pd.DataFrame) -> list[str]:
    """The first SEEN windows of the random download order."""
    path = c.DATA / "spot/kraken_windows/ledger.jsonl"
    arrived = dict.fromkeys(json.loads(x)["ticker"] for x in path.read_text().splitlines())
    return [t for t in arrived if t in meta.index][:SEEN]


def strategies(b: np.ndarray) -> Iterator[tuple[str, str, str, np.ndarray]]:
    """Every part of the window x price range, with sums by window x (quoting rule, fill rule) x measure."""
    zones = {"all prices": range(len(ZONES)), **{z: [j] for j, z in enumerate(ZONES)}, "above 90c": [3, 4]}
    spans = {
        (f"until {s} s before the close" if s else "until the close"): ("open to stop time", slice(j, None))
        for j, s in enumerate(LEFT_EDGES[:4])
    }
    spans |= {
        f"{lo // 60}-{hi // 60} min left": ("one stretch only", slice(j, j + 1))
        for j, (lo, hi) in enumerate(zip(LEFT_EDGES[:-1], LEFT_EDGES[1:]))
    }
    b = b[:, :N_RULES_TRIED][:, :, [FILL.index(r) for r in JUDGED_UNDER]]
    for when, (family, span) in spans.items():
        for zone, z in zones.items():
            x = b[:, :, :, span][:, :, :, :, list(z)].sum(axis=(3, 4), dtype=float)
            yield family, when, zone, x.reshape(len(b), -1, len(KEEP))


def report_ranking(b: np.ndarray, day: np.ndarray, late: np.ndarray, fresh: np.ndarray) -> int:
    """Every quoting rule x part of the window x price range, ranked by the weaker of its two t values.

    Bids on heavy favourites win a little almost always and lose a lot now and then.  A sample
    without such losses gives absurdly high t values, so rules need MIN_LOSSES of each to be judged.
    """
    names = pd.DataFrame(
        [(*bot, r) for bot in BOTS[:N_RULES_TRIED] for r in JUDGED_UNDER],
        columns=["quotes", "behind", "delay s", "fill rule"],
    )

    def judged(x: np.ndarray) -> np.ndarray:
        g = x[..., SETTLED]
        return np.minimum((g < 0).sum(axis=0), (g > 0).sum(axis=0)) >= MIN_LOSSES

    frames = []
    for family, when, zone, x in strategies(b):
        a, ta = ratios(x[..., D60], x[..., N], day)
        s, ts = ratios(x[..., SETTLED], x[..., N], day)
        parts = [ratios(x[m][..., k], x[m][..., N], day[m])[0] for m in (~late, late) for k in (D60, SETTLED)]
        early = [ratios(x[~fresh][..., k], x[~fresh][..., N], day[~fresh])[1] for k in (D60, SETTLED)]
        later = [x[fresh][..., k].sum(axis=0) > 0 for k in (D60, SETTLED)]
        frames.append(
            names.assign(
                **{
                    "quoting": family,
                    "when": when,
                    "prices": zone,
                    "contracts/window": x[..., N].mean(axis=0).round(),
                    "60s": a,
                    "t 60s": ta,
                    "settled": s,
                    "t settled": ts,
                    "weaker t": np.minimum(ta, ts),
                    "both halves": np.min(parts, axis=0) > 0,
                    "judged": judged(x),
                    "early t": np.where(judged(x[~fresh]), np.minimum(*early), np.nan),
                    "later": np.logical_and(*later),
                    "column": range(len(names)),
                }
            )
        )
    f = pd.concat(frames, ignore_index=True)
    print(
        f"\n{N_RULES_TRIED} quoting rules x {f['when'].nunique()} parts of the window x {f['prices'].nunique()} "
        f"price ranges = {len(f) // len(JUDGED_UNDER):,} strategies, each under {len(JUDGED_UNDER)} fill rules"
    )
    rows = []
    for (family, r), g in f.groupby(["quoting", "fill rule"], sort=False):
        ok = g[g["judged"]]
        rows.append(
            {
                "quoting": family,
                "fill rule": r,
                "strategies": len(g),
                "too few losses to judge": len(g) - len(ok),
                "positive after 60s": f"{(ok['60s'] > 0).mean():.0%}",
                "positive settled": f"{(ok['settled'] > 0).mean():.0%}",
                "positive in both halves on both": f"{ok['both halves'].mean():.1%}",
                "best weaker t": round(ok["weaker t"].max(), 2),
                "t > 3 on both": int((ok["weaker t"] > 3).sum()),
            }
        )
    show("C4 how many of them look good", rows)
    for family, r in (
        ("open to stop time", "queue 500"),
        ("open to stop time", "queue 2,000"),
        ("one stretch only", "queue 500"),
        ("one stretch only", "queue 2,000"),
    ):
        best = f[(f["quoting"] == family) & (f["fill rule"] == r) & f["judged"]]
        show(
            f"C5 the best of them, {family}, '{r}', by the weaker of the two t values",
            best.sort_values("weaker t", ascending=False)
            .drop(columns=["quoting", "fill rule", "judged", "early t", "later", "column"])
            .head(6)
            .round(2),
        )

    # choose on the first SEEN windows, then look at what the chosen ones did on the windows that came later
    rows = []
    for r in JUDGED_UNDER if fresh.sum() >= 100 else ():
        g = f[(f["fill rule"] == r) & f["early t"].notna()]
        for label, best in (("the 20 best", g.nlargest(20, "early t")), ("all with t above 1", g[g["early t"] > 1])):
            picked = {k: x["column"].to_list() for k, x in best.groupby(["when", "prices"])}
            total = sum(x[:, picked[w, p]].sum(axis=1) for _, w, p, x in strategies(b) if (w, p) in picked)
            row = {"fill rule": r, "chosen": label, "how many": len(best)}
            for sample, m in ((f"first {SEEN}", ~fresh), ("later", fresh)):
                for name, k in (("60s", D60), ("settled", SETTLED)):
                    row[f"{sample}, {name}"] = cell(total[m, k], total[m, N], day[m])
            row["still positive later"] = f"{best['later'].mean():.0%}"
            row["of all strategies positive later"] = f"{g['later'].mean():.0%}"
            rows.append(row)
    if rows:
        show(f"C8 chosen by the weaker t on the first {SEEN} windows, tried on the {fresh.sum()} that came later", rows)
    return len(f) // len(JUDGED_UNDER)


def report_late_cheap_side(meta: pd.DataFrame, b: np.ndarray, seen: list[str], all_windows: pd.DataFrame) -> int:
    """On the first SEEN windows the best strategies bid for the 10-50c side with 1-2 minutes left.  Does it last?"""
    fresh = ~meta.index.isin(seen)
    day, rows = meta["day"].to_numpy(), []
    for bot in LATE_BOTS:
        for zone in ("10-50c", "50-90c"):
            x = b[:, BOTS.index(bot), FILL.index("queue 2,000"), LEFT_EDGES.index(60), ZONES.index(zone)].astype(float)
            for sample, m in ((f"first {SEEN}", ~fresh), ("arrived later", fresh), ("all", fresh | ~fresh)):
                y, d = x[m & (x[:, N] > 0)], day[m & (x[:, N] > 0)]
                if len(y) < 10:
                    continue
                rows.append(
                    {
                        "quotes": bot[0],
                        "behind": bot[1],
                        "delay s": bot[2],
                        "paid": zone,
                        "windows": sample,
                        "of them traded": len(y),
                        "contracts/window": f"{y[:, N].mean():,.0f}",
                        "after 60s": cell(y[:, D60], y[:, N], d),
                        "settled": cell(y[:, SETTLED], y[:, N], d),
                        "t settled": round(ratio(y[:, SETTLED], y[:, N], d)[2], 1),
                        "settled, each window counts once": cell(y[:, SETTLED] / y[:, N], np.ones(len(y)), d),
                    }
                )
    show("C6 quoting with 1-2 minutes left, queue 2,000: windows on which it was found, and later arrivals", rows)

    # The same question on ten times as many windows, none of which took part in finding it.  A bot's
    # gain counts every contract, so if C5 were right, the cheap side would beat its price most of
    # all when each window is weighted by its activity (contracts traded in the minute just ended).
    q = load_candles()
    q = q[~q["ticker"].isin(seen)].merge(all_windows.reset_index()[["ticker", "open_time", "result"]], on="ticker")
    q["left"] = 15 - ((q["end_period_ts"] - q["open_time"]) / pd.Timedelta(minutes=1)).round().astype(int)
    q = q[(q["yes_bid_close"] > 0) & (q["yes_ask_close"] < 1) & q["left"].between(1, 3)]
    mid = (q["yes_bid_close"] + q["yes_ask_close"]) / 2
    yes = (mid <= 0.5).to_numpy()  # is YES the cheap side?
    ask = np.where(yes, q["yes_ask_close"], 1 - q["yes_bid_close"])
    won = 100.0 * ((q["result"] == "yes").to_numpy(dtype=bool) == yes)
    q = q.assign(cheap=100 * np.where(yes, mid, 1 - mid), day=q["end_period_ts"].dt.floor("D"))
    q = q.assign(edge=won - q["cheap"], take=won - 100 * ask - 100 * c.taker_fee(ask), one=1.0)
    rows = []
    for left in (3, 2, 1):
        for lo, hi in ((10, 50), (10, 30), (30, 50)):
            g = q[(q["left"] == left) & q["cheap"].between(lo, hi)]
            rows.append(
                {
                    "minutes left": left,
                    "cheap side at": f"{lo}-{hi}c",
                    "windows": f"{len(g):,}",
                    "win rate - mid": cell(g["edge"], g["one"], g["day"]),
                    "weighted by activity": cell(g["edge"] * g["volume"], g["volume"], g["day"]),
                    "taking, after the fee": cell(g["take"], g["one"], g["day"]),
                }
            )
    show(f"C7 the cheap side late in the window, minute candles without the first {SEEN} windows", rows)
    return len(rows)


# --------------------------------------------------------------------------- #
# Report D
# --------------------------------------------------------------------------- #


def report_money(meta: pd.DataFrame, data: dict[str, np.ndarray]) -> None:
    m, day = data["money"], meta["day"].to_numpy()
    draws = np.random.default_rng(0).integers(0, len(m), size=(4000, PER_DAY))
    rows = []
    for b, name in enumerate(MONEY):
        for s, size in enumerate(SIZES):
            for r, rule in enumerate(MONEY_FILL):
                if size != 50 and rule in ("queue 500", "share 2,000"):
                    continue
                x = dict(zip(MONEY_STATS, m[:, b, s, r].T))
                settled, minute = x["settled $"], x["after 60s $"]
                days = settled[draws].sum(axis=1)
                margin = 1.96 * c.clustered(settled, day)["se"] * PER_DAY
                rows.append(
                    {
                        "bot": name,
                        "size": size,
                        "fill rule": rule,
                        "contracts/day": f"{x['contracts'].mean() * PER_DAY:,.0f}",
                        "c each, 60s": cell(100 * minute, x["contracts"], day),
                        "c each, settled": cell(100 * settled, x["contracts"], day),
                        "$/day, 60s": f"{minute.mean() * PER_DAY:,.0f}",
                        "$/day, settled": f"{settled.mean() * PER_DAY:,.0f} ±{margin:,.0f}",
                        "at close": f"{np.abs(x['position at close']).mean():,.0f}",
                        "worst window $": f"{settled.min():,.0f}",
                        "1-in-20 day $": f"{np.quantile(days, 0.05):,.0f}",
                        "1-in-100 day $": f"{np.quantile(days, 0.01):,.0f}",
                        "losing days": f"{(days < 0).mean():.0%}",
                        "capital $": f"{np.quantile(x['capital $'], 0.95):,.0f}",
                    }
                )
    show(
        f"D1 money: net position capped at {LIMIT} orders; a day is {PER_DAY} windows drawn at random; "
        "'at close' is the mean net position held into settlement; capital covers 95% of windows",
        rows,
    )


# --------------------------------------------------------------------------- #
# Report E: larger samples
# --------------------------------------------------------------------------- #


def report_exchange_sample(meta: pd.DataFrame) -> None:
    """Short stretches of trading at random instants, August to mid November; no Kraken here."""
    f = pd.concat(
        [pd.read_parquet(p) for p in sorted((c.DATA / "kalshi/exchange/slices").glob("part-*.parquet"))],
        ignore_index=True,
    )
    f["ticker"] = f["ticker"].astype(str)
    f = f[f["ticker"].str.startswith("KXBTC15M-") & f["ticker"].isin(meta.index)]
    delays, horizons, rules = (
        (0.1, 0.25, 0.5, 1.0),
        (1, 3),
        ("touch", "queue 50", "queue 200", "queue 500", "queue 2,000", "share 2,000", "through"),
    )

    def values(w: Stretch, signed: np.ndarray, price: np.ndarray) -> list[float]:
        """Contracts and gain after each horizon, for fills whose horizon lies inside the stretch."""
        out = []
        for h in horizons:
            known = w.t + h * SEC < w.close
            out += [np.abs(signed[known]).sum(), (signed * (w.value_after(w.t, h) - price) / 10)[known].sum()]
        return out

    rows = []
    for (at, ticker), g in f.groupby(["at", "ticker"], sort=False):
        t = micros(g["time"])
        if len(g) < 20 or t.max() - t.min() < 2 * SEC:
            continue
        w = Stretch(g, t.min() // STEP * STEP, t.max() + 1, meta.at[ticker, "result"] == "yes")
        close = meta.at[ticker, "close_time"]
        key = (close.floor("D"), (close.timestamp() - at) / 60)
        rows.append((*key, 0.0, "average", *values(w, np.where(w.buy, -w.n, w.n), w.p)))
        for delay in delays:
            signed, price, _ = w.simulate("always", 0, delay, SIZE)
            fresh = w.t >= w.open + (1 + delay) * SEC  # quotes need a second of tape first
            rows += [(*key, delay, r, *values(w, signed[FILL.index(r)] * fresh, price)) for r in rules]
    x = pd.DataFrame(
        rows, columns=["day", "left", "delay", "rule", *[f"{k}{h}" for h in horizons for k in ("n", "gain")]]
    )
    x["when"] = pd.cut(x["left"], [-1, 2, 5, 10, 15.1], labels=["0-2", "2-5", "5-10", "10-15"])

    def gains(g: pd.DataFrame) -> dict[str, str]:
        return {f"after {h}s": cell(g[f"gain{h}"], g[f"n{h}"], g["day"]) for h in horizons}

    a = x[x["rule"] == "average"]
    groups = [
        ("all", a),
        ("August", a[a["day"] < SPLIT]),
        ("September to mid November", a[a["day"] >= SPLIT]),
        *[(f"{k} min left", g) for k, g in a.groupby("when", observed=True)],
    ]
    show(
        "E1 exchange-wide sample, average resting order, cents per contract",
        [
            {"which": name, "instants": len(g), "contracts M": f"{g['n1'].sum() / 1e6:.1f}", **gains(g)}
            for name, g in groups
        ],
    )
    rows = []
    for (delay, h), g in ((k, x[x["delay"] == k[0]]) for k in ((d, h) for h in horizons for d in delays)):
        rows.append(
            {
                "delay s": delay,
                "valued after s": h,
                **{r: cell(y[f"gain{h}"], y[f"n{h}"], y["day"]) for r in rules for y in [g[g["rule"] == r]]},
            }
        )
    show("E2 exchange-wide sample, bot that quotes all the time", rows)


BANDS = ("<2c", "2-10c", "10-30c", "30-50c", "50-70c", "70-90c", "90-98c", "98c+")
BAND_EDGES = (0, 20, 100, 300, 500, 700, 901, 980, 1000)


def middle_share(joins: np.ndarray) -> pd.DataFrame:
    """How often an order fills whose price is touched but not run through, by queue ahead (from tapes)."""
    rows = []
    for d, delay in enumerate(JOIN_DELAYS):
        paid, traded, touched, through = (joins[:, :, :, d, i][np.isfinite(joins[:, :, :, d, 5])] for i in (0, 3, 4, 5))
        sent = np.isfinite(joins[:, :, :, d, 0]).sum()
        for zone, m in (
            ("10c to 90c", (paid >= 100) & (paid <= 900)),
            ("below 10c, above 90c", (paid < 100) | (paid > 900)),
        ):
            only = m & (touched == 1) & (through == 0)
            rows.append(
                {
                    "delay s": delay,
                    "price": zone,
                    "orders": int(m.sum()),
                    "rejected on arrival": 1 - len(paid) / sent,
                    "price ran through": (through[m] == 1).mean(),
                    "touched only": only.sum() / m.sum(),
                    "never touched": (touched[m] == 0).mean(),
                    **{q: (traded[only] > q).mean() for q in (50, 200, 500, 2000, 10000)},
                }
            )
    return pd.DataFrame(rows)


def taking(p: np.ndarray) -> np.ndarray:
    """Cents paid for buying at once at price ``p`` (tenths of a cent), taker fee included."""
    return p / 10 + np.where(p < 1000, 100 * c.taker_fee(np.nan_to_num(p) / 1000), 0)


def filled(joins: np.ndarray) -> dict[str, np.ndarray]:
    """Was a one-minute order filled?  By fill rule, from the output of ``Window.joins``."""
    traded, touched, through = joins[..., 3], joins[..., 4], joins[..., 5]
    by_queue = {f"queue {q:,}": (through == 1) | (traded > q) for q in (500, 2000, 10000)}
    return {"touch": touched == 1, **by_queue, "through": through == 1}


def report_lead_on_tapes(meta: pd.DataFrame, joins: np.ndarray) -> None:
    """The best and the worst cell of E5 once more, on the tapes: they reach back to April and allow a delay."""
    x = joins[:, 11:13]  # 3 and 2 minutes before the close
    ours, now, won = x[..., 0], x[..., 1], np.empty(x.shape[:-1])
    won[:, :, 0] = (meta["result"] == "yes").to_numpy()[:, None, None]
    won[:, :, 1] = 1 - won[:, :, 0]
    mid = (ours + now[..., :1]) / 2  # at the full minute, whatever the delay
    day = np.broadcast_to(meta["day"].to_numpy()[:, None, None, None], ours.shape)
    late = np.broadcast_to(meta["late"].to_numpy()[:, None, None, None], ours.shape)
    delay = np.broadcast_to(JOIN_DELAYS, ours.shape)
    rows = []
    for paid, lo, hi in (("10-30c", 100, 300), ("70-90c", 700, 901)):
        for period, half in (("April-August", ~late), ("September-December", late)):
            for d in (0.0, 5.0):
                m = (ours >= lo) & (ours < hi) & half & (delay == d) & (now < 1000)

                def gain(price: np.ndarray, which: np.ndarray) -> str:
                    return cell((100 * won - price)[which], np.ones(which.sum()), day[which])

                row = {"paid": paid, "period": period, "delay s": d, "orders": f"{m.sum():,}"}
                row["win rate - mid"] = gain(mid / 10, m)
                row |= {r: gain(ours / 10, m & hit) for r, hit in filled(x).items() if r in SHOWN}
                rows.append({**row, "taking instead": gain(taking(now), m)})
    show("E8 the best and the worst cell of E5 (2-3 min left) on the tapes, held to settlement", rows)


def report_resting_first(meta: pd.DataFrame, joins: np.ndarray) -> None:
    """Somebody who wants to buy anyway: rest at the best price for up to a minute, else take.

    Compared order by order with taking at once, so the outcome of the window cancels.  Both orders
    arrive after the same delay.  A limit order that would cross on arrival simply takes: no saving.
    """
    x = joins[:, :13]  # an order from minute 14 has no later minute in which to take
    ours, now, later = x[..., 0], x[..., 1], x[..., 2]
    known = np.isfinite(ours) & (now < 1000)
    saved = {
        r: np.where(ours < now, taking(now) - np.where(hit, ours / 10, taking(later)), 0.0)
        for r, hit in filled(x).items()
    }
    delay = np.broadcast_to(JOIN_DELAYS, known.shape)
    minute = np.broadcast_to(np.arange(1, 14)[:, None, None], known.shape)
    day, late = meta["day"].to_numpy(), meta["late"].to_numpy()

    def line(key: dict, orders: np.ndarray, windows: np.ndarray | slice = slice(None)) -> dict:
        m = known & orders
        n = m.sum(axis=(1, 2, 3))[windows]
        return {
            **key,
            "orders": f"{n.sum():,}",
            **{r: cell(np.where(m, s, 0).sum(axis=(1, 2, 3))[windows], n, day[windows]) for r, s in saved.items()},
        }

    show(
        "E9 somebody who wants to buy anyway: cents saved per contract by resting up to a minute before taking",
        [line({"delay s": d}, delay == d) for d in JOIN_DELAYS],
    )
    at5 = delay == 5.0
    rows = [line({"at 5 s delay": h}, at5, w) for h, w in (("April-August", ~late), ("September-December", late))]
    rows += [
        line({"at 5 s delay": f"{15 - hi}-{15 - lo} min left"}, at5 & (minute >= lo) & (minute <= hi))
        for lo, hi in ((1, 4), (5, 9), (10, 13))
    ]
    rows += [
        line({"at 5 s delay": f"price {name}"}, at5 & (now >= lo) & (now < hi))
        for name, lo, hi in (
            ("below 10c", 0, 100),
            ("10-50c", 100, 500),
            ("50-90c", 500, 901),
            ("above 90c", 901, 1000),
        )
    ]
    show("E10 the same by half, time and price", rows)


def one_minute_orders(meta: pd.DataFrame, share: pd.DataFrame) -> pd.DataFrame:
    """One row per window since September, minute and side: join the best price, stay a minute, hold."""
    q = (
        load_candles()
        .merge(meta.reset_index()[["ticker", "open_time", "result"]], on="ticker")
        .sort_values(["ticker", "end_period_ts"])
    )
    q["k"] = ((q["end_period_ts"] - q["open_time"]) / pd.Timedelta(minutes=1)).round().astype(int)
    nxt = q.groupby("ticker")[["k", "price_low", "price_high"]].shift(-1)
    ok = (nxt["k"] == q["k"] + 1) & (q["yes_bid_close"] > 0) & (q["yes_ask_close"] < 1) & q["k"].between(1, 14)
    q, nxt = q[ok], nxt[ok]
    bid, ask, low, high = (
        (1000 * x).round() for x in (q["yes_bid_close"], q["yes_ask_close"], nxt["price_low"], nxt["price_high"])
    )
    shared, won = (
        {"k": q["k"], "day": q["end_period_ts"].dt.floor("D"), "ticker": q["ticker"]},
        (q["result"] == "yes").astype(float),
    )
    yes = pd.DataFrame({"bid": bid, "ask": ask, "touch": low <= bid, "through": low < bid, "won": won, **shared})
    no = pd.DataFrame(
        {"bid": 1000 - ask, "ask": 1000 - bid, "touch": high >= ask, "through": high > ask, "won": 1 - won, **shared}
    )
    o = pd.concat([yes, no], ignore_index=True)
    o["gain"] = 100 * o["won"] - o["bid"] / 10
    o["take"] = 100 * o["won"] - o["ask"] / 10 - 100 * c.taker_fee(o["ask"] / 1000)
    o["edge"] = 100 * o["won"] - (o["bid"] + o["ask"]) / 20
    # weight of an order: 1 if surely filled, the tapes' share if the price was only touched
    outer = (o["bid"] < 100) | (o["bid"] > 900)
    at_once = share[share["delay s"] == 0].set_index("price")
    for queue in (500, 2000):
        part = np.where(outer, at_once.at["below 10c, above 90c", queue], at_once.at["10c to 90c", queue])
        o[f"queue {queue:,}"] = np.where(o["through"], 1.0, np.where(o["touch"], part, 0.0))
    o["paid"] = pd.cut(o["bid"], BAND_EDGES, right=False, labels=BANDS)
    o["left"] = pd.cut(15 - o["k"], [0, 1, 3, 5, 10, 14], labels=["1", "2-3", "4-5", "6-10", "11-14"])
    o["second half"] = o["day"] >= pd.Timestamp("2026-10-19T00:00:00Z")
    return o


def report_person(meta: pd.DataFrame, joins: np.ndarray) -> int:
    """A person's order: join the best price at a full minute, leave it for 60 seconds, hold to settlement."""
    share = middle_share(joins)
    show(
        f"E3 one-minute orders on {len(joins)} tapes: what happens to them, "
        "and how often a touched-only order fills by contracts ahead of it",
        share.round(2),
    )
    o = one_minute_orders(meta, share)
    print(
        f"\nminute candles: {o['ticker'].nunique():,} windows, {o['day'].nunique()} days, "
        f"{len(o):,} one-minute orders (no delay), halves split at 19 October"
    )

    def line(key: dict, g: pd.DataFrame) -> dict:
        w = {r: g[r].astype(float) for r in SHOWN}
        t = {
            f"t {r}": round(ratio((g["gain"] * w[r]).to_numpy(), w[r].to_numpy(), g["day"].to_numpy())[2], 1)
            for r in ("queue 2,000", "through")
        }
        halves = {
            f"queue 2,000, {h}": cell((g["gain"] * w["queue 2,000"])[m], w["queue 2,000"][m], g["day"][m])
            for h, m in (("1st half", ~g["second half"]), ("2nd half", g["second half"]))
        }
        return {
            **key,
            "orders": f"{len(g):,}",
            **{r: cell(g["gain"] * w[r], w[r], g["day"]) for r in SHOWN},
            **t,
            **halves,
            "taking instead": cell(g["take"], np.ones(len(g)), g["day"]),
            "win rate - mid": cell(g["edge"], np.ones(len(g)), g["day"]),
        }

    show(
        "E4 joining the best price for one minute, held to settlement, cents per contract",
        [line({"paid": k}, g) for k, g in o.groupby("paid", observed=True)],
    )
    grid = [
        line({"paid": k[0], "minutes left": k[1]}, g)
        for k, g in o.groupby(["paid", "left"], observed=True)
        if len(g) >= 500
    ]
    show(f"E5 same by price and time left ({len(grid)} cells)", grid)

    last = o["left"] == "2-3"
    lead = last & (o["paid"] == "10-30c")  # the best cell of E5; its mirror image, 70-90c, is the worst
    best = o[lead]
    rows = [
        {
            "paid": paid,
            "month": month,
            "orders": f"{len(g):,}",
            "win rate - mid": cell(g["edge"], np.ones(len(g)), g["day"]),
            **{r: cell(g["gain"] * g[r], g[r].astype(float), g["day"]) for r in SHOWN},
            "taking instead": cell(g["take"], np.ones(len(g)), g["day"]),
        }
        for paid in ("10-30c", "70-90c")
        for month, g in o[last & (o["paid"] == paid)].groupby(o["day"].dt.strftime("%Y-%m"))
    ]
    show("E6 the best and the worst cell of E5 (2-3 min left) by month", rows)
    weight = best["queue 2,000"].to_numpy(dtype=float)
    margin = ratio(best["gain"].to_numpy() * weight, weight, best["day"].to_numpy())[1]
    sealed = 21 * PER_DAY * len(best) / o["ticker"].nunique()
    print(
        f"three sealed weeks would hold about {sealed:,.0f} such orders: "
        f"a margin of about ±{margin * np.sqrt(len(best) / sealed):.1f}c"
    )

    rows, days = [], o["day"].unique()
    late = o["k"].between(10, 13)
    picks = {
        "favourites above 90c, any time": o["paid"].isin(["90-98c", "98c+"]),
        "favourites at 98c or more, any time": o["paid"] == "98c+",
        "underdogs at 10-50c, 2-5 min left": late & o["paid"].isin(["10-30c", "30-50c"]),
        "underdogs at 10-30c, 2-3 min left": lead,
    }
    for name, m in picks.items():
        g = o[m]
        for r in ("queue 2,000", "through"):
            daily = (g["gain"] * g[r] * SIZE / 100).groupby(g["day"]).sum().reindex(days, fill_value=0.0)
            stake = (g["bid"] / 1000 * SIZE * g[r]).groupby(g["day"]).sum().max()
            rows.append(
                {
                    "one-minute bids on": name,
                    "fill rule": r,
                    "orders/day": round(len(g) / len(days)),
                    "c each": cell(g["gain"] * g[r], g[r].astype(float), g["day"]),
                    "$/day": f"{daily.mean():,.0f} ±{1.96 * daily.std() / np.sqrt(len(daily)):,.0f}",
                    "worst day $": f"{daily.min():,.0f}",
                    "losing days": f"{(daily < 0).mean():.0%}",
                    "staked on the busiest day $": f"{stake:,.0f}",
                }
            )
    show(f"E7 in dollars with {SIZE} contracts an order; {len(days)} real, consecutive days", rows)
    return len(BANDS) + len(grid) + len(picks)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--limit", type=int, default=None, help="process at most this many new windows")
    args = ap.parse_args()
    ws = Windows()
    meta, data = cached(ws, "grid", main_grid, (SLICES, BOTS, LEFT_EDGES, KEEP, AGES, SIZE), args.limit)
    late = meta["late"].to_numpy()
    if min(late.sum(), (~late).sum()) < 10:
        print(f"{len(meta)} windows cached; the report needs at least 10 from each half of the sample")
        return
    print(
        f"\n{len(meta)} windows with both tapes on {meta['day'].nunique()} days "
        f"({(~late).sum()} April-August, {late.sum()} September-December), "
        f"{data['prints'][:, 0].sum():,.0f} prints, {data['prints'][:, 1].sum() / 1e6:,.0f}M contracts"
    )
    report_quotes(data, late)
    report_average(meta, data)
    tried = N_SLICES + report_bots(meta, data, ws.meta)
    report_money(*cached(ws, "money", money_grid, (MONEY, SIZES, MONEY_FILL, LIMIT, MONEY_STATS), args.limit))
    report_exchange_sample(ws.meta)
    tried += report_person(ws.meta, data["joins"])
    report_lead_on_tapes(meta, data["joins"])
    report_resting_first(meta, data["joins"])
    print(f"\nslices, strategies and cells looked at: {tried:,}")


if __name__ == "__main__":
    main()
