"""Swing trading on KXBTC15M: buy and sell inside the window, never waiting for the result.

The idea under test: Kalshi's probability spikes up and down, so trade the swings.  Seven
questions: who moves first, how big the swings are, and whether a simple rule keeps money with
market orders, with a resting exit, or with resting orders on both sides.

What a trade costs here
  market order    pays the other side of the quote plus 0.07 x P x (1 - P) per contract
  resting order   pays no fee, but is filled only when somebody trades against it
  settlement      free

Rebuilding the quote.  There is no order book history.  The latest order sets one side of the
quote; the other side is one price step away.  After an order that ran three or more steps past
the old quote the other side is put half-way back (that is where the next opposite trade is
found).  ``check_quotes`` compares the result with the exchange's own minute-end quotes.

Fills of resting orders, from pessimistic to optimistic
  traded through   somebody traded at a strictly worse price, so everything at our price was taken
  Q ahead          or more than Q contracts traded at exactly our price after we joined
  first in line    or anything at all traded at our price: the best case, no real order gets this

Bitcoin's price is Kraken's last trade, one of the exchanges behind the settlement index and a
feed the app can use live.  Kraken trades only every two seconds or so, so its last price is
often a few seconds old.  Lead and lag are therefore measured between moments at which Kraken
really traded (``lead_lag``), and what a screen with the last price shows is kept apart from it.

No look-ahead: a decision at time t reads prints stamped at or before t.  Market orders get the
quote in force ``DELAY`` later, resting orders join the book ``LATENCY`` later.  Windows are the
unit of independence, clustered by day.  Every variant is stored and counted, chosen on one
random half of the days and confirmed on the other.

Two stages.  ``build`` simulates each window once and caches it under data/study/swing, so a
rerun only adds windows that arrived since.  ``report`` prints the tables.  Nothing that closes
after ``common.HOLDOUT_15M`` is read.

Usage: uv run --with pandas --with pyarrow --with scipy python research/study/swing.py
"""

from __future__ import annotations

import copy
import json
import time
import zlib
from bisect import bisect_right
from dataclasses import dataclass

import numpy as np
import pandas as pd
from scipy import stats as sps

import common as c

VERSION = "6"  # bump when the simulation changes: cached windows are then rebuilt
CACHE = c.STUDY / "swing" / f"v{VERSION}"
TAPES = c.DATA / "kalshi/tapes/full"
KRAKEN = c.DATA / "spot/kraken_windows"

SEC = 1_000_000  # clock: microseconds since the window opened
INF = 1 << 60
FIRST, LAST_ENTRY, LAST_EXIT = 5 * SEC, 840 * SEC, 895 * SEC
DELAY = SEC // 4  # decision to market order
LATENCY = SEC // 10  # decision to resting order in the book, or out of it
NU = 8.0

SIZES, SPANS = (2, 3, 4, 6, 10), (0.25, 1, 3)
HOLDS = (2, 10, 30, 60, 120)
STOPS = ((3, 3), (5, 5), (10, 5), (5, 10))  # take profit, stop loss (cents), at most 120 s
EXITS = [f"{h} s" for h in HOLDS] + [f"+{a}c / -{b}c" for a, b in STOPS] + ["signal flips"]
X = (1, 2, 3, 5, 8)  # cents below the ask (resting entry)
Y = (1, 2, 3, 5, 8)  # cents above the entry (resting exit)
LIMITS = (10, 30, 120)  # seconds until the resting exit gives up
QUEUES = (None, 10_000, 2000, 500, 0)
FILLS = ("traded through", "10,000 ahead", "2,000 ahead", "500 ahead", "first in line")
FEW = (0, 2, 4)  # the three fill models used where all five would be too many
REFS = ("price", "fair value", "adjusted fair value")
CANCELS = (None, 0.1, 0.25, 0.5, 1, 3)  # seconds from Kraken's move to our cancel taking effect
CUT = (None, 50)  # stop loss on a resting position, mills
REQUOTE = 5  # seconds between re-pricings of a waiting order
REQUOTES = (1, 15)
ZONES = ("5-20c", "20-80c", "80-95c")
FINE = ("5-10c", "10-20c", "20-80c", "80-90c", "90-95c")
DELAYS = (0.05, 0.1, 0.25, 0.5, 1, 3, 6)  # the last one is a person clicking
LINE = (0, 25, 100, 500, 2000)  # contracts ahead of us, for the one-cent scalp
SCALP_Y, SCALP_LIMITS = (1, 2, 3), (30, 120)
POSTS = ("best bid, every 5 s", "best bid, the moment a new price appears")
PACES, PACE_LINE = (0.02, 0.5, 3), (0, 500)  # the one-cent scalp at other reaction times than LATENCY

JUMP_AT = (-10, -5, -3, -2, -1, -0.5, -0.25, -0.1, 0, 0.1, 0.25, 0.5, 1, 2, 3, 5, 10, 30, 60)
FILL_AT = (0, 0.1, 0.5, 1, 2, 5, 10, 30, 60, 120)
RACES = (1, 2, 3, 5)
LAG_STEP, LAG_MAX = SEC // 20, 200  # 50 ms, 10 s
AGES = (0.1, 0.5, 5)  # seconds since a price became the best one: four groups
SIZE_BINS = np.unique(np.concatenate([[0, 25, 100, 500, 2000, 10_000], np.round(np.geomspace(1, 100_000, 70))]))


# --------------------------------------------------------------------------- #
# One window
# --------------------------------------------------------------------------- #

_price = np.arange(1001) / 1000
FEE = (1000 * c.taker_fee(_price)).tolist()  # mills per contract, by price in mills


def step_up(p: np.ndarray) -> np.ndarray:
    return p + np.where((p < 100) | (p >= 900), 1, 10)


def step_down(p: np.ndarray) -> np.ndarray:
    return p - np.where((p <= 100) | (p > 900), 1, 10)


def quotes(buy: np.ndarray, last: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Bid and ask (YES, mills) in force after each order."""
    up, down = step_up(last), step_down(last)
    ask, bid = np.where(buy, last, up), np.where(buy, down, last)
    run = np.zeros(len(last), dtype=np.int64)
    run[1:] = np.where(buy[1:], last[1:] - ask[:-1], bid[:-1] - last[1:])
    tick = np.where(buy, last - down, up - last)
    back = run // 2 // tick * tick
    far = run >= 3 * tick
    bid = np.where(buy & far, last - back, bid)
    ask = np.where(~buy & far, last + back, ask)
    return np.clip(bid, 0, 999), np.clip(ask, 1, 1000)


def valid(p: int) -> int:
    """Round down to a valid price."""
    return p // 10 * 10 if 100 <= p <= 900 else p


def target(entry: int, cents: int) -> int:
    """The valid price at least ``cents`` above the entry (above 99.9 cents there is none)."""
    p = entry + 10 * cents
    return -(-p // 10) * 10 if 100 <= p <= 900 else p


def after(times: list[int], t: int) -> int:
    """First of ``times`` strictly after t."""
    i = bisect_right(times, t)
    return times[i] if i < len(times) else INF


class Side:
    """The window in the prices of one contract: YES, or NO with every price mirrored."""

    def __init__(self, w: Window, yes: bool) -> None:
        self.yes = yes
        self.bid = w.bid if yes else 1000 - w.ask
        self.ask = w.ask if yes else 1000 - w.bid
        self.bids, self.asks = self.bid.tolist(), self.ask.tolist()
        self.mid2 = self.bid + self.ask
        self.payoff = 1000 if w.won == yes else 0
        sells = w.buy != yes  # these takers sell this contract: they fill waiting buys
        worst = w.last if yes else 1000 - w.last
        first = w.first if yes else 1000 - w.first
        self.sell_t, self.sell_px, self.sell_first = w.t[sells], worst[sells], first[sells].tolist()
        self.buy_t, self.buy_px, self.buy_first = w.t[~sells], worst[~sells], first[~sells].tolist()
        self.sell_times, self.buy_times = self.sell_t.tolist(), self.buy_t.tolist()
        hit = w.pbuy != yes
        px = w.px if yes else 1000 - w.px
        self.prints = {True: (w.pt[hit], px[hit], w.pn[hit]), False: (w.pt[~hit], px[~hit], w.pn[~hit])}
        self.memo: dict[tuple[str, int], object] = {}

    def through(self, buying: bool, level: int) -> list[int]:
        """Times at which an order of ours waiting at ``level`` was traded through."""
        key = ("b" if buying else "s", level)
        got = self.memo.get(key)
        if got is None:
            got = (self.sell_t[self.sell_px < level] if buying else self.buy_t[self.buy_px > level]).tolist()
            self.memo[key] = got
        return got

    def volume_at(self, buying: bool, level: int) -> tuple[list[int], list[int]]:
        """Times and running volume of the prints at exactly ``level`` that would eat the queue."""
        key = ("vb" if buying else "vs", level)
        got = self.memo.get(key)
        if got is None:
            t, px, n = self.prints[buying]
            at = px == level
            got = (t[at].tolist(), np.cumsum(n[at]).tolist())
            self.memo[key] = got
        return got

    def fill(self, buying: bool, level: int, t0: int, queue: int | None) -> int:
        """When an order that joined at ``t0`` is filled (INF: never)."""
        best = after(self.through(buying, level), t0)
        if queue is None:
            return best
        times, volume = self.volume_at(buying, level)
        i = bisect_right(times, t0)
        k = bisect_right(volume, (volume[i - 1] if i else 0) + 100 * queue)
        return min(best, times[k]) if k < len(times) else best

    def bid_below(self, w: Window, level: int) -> list[int]:
        key = ("low", level)
        got = self.memo.get(key)
        if got is None:
            got = self.memo[key] = w.t[self.bid <= level].tolist()
        return got


class Window:
    def __init__(self, name: str, row: pd.Series, k: pd.DataFrame, s: pd.DataFrame) -> None:
        start = row["open_us"]
        clock = lambda f: f["time"].dt.tz_localize(None).to_numpy(dtype="datetime64[us]").astype(np.int64) - start  # noqa: E731
        t = clock(k)
        keep = np.flatnonzero((t >= 0) & (t < 900 * SEC))
        keep = keep[np.argsort(t[keep], kind="stable")]
        self.name, self.won, self.day, self.hour = name, bool(row["y"]), int(row["day"]), int(row["hour"])
        self.pt, self.px = t[keep], k["yes_mills"].to_numpy()[keep].astype(np.int64)
        self.pn = np.rint(k["count"].to_numpy()[keep] * 100).astype(np.int64)  # hundredths of a contract
        self.pbuy = k["taker_yes"].to_numpy()[keep]
        # prints of one instant and side are one order that walked the book
        new = np.ones(len(self.pt), dtype=bool)
        new[1:] = (self.pt[1:] != self.pt[:-1]) | (self.pbuy[1:] != self.pbuy[:-1])
        at = np.flatnonzero(new)
        high, low = np.maximum.reduceat(self.px, at), np.minimum.reduceat(self.px, at)
        self.t, self.buy = self.pt[at], self.pbuy[at]
        self.last, self.first = np.where(self.buy, high, low), np.where(self.buy, low, high)
        self.bid, self.ask = quotes(self.buy, self.last)
        self.mid = (self.bid + self.ask) / 20.0  # cents
        self.times = self.t.tolist()

        ct, cp = clock(s), np.log(s["price"].to_numpy()) * 1e4
        o = np.argsort(ct, kind="stable")
        self.ct, self.cp = ct[o], cp[o]
        before_open = self.spot(np.arange(-240, 0) * (SEC // 4)).mean()
        self.basis = np.log(row["floor_strike"]) * 1e4 - before_open
        self.cp = self.cp - before_open  # basis points above the strike (the same minute, averaged)
        self.var = row["var"]
        self.cfv = self.fair(self.ct, self.cp)
        self.ctimes = self.ct.tolist()
        self.yes, self.no = Side(self, True), Side(self, False)

    def at(self, t: np.ndarray) -> np.ndarray:
        """Index of the last order at or before t."""
        return np.searchsorted(self.t, t, side="right") - 1

    def price(self, t: np.ndarray) -> np.ndarray:
        """Mid in cents (NaN before the first order)."""
        i = self.at(t)
        return np.where(i >= 0, self.mid[np.maximum(i, 0)], np.nan)

    def spot(self, t: np.ndarray) -> np.ndarray:
        return self.cp[np.maximum(np.searchsorted(self.ct, t, side="right") - 1, 0)]

    def age(self, t: np.ndarray) -> np.ndarray:
        """Seconds since Kraken last traded."""
        return (t - self.ct[np.maximum(np.searchsorted(self.ct, t, side="right") - 1, 0)]) / SEC

    def sd(self, t: np.ndarray) -> np.ndarray:
        """Forecast sd (bp) of the settlement average, given the last whole minute's volatility."""
        m = np.clip(t / (60 * SEC), 0, 14)
        k = m.astype(int)
        return 1e4 * np.sqrt(self.var[k] * (14 - m + 1 / 3) / (14 - k + 1 / 3))

    def fair(self, t: np.ndarray, bp: np.ndarray) -> np.ndarray:
        """Fair value of YES in cents from Kraken and the volatility forecast."""
        return 100 * c.student_cdf(bp / self.sd(t), NU)

    def delta(self, t: np.ndarray, bp: np.ndarray) -> np.ndarray:
        """Cents of fair value per basis point of Bitcoin."""
        sd, k = self.sd(t), np.sqrt(NU / (NU - 2))
        return 100 * sps.t.pdf(bp / sd * k, NU) * k / sd


# --------------------------------------------------------------------------- #
# Signals
# --------------------------------------------------------------------------- #


def edges(t: np.ndarray, x: np.ndarray, level: float) -> tuple[np.ndarray, np.ndarray]:
    """Moments at which x first stands ``level`` or more away from zero, and on which side."""
    with np.errstate(invalid="ignore"):
        state = np.where(x >= level - 1e-9, 1, np.where(x <= -level + 1e-9, -1, 0))
    fresh = state != 0
    fresh[1:] &= state[1:] != state[:-1]
    fresh &= (t >= FIRST) & (t <= LAST_ENTRY)
    return t[fresh], state[fresh]


def back(x: np.ndarray, n: int) -> np.ndarray:
    out = np.full(len(x), np.nan)
    out[n:] = x[:-n]
    return out


def signals(w: Window) -> dict[str, tuple[np.ndarray, np.ndarray]]:
    out = {}
    for span in SPANS:
        i = w.at(w.t - int(span * SEC))
        move = np.where(i >= 0, w.mid - w.mid[np.maximum(i, 0)], 0.0)
        for size in SIZES:
            out[f"jump {size}c in {span:g} s"] = edges(w.t, move, size)
    q = 4  # grid steps per second
    grid = np.arange(-120 * q, 900 * q + 1) * (SEC // q)
    now = grid >= 0
    g, mid, bp = grid[now], w.price(grid[now]), w.spot(grid)
    fv = w.fair(g, bp[now])
    for span in (5, 15, 60):
        move = mid - back(mid, span * q)
        for size in (5, 10):
            out[f"trend {size}c in {span} s"] = edges(g, move, size)

    def one_second_sd(x: np.ndarray) -> np.ndarray:
        r2 = pd.Series((x - back(x, q)) ** 2)
        return np.sqrt(r2.rolling(120 * q, min_periods=30 * q).mean().to_numpy())

    csd = np.maximum(one_second_sd(bp), 0.1)
    ksd = np.maximum(one_second_sd(mid), 0.2)
    for span in (1, 5, 15, 60):
        z = ((bp - back(bp, span * q)) / (csd * np.sqrt(span)))[now]
        for k in (2, 3):
            out[f"kraken {k} sd in {span} s"] = edges(g, z, k)
    for name, x, sd in (("contract", mid, ksd), ("kraken", bp, csd)):
        for span in (15, 60):
            mean = pd.Series(x).rolling(span * q, min_periods=span * q).mean().to_numpy()
            z = (x - mean) / (sd * np.sqrt(span / 3))
            for k in (2, 3):
                out[f"{name} {k} sd from {span} s average"] = edges(g, z if name == "contract" else z[now], k)
    for span in (1, 5, 15):
        gap = (fv - back(fv, span * q)) - (mid - back(mid, span * q))
        for size in (3, 5):
            out[f"kraken ahead by {size}c over {span} s"] = edges(g, gap, size)
    every = np.arange(FIRST, LAST_ENTRY + 1, 10 * SEC)
    out[PLACEBO] = every, np.random.default_rng(zlib.crc32(w.name.encode())).choice([-1, 1], len(every))
    return out


PLACEBO = "coin flip every 10 s"

SIGNALS = (
    [f"jump {a}c in {b:g} s" for b in SPANS for a in SIZES]
    + [f"trend {a}c in {b} s" for b in (5, 15, 60) for a in (5, 10)]
    + [f"kraken {k} sd in {b} s" for b in (1, 5, 15, 60) for k in (2, 3)]
    + [f"{n} {k} sd from {b} s average" for n in ("contract", "kraken") for b in (15, 60) for k in (2, 3)]
    + [f"kraken ahead by {a}c over {b} s" for b in (1, 5, 15) for a in (3, 5)]
)
SELECTED = [
    "jump 3c in 0.25 s", "jump 4c in 1 s", "jump 6c in 3 s", "trend 10c in 15 s", "kraken 2 sd in 5 s",
    "contract 2 sd from 60 s average", "kraken 2 sd from 60 s average", "kraken ahead by 3c over 5 s",
]
WAYS = ("follow", "fade")


def zone_of(price: int) -> int:
    return 0 if price < 200 else 1 if price <= 800 else 2


def fine_zone_of(price: int) -> int:
    return 0 if price < 100 else 1 if price < 200 else 2 if price <= 800 else 3 if price <= 900 else 4


# --------------------------------------------------------------------------- #
# Simulations: one position at a time
# --------------------------------------------------------------------------- #


def market_trades(w: Window, ts: np.ndarray, gs: np.ndarray, delay: int = DELAY, exits: tuple = tuple(range(len(EXITS)))) -> np.ndarray:
    """In and out at market.  Fields: trades, net, move of the mid, fees, net at real prints."""
    out = np.zeros((2, len(exits), len(FINE), 5))
    if not len(ts):
        return out
    enter = (ts + delay).tolist()
    j_in = w.at(ts + delay).tolist()
    ts_, gs_ = ts.tolist(), gs.tolist()
    fires = {g: ts[gs == g].tolist() for g in (1, -1)}
    times = w.times
    for way in (0, 1):
        for at, e in enumerate(exits):
            free = 0
            for i, t in enumerate(ts_):
                if t < free:
                    continue
                g = gs_[i]
                side = w.yes if (g > 0) == (way == 0) else w.no
                j, t_in = j_in[i], enter[i]
                pay = side.asks[j]
                if j < 0 or pay < 50 or pay > 950:
                    continue
                if e < 5:
                    t_out = t_in + HOLDS[e] * SEC
                elif e < 9:
                    gain, loss = STOPS[e - 5]
                    t_out = t_in + 120 * SEC
                    path = side.bid[j + 1 : bisect_right(times, t_out)]
                    hit = (path >= pay + 10 * gain) | (path <= pay - 10 * loss)
                    k = int(hit.argmax()) if len(hit) else 0
                    if len(hit) and hit[k]:
                        t_out = times[j + 1 + k] + delay
                else:
                    t_out = min(after(fires[-g], t_in) + delay, t_in + 120 * SEC)
                t_out = min(t_out, LAST_EXIT)
                jx = bisect_right(times, t_out) - 1
                get = side.bids[jx]
                fees = FEE[pay] + FEE[get]
                cell = out[way, at, fine_zone_of(pay)]
                cell[0] += 1
                cell[1] += get - pay - fees
                cell[2] += (side.mid2[jx] - side.mid2[j]) / 2
                cell[3] += fees
                a, b = bisect_right(side.buy_times, t_in), bisect_right(side.sell_times, t_out)
                pay2 = side.buy_first[a] if a < len(side.buy_first) else pay
                get2 = side.sell_first[b] if b < len(side.sell_first) else get
                cell[4] += get2 - pay2 - FEE[pay2] - FEE[get2]
                free = t_out
    out[..., 1:] /= 10  # mills to cents
    return out


def resting_exits(w: Window, ts: np.ndarray, gs: np.ndarray) -> np.ndarray:
    """In at market, out with a resting order at +y, at market when the time limit passes.

    Fields: trades, net, exits filled at the target, net if the leftovers are kept to
    settlement, net if the leftovers are worth the mid (no cost: the expected value of keeping).
    """
    out = np.zeros((2, len(Y), len(LIMITS), len(QUEUES), len(ZONES), 5))
    if not len(ts):
        return out
    enter, j_in = (ts + DELAY).tolist(), w.at(ts + DELAY).tolist()
    ts_, gs_ = ts.tolist(), gs.tolist()
    times = w.times
    for way in (0, 1):
        entries = []
        for t, g, t_in, j in zip(ts_, gs_, enter, j_in, strict=True):
            side = w.yes if (g > 0) == (way == 0) else w.no
            pay = side.asks[j]
            if j >= 0 and 50 <= pay <= 950:
                entries.append((t, t_in, side, pay, zone_of(pay)))
        for yi, y in enumerate(Y):
            for qi, queue in enumerate(QUEUES):
                sold: dict[int, int] = {}
                for li, limit in enumerate(LIMITS):
                    free = 0
                    for i, (t, t_in, side, pay, zone) in enumerate(entries):
                        if t < free:
                            continue
                        goal = target(pay, y)
                        done = sold.get(i)
                        if done is None:
                            done = sold[i] = side.fill(False, goal, t_in + LATENCY, queue)
                        end = min(t_in + limit * SEC, LAST_EXIT)
                        cell = out[way, yi, li, qi, zone]
                        cell[0] += 1
                        if done <= end:
                            net = goal - pay - FEE[pay]
                            cell[1] += net
                            cell[2] += 10  # one, after the division below
                            cell[3] += net
                            cell[4] += net
                            free = done
                        else:
                            jx = bisect_right(times, end + LATENCY) - 1
                            get = side.bids[jx]
                            cell[1] += get - pay - FEE[pay] - FEE[get]
                            cell[3] += side.payoff - pay - FEE[pay]
                            cell[4] += side.mid2[jx] / 2 - pay - FEE[pay]
                            free = end + LATENCY
    out[..., 1:] /= 10
    return out


def placements(w: Window, seconds: int) -> dict:
    """Decision times of the waiting orders and everything known at each."""
    g = np.arange(FIRST, LAST_ENTRY - seconds * SEC + 1, seconds * SEC)
    j = w.at(g)
    g, j = g[j >= 0], j[j >= 0]
    bp = w.spot(g)
    fv = w.fair(g, bp)
    fine = np.arange(0, 840 * 4 + 1) * (SEC // 4)
    gap = pd.Series(w.price(fine) - w.fair(fine, w.spot(fine))).rolling(240, min_periods=40).mean().to_numpy()
    lean = gap[g // (SEC // 4)]  # how far the contract stood above fair value over the last minute
    a = np.searchsorted(w.ct, g, side="right")
    b = np.searchsorted(w.ct, g + seconds * SEC + LATENCY, side="right")
    against = {True: [], False: []}  # first moment Kraken took a cent off this side's value
    for lo, hi, base in zip(a.tolist(), b.tolist(), fv.tolist(), strict=True):
        seg = w.cfv[lo:hi]
        for yes, hit in ((True, seg <= base - 1), (False, seg >= base + 1)):
            k = int(hit.argmax()) if len(hit) else 0
            against[yes].append(w.ctimes[lo + k] if len(hit) and hit[k] else INF)
    return {"g": g, "j": j, "fv": fv, "lean": lean, "against": against}


def waiting_buys(w: Window, side: Side, p: dict, ref: str, x: int, queue: int | None, seconds: int) -> list[tuple]:
    """Fills of a buy re-priced every ``seconds``: (time filled, placement, price)."""
    ask, bid = side.ask[p["j"]], side.bid[p["j"]]
    if ref == "price":
        level = ask - 10 * x
    else:
        fv = p["fv"] + (np.nan_to_num(p["lean"]) if ref == "adjusted fair value" else 0.0)
        fv = fv if side.yes else 100 - fv
        level = np.minimum(np.floor(10 * fv).astype(np.int64) - 10 * x, bid)
    out = []
    asks, times = side.asks, w.times
    for k, (g, lv) in enumerate(zip(p["g"].tolist(), level.tolist(), strict=True)):
        if lv < 50 or lv > 950:
            continue
        lv = valid(lv)
        t0 = g + LATENCY
        if asks[bisect_right(times, t0) - 1] <= lv:
            continue  # would trade at once: a post-only order is refused
        done = side.fill(True, lv, t0, queue)
        if done <= g + seconds * SEC + LATENCY:
            out.append((done, k, lv))
    return out


def resting_both(w: Window, p: dict, ref: str, x: int, qi: int, seconds: int, cancels: tuple, cuts: tuple) -> np.ndarray:
    """Waiting buy on YES and on NO; after a fill a waiting sell y higher; one position at a time."""
    queue = QUEUES[qi]
    out = np.zeros((len(cancels), len(Y), len(LIMITS), len(cuts), len(ZONES), 5))
    fills = []
    for side in (w.yes, w.no):
        fills += [(t, k, lv, side) for t, k, lv in waiting_buys(w, side, p, ref, x, queue, seconds)]
    if not fills:
        return out
    fills.sort(key=lambda f: f[0])
    times, placed = w.times, p["g"].tolist()
    # everything about each fill that does not depend on the variant
    rows = []
    for t, k, lv, side in fills:
        goals = [target(lv, y) for y in Y]
        sold = [side.fill(False, goal, t + LATENCY, queue) for goal in goals]
        stop = after(side.bid_below(w, lv - 50), t)
        ends = []
        for limit in LIMITS:
            end = min(t + limit * SEC, LAST_EXIT)
            jx = bisect_right(times, end + LATENCY) - 1
            get = side.bids[jx]
            ends.append((end, get - lv - FEE[get], side.payoff - lv, side.mid2[jx] / 2 - lv))
        cut = side.bids[bisect_right(times, stop + DELAY) - 1] if stop < INF else 0
        gains = [goal - lv for goal in goals]
        rows.append((t, placed[k], p["against"][side.yes][k], zone_of(lv), sold, gains, ends, stop, cut - lv - FEE[cut]))
    for ci, react in enumerate(cancels):
        live = rows if react is None else [r for r in rows if r[2] + int(react * SEC) > r[0]]
        for yi in range(len(Y)):
            for li in range(len(LIMITS)):
                for si, cut in enumerate(cuts):
                    cells = out[ci, yi, li, si]
                    free = 0
                    for t, when, _, zone, sold, gains, ends, stop, cut_net in live:
                        if when < free:
                            continue
                        done, (end, net, keep, mark) = sold[yi], ends[li]
                        cell = cells[zone]
                        cell[0] += 1
                        if cut is not None and stop < done and stop <= end:
                            cell[1] += cut_net
                            cell[3] += cut_net
                            cell[4] += cut_net
                            free = stop + DELAY
                        elif done <= end:
                            cell[1] += gains[yi]
                            cell[2] += 10
                            cell[3] += gains[yi]
                            cell[4] += gains[yi]
                            free = done
                        else:
                            cell[1] += net
                            cell[3] += keep
                            cell[4] += mark
                            free = end + LATENCY
    out[..., 1:] /= 10
    return out


def scalps(w: Window, p: dict, delay: int = LATENCY, line: tuple = LINE, ys: tuple = SCALP_Y, limits: tuple = SCALP_LIMITS) -> np.ndarray:
    """Join the best bid, sell a cent or a few higher, for every place in line on the way in and out.

    Second way of posting: only when the best bid reaches a price it has not had for ten seconds.
    Nobody has been waiting there for long, so it is the one spot where being early can be bought
    with speed.  Prices of 10 to 90 cents.  Fields as in ``resting_both``.
    """
    out = np.zeros((len(POSTS), len(line), len(line), len(ys), len(limits), 5))
    times = w.times
    for post in range(len(POSTS)):
        orders = []
        for side in (w.yes, w.no):
            if post == 0:
                when, level = p["g"], side.bid[p["j"]]
                until = when + REQUOTE * SEC
            else:
                recent = pd.Series(side.bid, index=pd.to_datetime(w.t, unit="us")).rolling("10s", closed="left").max().to_numpy()
                fresh = np.flatnonzero((side.bid > recent) & (w.t >= FIRST) & (w.t <= LAST_ENTRY - REQUOTE * SEC))
                when, level = w.t[fresh], side.bid[fresh]
                until = np.minimum(when + REQUOTE * SEC, np.append(when[1:], INF))
            for g, lv, end in zip(when.tolist(), level.tolist(), until.tolist(), strict=True):
                if 100 <= lv <= 900 and side.asks[bisect_right(times, g + delay) - 1] > lv:
                    orders.append((side, g, valid(lv), end))
        for ii, ahead_in in enumerate(line):
            fills = []
            for side, g, lv, end in orders:
                t = side.fill(True, lv, g + delay, ahead_in)
                if t <= end + delay:
                    fills.append((t, g, lv, side))
            fills.sort(key=lambda f: f[0])
            for li, limit in enumerate(limits):
                late = []
                for t, _, lv, side in fills:
                    end = min(t + limit * SEC, LAST_EXIT)
                    jx = bisect_right(times, end + delay) - 1
                    get = side.bids[jx]
                    late.append((end, get - lv - FEE[get], side.payoff - lv, side.mid2[jx] / 2 - lv))
                for yi, y in enumerate(ys):
                    for oi, ahead_out in enumerate(line):
                        cell, free = out[post, ii, oi, yi, li], 0
                        for (t, g, lv, side), (end, net, keep, mark) in zip(fills, late, strict=True):
                            if g < free:
                                continue
                            goal = target(lv, y)
                            done = side.fill(False, goal, t + delay, ahead_out)
                            cell[0] += 1
                            if done <= end:
                                cell[1] += goal - lv
                                cell[2] += 10
                                cell[3] += goal - lv
                                cell[4] += goal - lv
                                free = done
                            else:
                                cell[1] += net
                                cell[3] += keep
                                cell[4] += mark
                                free = end + delay
    out[..., 1:] /= 10
    return out


# --------------------------------------------------------------------------- #
# Descriptions
# --------------------------------------------------------------------------- #


def lead_lag(w: Window) -> np.ndarray:
    """Does the contract move before or after Kraken?  Lags of -10 to +10 s, positive: Kraken later.

    For two neighbouring Kraken trades, the change between them is multiplied by the change of
    the contract over the same stretch of time moved earlier by the lag.  Only real trades count,
    so a last price that has gone stale does not look like a delay (the estimator of Hoffmann,
    Rosenbaum and Yoshida).  Row 0: all neighbours, row 1: those at most one second apart.
    Row 2: one-second changes of the last price, as a screen would show them.
    Second axis: the products, the squares of the contract's changes, the squares of Kraken's.
    """
    lags = np.arange(-LAG_MAX, LAG_MAX + 1) * LAG_STEP
    out = np.zeros((3, 3, len(lags)))
    real = np.append(self_change(w.ct), True)
    t, x = w.ct[real], w.cp[real]
    inside = (t[:-1] >= FIRST) & (t[1:] <= LAST_ENTRY)
    t0, t1, dx = t[:-1][inside], t[1:][inside], np.diff(x)[inside]
    grid = np.arange(FIRST, LAST_ENTRY + 1, LAG_STEP * 5)
    pairs = [(t0, t1, dx), (t0[t1 - t0 <= SEC], t1[t1 - t0 <= SEC], dx[t1 - t0 <= SEC]), (grid - SEC, grid, w.spot(grid) - w.spot(grid - SEC))]
    for r, (a, b, move) in enumerate(pairs):
        if not len(a):
            continue
        now = w.price(b)
        live = (now > 10) & (now < 90)
        a, b, move = a[live], b[live], move[live]
        for i, lag in enumerate(lags.tolist()):
            dk = np.nan_to_num(w.price(b - lag) - w.price(a - lag))
            out[r, :, i] = move @ dk, dk @ dk, move @ move
    return out


def nobody_leads(w: Window) -> Window:
    """The same trade times with a made-up price that reaches both markets at the same instant.

    ``lead_lag`` on it shows what comes from the trade times alone.
    """
    twin = copy.copy(w)
    fine = np.arange(-120 * SEC, 901 * SEC, SEC // 50)
    path = np.cumsum(np.random.default_rng(zlib.crc32(w.name.encode())).normal(0, 0.05, len(fine)))
    walk = lambda t: path[np.clip(np.searchsorted(fine, t, side="right") - 1, 0, None)]  # noqa: E731
    twin.cp, twin.mid = walk(w.ct), 50 + np.clip(walk(w.t), -35, 35)
    return twin


def self_change(t: np.ndarray) -> np.ndarray:
    """True where the next stamp differs (the last trade of each instant)."""
    return t[1:] != t[:-1]


def half_time(path: np.ndarray, grid: np.ndarray) -> float:
    """When the path first stands half-way between its first and last value."""
    total = path[-1] - path[0]
    return grid[int(((path - path[0]) * np.sign(total) >= abs(total) / 2).argmax())]


def jump_events(w: Window) -> pd.DataFrame:
    """Paths of the contract and of Kraken around the first jump in any ten seconds."""
    rows = []
    offs = (np.asarray(JUMP_AT) * SEC).astype(np.int64)
    fine = np.arange(-100, 101) * LAG_STEP
    sources = [("kalshi", w.t, w.mid, w.at, size, span) for span in SPANS for size in SIZES]
    sources += [("kraken", w.ct, w.cp, None, size, 1) for size in (2, 4)]
    for source, t, x, at, size, span in sources:
        i = np.searchsorted(t, t - int(span * SEC), side="right") - 1
        ts, gs = edges(t, np.where(i >= 0, x - x[np.maximum(i, 0)], 0.0), size)
        last = -INF
        for e, g in zip(ts.tolist(), gs.tolist(), strict=True):
            if e - last < 10 * SEC or e < 15 * SEC:
                continue
            last = e
            pre = float(w.price(np.array([e - int(span * SEC)]))[0])
            if not 10 <= pre <= 90:
                continue
            kp, cp = w.price(e + offs), w.spot(e + offs)
            zero = JUMP_AT.index(0)
            reach = np.array([e - int((span + 2) * SEC), e])
            d = float(w.delta(np.array([e]), cp[zero : zero + 1])[0])
            row = {"source": source, "size": size, "span": span, "t": e / SEC, "g": g, "start": pre, "delta": d,
                   "k_run": g * np.diff(w.price(reach))[0], "c_run": g * d * np.diff(w.spot(reach))[0]}
            row |= {f"k{o:g}": v for o, v in zip(JUMP_AT, g * (kp - kp[zero]), strict=True)}
            row |= {f"c{o:g}": v for o, v in zip(JUMP_AT, g * (cp - cp[zero]), strict=True)}
            row |= {f"age{o:g}": v for o, v in zip(JUMP_AT, w.age(e + offs), strict=True)}
            kf, cf = w.price(e + fine), w.spot(e + fine)
            row["k_total"], row["c_total"] = g * (kf[-1] - kf[0]), g * (cf[-1] - cf[0])
            both = row["k_total"] >= 1 and row["c_total"] >= 0.5
            row["k_half"] = half_time(kf, fine / SEC) if both else np.nan
            row["c_half"] = half_time(cf, fine / SEC) if both else np.nan
            rows.append(row)
    return pd.DataFrame(rows)


def swings(w: Window) -> pd.DataFrame:
    """Moves of at least ``size`` cents between a local low and the next local high of the mid."""
    change = np.ones(len(w.mid), dtype=bool)
    change[1:] = w.mid[1:] != w.mid[:-1]
    change &= w.t >= FIRST
    t, x = w.t[change].tolist(), w.mid[change].tolist()
    rows = []
    for size in (3, 5, 8, 12):
        if not x:
            continue
        hi = lo = (x[0], t[0])
        way, start = 0, (x[0], t[0])
        for v, u in zip(x, t, strict=True):
            if way >= 0 and v > hi[0]:
                hi = (v, u)
            if way <= 0 and v < lo[0]:
                lo = (v, u)
            if way >= 0 and hi[0] - v >= size:  # the high is confirmed
                if way > 0:
                    rows.append((size, start[1], hi[1], start[0], hi[0]))
                way, start, lo = -1, hi, (v, u)
            elif way <= 0 and v - lo[0] >= size:
                if way < 0:
                    rows.append((size, start[1], lo[1], start[0], lo[0]))
                way, start, hi = 1, lo, (v, u)
        if way:  # the leg still running at the close
            end = hi if way > 0 else lo
            rows.append((size, start[1], end[1], start[0], end[0]))
    f = pd.DataFrame(rows, columns=["size", "t0", "t1", "p0", "p1"])
    f["t0"], f["t1"] = f["t0"] / SEC, f["t1"] / SEC
    return f


def line_length(w: Window) -> np.ndarray:
    """What orders found waiting at the best price (10 to 90 cents): counts by age and size.

    An order that went on to a worse price shows how many contracts stood at the best one.  An
    order that stopped there only shows that the line was at least as long as the order.  Both
    are kept, for a survival estimate.  Last axis: orders, those that emptied the price, and
    those after which the price was gone within 20 ms (the rest may have been withdrawn).
    """
    new = np.ones(len(w.pt), dtype=bool)
    new[1:] = (w.pt[1:] != w.pt[:-1]) | (w.pbuy[1:] != w.pbuy[:-1])
    order = np.cumsum(new) - 1
    size = np.bincount(order, weights=np.where(w.px == w.first[order], w.pn, 0), minlength=len(w.t)) / 100
    out = np.zeros((len(AGES) + 1, len(SIZE_BINS), 3))
    for bids in (True, False):
        best = w.bid if bids else w.ask
        new = np.ones(len(best), dtype=bool)
        new[1:] = best[1:] != best[:-1]
        since = w.t[np.maximum.accumulate(np.where(new, np.arange(len(best)), 0))]
        j = np.flatnonzero(w.buy != bids)
        j = j[(j > 0) & (j < len(best) - 1)]
        was = best[j - 1]
        ok = (was == w.first[j]) & (was >= 100) & (was <= 900) & (w.t[j] >= FIRST) & (w.t[j] <= LAST_ENTRY)
        j, was = j[ok], was[ok]
        age = np.searchsorted(AGES, (w.t[j] - since[j - 1]) / SEC)
        slot = np.searchsorted(SIZE_BINS, size[j], side="right") - 1
        empty = w.first[j] != w.last[j]
        worse = best[j + 1] < was if bids else best[j + 1] > was
        gone = empty | (worse & (w.t[j + 1] - w.t[j] < SEC // 50))
        for col, take in enumerate((np.ones(len(j), dtype=bool), empty, gone)):
            np.add.at(out[..., col], (age[take], slot[take]), 1)
    return out


def after_fills(w: Window, p: dict) -> pd.DataFrame:
    """What the price did after every fill of a waiting buy (own-side cents relative to the fill)."""
    rows = []
    offs = [int(o * SEC) for o in FILL_AT]
    for x in X:
        for qi in FEW:
            for side in (w.yes, w.no):
                for t, k, lv in waiting_buys(w, side, p, "price", x, QUEUES[qi], REQUOTE):
                    g = int(p["g"][k])
                    j = bisect_right(w.times, t) - 1
                    idx = w.at(np.array([t + o for o in offs]))
                    path = side.mid2[idx] / 20 - lv / 10
                    fv = w.cfv[np.maximum(np.searchsorted(w.ct, [g, t, *[t + o for o in offs]], side="right") - 1, 0)]
                    fv = fv if side.yes else 100 - fv
                    row = {"x": x, "queue": qi, "yes": side.yes, "t": t / SEC, "waited": (t - g) / SEC, "price": lv / 10, "c_move": fv[1] - fv[0]}
                    row |= {f"p{o:g}": v if t + int(o * SEC) < 900 * SEC else np.nan for o, v in zip(FILL_AT, path, strict=True)}
                    row |= {f"f{o:g}": v if t + int(o * SEC) < 840 * SEC else np.nan for o, v in zip(FILL_AT, fv[2:] - fv[1], strict=True)}
                    seg = side.mid2[j : bisect_right(w.times, min(t + 120 * SEC, LAST_EXIT))]
                    for r in RACES:
                        up, down = seg >= 2 * lv + 20 * r, seg <= 2 * lv - 20 * r
                        u = int(up.argmax()) if up.any() else INF
                        v = int(down.argmax()) if down.any() else INF
                        row[f"r{r}"] = 0 if u == v else 1 if u < v else -1
                    rows.append(row)
    return pd.DataFrame(rows)


def one_window(w: Window) -> tuple[dict[str, np.ndarray], dict[str, pd.DataFrame]]:
    fired = signals(w)
    p = placements(w, REQUOTE)
    both = [[[resting_both(w, p, ref, x, qi, REQUOTE, CANCELS, CUT) for qi in range(len(QUEUES))] for x in X] for ref in REFS]
    requote = []
    for seconds in REQUOTES:
        q = placements(w, seconds)
        requote.append([[resting_both(w, q, "price", x, qi, seconds, (None,), (None,)) for qi in FEW] for x in X])
    cells = {
        "market": np.stack([market_trades(w, *fired[s]) for s in [*SIGNALS, PLACEBO]]),
        "delays": np.stack([np.stack([market_trades(w, *fired[s], int(d * SEC), (1, 3)) for d in DELAYS]) for s in SELECTED]),
        "exits": np.stack([resting_exits(w, *fired[s]) for s in SELECTED]),
        "both": np.array(both),
        "requote": np.array(requote),
        "scalps": scalps(w, p),
        "paces": np.stack([scalps(w, p, int(v * SEC), PACE_LINE, SCALP_Y[:1], SCALP_LIMITS[:1])[:, :, :, 0, 0] for v in PACES]),
        "lags": np.stack([lead_lag(w), lead_lag(nobody_leads(w))]),
    }
    second = np.arange(0, 901) * SEC
    i = w.at(second)
    cells["second"] = np.stack([np.where(i >= 0, w.bid[np.maximum(i, 0)], -1), np.where(i >= 0, w.ask[np.maximum(i, 0)], -1)]).astype(np.int16)
    cells["line"] = line_length(w)
    cells["info"] = np.array([w.day, w.hour, w.won, len(w.pt), len(w.t), w.pn.sum() / 100, len(np.unique(w.ct[w.ct >= 0])), w.basis])
    return cells, {"jumps": jump_events(w), "swings": swings(w), "fills": after_fills(w, p)}


# --------------------------------------------------------------------------- #
# Stage 1: build
# --------------------------------------------------------------------------- #


def markets() -> pd.DataFrame:
    m = pd.read_parquet(c.DATA / "kalshi/kxbtc15m_markets.parquet", columns=["ticker", "open_time", "close_time", "result", "floor_strike"])
    m = m[(m["close_time"] <= c.HOLDOUT_15M) & (m["close_time"] > pd.Timestamp("2026-04-01T00:00:00Z")) & m["result"].isin(["yes", "no"])]
    var = pd.read_parquet(c.STUDY / "m15_dev.parquet", columns=["ticker", "k", "var"])
    var = var.pivot(index="ticker", columns="k", values="var").dropna()  # one forecast per elapsed minute
    m = m.set_index("ticker")
    m = m[m.index.isin(var.index)]
    m["var"] = list(var.loc[m.index].to_numpy())
    m["y"] = m["result"].eq("yes")
    m["open_us"] = m["open_time"].dt.tz_localize(None).to_numpy(dtype="datetime64[us]").astype(np.int64)
    m["day"] = m["open_us"] // (86_400 * SEC)
    m["hour"] = m["open_us"] // (3600 * SEC) % 24
    return m


def in_ledger(folder, complete: bool) -> set[str]:
    path = folder / "ledger.jsonl"
    rows = [json.loads(x) for x in path.read_text().splitlines() if x.strip()] if path.exists() else []
    return {r["ticker"] for r in rows if (r.get("complete") if complete else r.get("trades", 0) > 0)}


def load(folder, names: list[str]) -> dict[str, pd.DataFrame]:
    frames = [pd.read_parquet(part, filters=[("ticker", "in", names)]) for part in sorted(folder.glob("part-*.parquet"))]
    f = pd.concat([x.assign(ticker=x["ticker"].astype(str)) for x in frames if len(x)], ignore_index=True)
    return dict(list(f.groupby("ticker", sort=False)))


def build(batch: int = 20, limit: int | None = None) -> None:
    CACHE.mkdir(parents=True, exist_ok=True)
    m = markets()
    done = {n for path in CACHE.glob("cells-*.npz") for n in np.load(path)["names"].tolist()}
    todo = sorted((in_ledger(TAPES, True) & in_ledger(KRAKEN, False) & set(m.index)) - done)[:limit]
    began = time.monotonic()
    for i in range(0, len(todo), batch):
        names = todo[i : i + batch]
        k, s = load(TAPES, names), load(KRAKEN, names)
        cells, frames, kept = [], {}, []
        for name in names:
            a = k[name][~k[name]["block"]]
            if len(a) < 100:
                continue
            got, tables = one_window(Window(name, m.loc[name], a, s[name]))
            cells.append(got)
            kept.append(name)
            for key, f in tables.items():
                frames.setdefault(key, []).append(f.assign(window=name))
        stamp = f"{int(time.time() * 1000)}"
        for key, parts in frames.items():
            f = pd.concat(parts, ignore_index=True)
            floats = f.select_dtypes("float64").columns
            f.astype(dict.fromkeys(floats, "float32")).to_parquet(CACHE / f"{key}-{stamp}.parquet", index=False)
        packed = {key: np.stack([x[key] for x in cells]) for key in cells[0]}
        packed = {key: v if v.dtype == np.int16 or key == "info" else v.astype(np.float32) for key, v in packed.items()}
        np.savez(CACHE / f"cells-{stamp}.npz", names=np.array(kept), **packed)
    if todo:
        print(f"cache: added {len(todo)} windows in {time.monotonic() - began:.0f} s, {len(done) + len(todo)} in total")


# --------------------------------------------------------------------------- #
# Stage 2: report
# --------------------------------------------------------------------------- #

VIEWS = ("all", "half A", "half B", "Apr-Aug", "Sep-Dec")
MIN_TRADES, MIN_DAYS = 200, 30  # a rule with less is not ranked


@dataclass
class Cache:
    info: pd.DataFrame  # one row per window
    views: dict[str, np.ndarray]  # which days belong to each part of the sample
    daily: dict[str, np.ndarray]  # results added up by day: [days, ...rules, fields]
    arrays: dict[str, np.ndarray]  # per window
    jumps: pd.DataFrame
    swings: pd.DataFrame
    fills: pd.DataFrame


def epoch_day(date: str) -> int:
    return (pd.Timestamp(date) - pd.Timestamp("1970-01-01")).days


def read_cache() -> Cache:
    paths = sorted(CACHE.glob("cells-*.npz"))
    heads = []
    for path in paths:
        with np.load(path) as z:
            heads.append(pd.DataFrame(z["info"], index=z["names"], columns=["day", "hour", "won", "prints", "orders", "contracts", "kraken", "basis"]))
    info = pd.concat(heads)
    days, where = np.unique(info["day"].to_numpy().astype(int), return_inverse=True)
    info["at"] = where
    opened = pd.to_datetime(info["day"] * 24 + info["hour"], unit="h", utc=True)
    info["month"], info["hour_ny"] = opened.dt.strftime("%Y-%m"), opened.dt.tz_convert("America/New_York").dt.hour
    daily: dict[str, np.ndarray] = {}
    arrays: dict[str, list] = {}
    i = 0
    for path in paths:
        with np.load(path) as z:
            for key in ("market", "delays", "exits", "both", "requote", "scalps", "paces", "lags"):
                x = z[key]
                total = daily.setdefault(key, np.zeros((len(days), *x.shape[1:]), dtype=np.float32 if key == "both" else float))
                for k, row in enumerate(x):
                    total[where[i + k]] += row
            for key in ("scalps", "second", "line"):
                arrays.setdefault(key, []).append(z[key])
            i += len(z["info"])
    # the halves are drawn over the whole calendar, so they do not move when windows arrive
    calendar = np.arange(epoch_day("2026-04-01"), epoch_day("2026-12-06"))
    chosen = np.isin(days, np.random.default_rng(7).permutation(calendar)[: len(calendar) // 2])
    late = days >= epoch_day("2026-09-01")
    views = dict(zip(VIEWS, (np.ones(len(days), dtype=bool), chosen, ~chosen, ~late, late), strict=True))
    frames = {}
    for key in ("jumps", "swings", "fills"):
        f = pd.concat([pd.read_parquet(path) for path in sorted(CACHE.glob(f"{key}-*.parquet"))], ignore_index=True)
        f["window"] = f["window"].astype(str)
        frames[key] = f.assign(day=f["window"].map(info["day"]))
    return Cache(info, views, daily, {k: np.concatenate(v) for k, v in arrays.items()}, **frames)


def rate(n: np.ndarray, s: np.ndarray, keep: np.ndarray | None = None) -> tuple:
    """Trades, average per trade, its 95% margin and t: ``common.clustered`` on sums by day."""
    if keep is not None:
        n, s = n[keep], s[keep]
    n, s = n.astype(float), s.astype(float)
    total, g = n.sum(axis=0), (n > 0).sum(axis=0)
    with np.errstate(all="ignore"):
        mean = s.sum(axis=0) / total
        se = np.sqrt(((s - mean * n) ** 2).sum(axis=0) * g / (g - 1)) / total
        return total, mean, 1.96 * se, mean / se


def pm(mean: float, margin: float) -> str:
    return f"{mean:+.2f} ±{margin:.2f}" if np.isfinite(mean) and np.isfinite(margin) else "-"


def average(x: pd.Series, day: pd.Series) -> str:
    """Average of a table column with its margin, clustered by day."""
    ok = np.isfinite(x)
    r = c.clustered(x[ok], day[ok])
    return pm(r["mean"], 1.96 * r["se"]) if r["days"] > 1 else "-"


def slope(y: pd.Series, x: pd.Series, day: pd.Series) -> str:
    """Change of y per unit of x with a margin clustered by day."""
    a = np.column_stack([np.ones(len(x)), x])
    inv = np.linalg.inv(a.T @ a)
    beta = inv @ a.T @ y.to_numpy()
    score = pd.DataFrame(a * (y.to_numpy() - a @ beta)[:, None]).groupby(day.to_numpy()).sum().to_numpy()
    cov = inv @ (score.T @ score) @ inv * len(score) / (len(score) - 1)
    return pm(beta[1], 1.96 * np.sqrt(cov[1, 1]))


def show(title: str, head: list, rows: list, note: str = "") -> None:
    print(f"\n### {title}\n")
    if note:
        print(note + "\n")
    print("| " + " | ".join(map(str, head)) + " |")
    print("|" + " --- |" * len(head))
    for row in rows:
        print("| " + " | ".join(map(str, row)) + " |")


# ---- the sample ------------------------------------------------------------ #


def the_sample(d: Cache) -> None:
    f = d.info
    rows = [(m, len(g), g["day"].nunique(), *(f"{g[k].median():,.0f}" for k in ("contracts", "prints", "orders", "kraken"))) for m, g in f.groupby("month")]
    rows.append(("all", len(f), f["day"].nunique(), *(f"{f[k].median():,.0f}" for k in ("contracts", "prints", "orders", "kraken"))))
    show("Sample", ["month", "windows", "days", "contracts per window", "prints", "orders", "Kraken trade instants"], rows, "Medians per window.")
    print(f"\nStrike minus Kraken's own average of the same minute: {f['basis'].median():+.2f} bp (middle 90%: {f['basis'].quantile(0.05):+.2f} to {f['basis'].quantile(0.95):+.2f}).")
    half = [f"{v} {f['at'].isin(np.flatnonzero(k)).sum()}" for v, k in d.views.items()]
    print("Windows: " + ", ".join(half) + ".")


def check_quotes(d: Cache) -> None:
    """The rebuilt quote against the exchange's own quote at each minute end."""
    names = d.info.index.tolist()
    f = pd.read_parquet(c.DATA / "kalshi/kxbtc15m_candles_1m.parquet", columns=["ticker", "end_period_ts", "yes_bid_close", "yes_ask_close"], filters=[("ticker", "in", names)])
    f["ticker"] = f["ticker"].astype(str)
    opened = pd.read_parquet(c.DATA / "kalshi/kxbtc15m_markets.parquet", columns=["ticker", "open_time"], filters=[("ticker", "in", names)]).set_index("ticker")["open_time"]
    second = (f["end_period_ts"] - f["ticker"].map(opened)).dt.total_seconds()
    f = f[(second > 0) & (second < 900) & (f["yes_bid_close"] > 0) & (f["yes_ask_close"] < 1)].assign(second=second)
    row, s = d.info.index.get_indexer(f["ticker"]), f["second"].astype(int).to_numpy()
    bid, ask = (d.arrays["second"][row, side, s] / 10 for side in (0, 1))
    b, a = f["yes_bid_close"].to_numpy() * 100, f["yes_ask_close"].to_numpy() * 100
    seen, mid = bid >= 0, (a + b) / 2
    rows = []
    for name, zone in (("10 to 90 cents", (mid > 10) & (mid < 90)), ("below 10 or above 90", (mid <= 10) | (mid >= 90))):
        k = zone & seen
        off = np.abs((bid + ask) / 2 - mid)[k]
        step = 1.0 if name.startswith("10") else 0.1
        rows.append((name, f"{k.sum():,}", f"{np.mean(a[k] - b[k] <= step + 0.01):.1%}", f"{np.mean(off < 0.051):.1%}", f"{off.mean():.3f}", f"{((bid + ask) / 2 - mid)[k].mean():+.3f}"))
    show("The rebuilt quote against the exchange's own minute-end quote", ["price", "minute ends", "real spread is one step", "middle exactly right", "average miss, cents", "bias, cents"], rows,
         f"{len(np.unique(row))} windows (the exchange's minute quotes start on 3 September).")


# ---- 1. who moves first ---------------------------------------------------- #


def who_moves_first(d: Cache) -> None:
    lag = np.arange(-LAG_MAX, LAG_MAX + 1) * LAG_STEP / SEC
    x = d.daily["lags"]
    curve = lambda total: total[..., 0, :] / np.sqrt(total[..., 1, :] * total[..., 2, :])  # noqa: E731
    r = {v: curve(x[k, 0].sum(axis=0)) for v, k in d.views.items()}
    nobody = curve(x[:, 1].sum(axis=0))
    at = [int(np.argmin(np.abs(lag - v))) for v in (-10, -5, -3, -2, -1, -0.5, -0.25, -0.1, -0.05, 0, 0.05, 0.1, 0.25, 0.5, 1, 2, 3, 5, 10)]
    rows = [(f"{lag[i]:+g} s", *(f"{r[v][1, i]:.3f}" for v in ("all", "Apr-Aug", "Sep-Dec")), f"{r['all'][0, i]:.3f}", f"{r['all'][2, i]:.3f}") for i in at]
    show("1a. Correlation of the contract with Kraken, by lag", ["Kraken later by", "real trades at most 1 s apart", "same, Apr-Aug", "same, Sep-Dec", "all neighbouring real trades", "last price on a screen, 1 s changes"], rows,
         "Negative lag: Kraken moved first.")
    draws = np.random.default_rng(1).multinomial(len(x), np.ones(len(x)) / len(x), 1000)
    near = np.abs(lag) <= 2.001
    rows = []
    for name, i in (("real trades at most 1 s apart", 1), ("all neighbouring real trades", 0), ("last price on a screen", 2)):
        boot = curve(np.tensordot(draws, x[:, 0, i], axes=1))
        for what, stat in (("highest", lambda q: lag[q.argmax(axis=-1)]), ("centre within 2 s", lambda q: (q[..., near] * lag[near]).sum(axis=-1) / q[..., near].sum(axis=-1))):
            lo, hi = np.quantile(stat(boot), [0.025, 0.975])
            rows.append((name, what, *(f"{stat(r[v][i]):+.2f}" for v in ("all", "Apr-Aug", "Sep-Dec")), f"{lo:+.2f} to {hi:+.2f}", f"{stat(nobody[i]):+.2f}"))
    show("1b. Where the link is strongest (seconds, positive: Kraken later than the contract)", ["measured on", "point", "all", "Apr-Aug", "Sep-Dec", "95% range, days redrawn", "if nobody led"], rows,
         "Last column: the same measure on a made-up price that reaches both markets at once, traded at the real trade times.  It shows what rare trading alone produces.")

    j = d.jumps
    own = j[j["source"] == "kalshi"]
    rows = []
    for span in SPANS:
        for size in SIZES:
            g = own[(own["size"] == size) & (own["span"] == span)]
            rows.append((f"{size}c in {span:g} s", f"{len(g) / len(d.info):.1f}", *(average(g[f"k{o}"], g["day"]) for o in ("0.25", "1", "10", "60")),
                         f"{-g['c-3'].mean():+.2f}", *(f"{g[f'c{o}'].mean():+.2f}" for o in ("0.5", "1", "3", "10"))))
    show("1c. After a jump of the contract", ["jump", "per window", *(f"contract {o} s later, c" for o in ("0.25", "1", "10", "60")), "Kraken's last price: 3 s up to the jump, bp", *(f"{o} s later" for o in ("0.5", "1", "3", "10"))], rows,
         "In the direction of the jump; first jump in any ten seconds, contract between 10 and 90 cents before it.")

    g = own[(own["size"] == 4) & (own["span"] == 1)]
    rows = []
    for o in (-3, -1, -0.5, 0, 0.25, 0.5, 1, 2, 3, 5, 10, 30):
        fresh = g[f"age{o:g}"] <= 0.25
        moved = g[f"c{o:g}"] - g["c-5"]
        rows.append((f"{o:+g} s", average(g[f"k{o:g}"] - g["k-5"], g["day"]), average(moved, g["day"]), average(moved[fresh], g["day"][fresh]), f"{fresh.mean():.0%}"))
    show(f"1d. Around a jump of 4 cents within 1 second ({len(g):,} jumps)", ["time from the jump", "contract, c", "Kraken's last price, bp", "Kraken where it traded in the last 0.25 s, bp", "share of jumps with such a trade"], rows,
         "Change since five seconds before the jump.  The last price waits for Kraken's next trade; the column next to it only uses prices that were really just traded.")

    rows = []
    known = g["age0"] <= 0.5
    share = g["c_run"] / g["k_run"]
    groups = [("no Kraken trade in the last 0.5 s: cannot tell", ~known), ("Kraken flat or the other way", known & (share <= 0)), ("matched up to a third", known & (share > 0) & (share <= 1 / 3)),
              ("a third to two thirds", known & (share > 1 / 3) & (share <= 2 / 3)), ("two thirds or more", known & (share > 2 / 3))]
    for name, k in groups:
        h = g[k]
        rows.append((name, f"{len(h):,}", *(average(h[f"k{o}"], h["day"]) for o in ("0.5", "3", "10", "60")), *(average(h[f"c{o}"] * h["delta"], h["day"]) for o in ("3", "10"))))
    show("1e. Is the jump already in Kraken's price?  4 cents within 1 second", ["Kraken's move so far", "jumps", *(f"contract {o} s later, c" for o in ("0.5", "3", "10", "60")), *(f"Kraken {o} s later, worth c" for o in ("3", "10"))], rows)
    h = g[known]
    gap = h["k_run"] - h["c_run"]
    print(f"\nPer cent of jump that Kraken has not matched ({len(h):,} jumps with a fresh Kraken trade): the contract moves {slope(h['k10'], gap, h['day'])} c over the next 10 s, Kraken's price {slope(h['c10'] * h['delta'], gap, h['day'])} c worth.")

    rows = []
    for size in (2, 4):
        g = j[(j["source"] == "kraken") & (j["size"] == size) & (j["age-1"] <= 1)]
        for v in ("all", "Apr-Aug", "Sep-Dec"):
            h = g[g["day"].isin(np.unique(d.info["day"])[d.views[v]])]
            rows.append((f"{size} bp in 1 s, {v}", f"{len(h):,}", f"{h['delta'].mean() * size:.1f}", *(average(h[f"k{o}"] - h["k-1"], h["day"]) for o in ("0", "0.1", "0.25", "0.5", "1", "3", "10", "60"))))
    show("1f. After a jump of Kraken: how much of it is in the contract", ["Kraken's jump", "events", "worth about, c", *(f"contract {o} s after, c" for o in ("0", "0.1", "0.25", "0.5", "1", "3", "10", "60"))], rows,
         "Only jumps between two real trades about a second apart.  Contract's change since one second before Kraken's trade.")

    g = own[(own["size"] == 4) & (own["span"] == 1)].dropna(subset=["k_half", "c_half"])
    rows = []
    for late in (0, 1, 2, 3):
        gap = g["c_half"] - g["k_half"] + late
        rows.append((f"{late} s", f"{gap.median():+.2f}", f"{(gap > 0.5).mean():.0%}", f"{(gap.abs() <= 0.5).mean():.0%}", f"{(gap < -0.5).mean():.0%}"))
    show(f"1g. What somebody watching both prices sees ({len(g):,} jumps of 4 cents in which both moved)", ["Bitcoin price on the screen is late by", "median lead of the contract, s", "contract visibly first (over 0.5 s)", "together", "Bitcoin visibly first"], rows,
         "Compares the moments at which each price had made half of its move.")


# ---- 2. how big the swings are --------------------------------------------- #


def hindsight(d: Cache) -> None:
    """The best possible sequence of trades on one-second quotes, one contract at a time."""
    bid, ask = (d.arrays["second"][:, k].astype(float) for k in (0, 1))
    seen, fee = bid >= 0, np.asarray(FEE)
    fb, fa = (fee[np.clip(x, 0, 1000).astype(int)] for x in (bid, ask))
    mid = (bid + ask) / 2
    late = d.info["at"].isin(np.flatnonzero(d.views["Sep-Dec"])).to_numpy()
    # open long, close long, open short (buy NO), close short, in YES prices
    plans = {
        "market in, market out (two fees and the spread)": (ask + fa, bid - fb, bid - fb, ask + fa),
        "market in, resting out, always filled (one fee)": (ask + fa, ask, bid - fb, bid),
        "at the middle price, no costs at all": (mid, mid, mid, mid),
    }
    rows = []
    for name, (buy, sell, short, cover) in plans.items():
        n = len(bid)
        best, count = np.full((3, n), -np.inf), np.zeros((3, n))
        best[0] = 0
        for s in range(5, 896):
            ok = seen[:, s]
            for state, gain in ((1, sell[:, s]), (2, -cover[:, s])):
                better = ok & (best[state] + gain > best[0])
                best[0] = np.where(better, best[state] + gain, best[0])
                count[0] = np.where(better, count[state] + 1, count[0])
            for state, cost in ((1, buy[:, s]), (2, -short[:, s])):
                better = ok & (best[0] - cost > best[state])
                best[state] = np.where(better, best[0] - cost, best[state])
                count[state] = np.where(better, count[0], count[state])
        cents = best[0] / 10
        rows.append((name, f"{cents.mean():.0f}", f"{cents[~late].mean():.0f}", f"{cents[late].mean():.0f}", f"{count[0].mean():.1f}", f"{cents.sum() / count[0].sum():.1f}"))
    show("2d. A perfect trader who knows the future (the ceiling, not a strategy)", ["how he trades", "cents per contract and window", "Apr-Aug", "Sep-Dec", "trades per window", "cents per trade"], rows, "One contract at a time, quotes once a second.")


def swing_sizes(d: Cache) -> None:
    f, n = d.swings, len(d.info)
    f = f.assign(moved=(f["p1"] - f["p0"]).abs(), lasts=f["t1"] - f["t0"])
    late = f["window"].map(d.info["at"]).isin(np.flatnonzero(d.views["Sep-Dec"]))
    n_late = int(d.info["at"].isin(np.flatnonzero(d.views["Sep-Dec"])).sum())
    rows = []
    for size, g in f.groupby("size"):
        k = late[g.index]
        rows.append((f"{size}c or more", f"{len(g) / n:.1f}", f"{(~k).sum() / (n - n_late):.1f}", f"{k.sum() / n_late:.1f}", f"{g['moved'].median():.1f}", f"{g['lasts'].median():.0f}", f"{g['lasts'].quantile(0.25):.0f} to {g['lasts'].quantile(0.75):.0f}"))
    show("2a. Swings of the middle price per window", ["swing", "per window", "Apr-Aug", "Sep-Dec", "median size, c", "median length, s", "middle half, s"], rows, "From a local low to the next local high, or the other way round.")

    second = d.arrays["second"][:, :, 5:895].astype(float)
    mid = np.where(second[:, 0] >= 0, (second[:, 0] + second[:, 1]) / 20, np.nan)
    cheap = np.fmin(mid, 100 - mid)
    bounds = (0, 5, 10, 20, 35, 50.01)
    from_price = np.fmin(f["p0"], 100 - f["p0"])
    rows = []
    for lo, hi in zip(bounds[:-1], bounds[1:], strict=True):
        minutes = ((cheap >= lo) & (cheap < hi)).sum() / 60
        row = [f"{lo:g} to {min(hi, 50):g}c (or {100 - min(hi, 50):g} to {100 - lo:g}c)", f"{minutes / n:.1f}"]
        for size in (3, 5, 8, 12):
            g = f[(f["size"] == size) & (from_price >= lo) & (from_price < hi)]
            row.append(f"{len(g) / minutes:.2f} / {g['lasts'].median():.0f} s" if len(g) else "0")
        rows.append(row)
    show("2b. Swings by the price they start from: number per minute spent at that price / median length", ["price", "minutes per window", *(f"{s}c or more" for s in (3, 5, 8, 12))], rows)
    rows = []
    for a, b in ((0, 180), (180, 360), (360, 540), (540, 720), (720, 840), (840, 900)):
        row = [f"{(900 - a) / 60:g} to {(900 - b) / 60:g}"]
        for size in (3, 5, 8, 12):
            g = f[(f["size"] == size) & (f["t0"] >= a) & (f["t0"] < b)]
            row.append(f"{len(g) / n / ((b - a) / 60):.2f} / {g['lasts'].median():.0f} s" if len(g) else "0")
        rows.append(row)
    show("2c. Swings by minutes left: number per minute / median length", ["minutes left", *(f"{s}c or more" for s in (3, 5, 8, 12))], rows)
    rows = []
    block = d.info["hour_ny"] // 4
    for b in range(6):
        names = d.info.index[block == b]
        g = f[f["window"].isin(names)]
        rows.append((f"{4 * b:02d}-{4 * b + 4:02d}", len(names), *(f"{(g['size'] == s).sum() / max(len(names), 1):.1f}" for s in (3, 5, 8, 12))))
    show("2c (continued). Swings per window by hour of day, New York time", ["hours", "windows", *(f"{s}c or more" for s in (3, 5, 8, 12))], rows)
    hindsight(d)
    rows = []
    for price in (5, 10, 20, 35, 50):
        spread = 0.1 if price < 10 else 1.0
        fee = 100 * float(c.taker_fee(price / 100))
        rows.append((f"{price}c or {100 - price}c", f"{fee:.2f}", f"{2 * fee + spread:.1f}", f"{fee:.1f}", "0"))
    show("2e. What the price must move before a trade earns anything, cents", ["price", "fee per market order", "market in and out", "market in, resting out at the ask", "resting both ways"], rows)


# ---- 3 to 6. rules ---------------------------------------------------------- #


def market_orders(d: Cache) -> None:
    x = d.daily["market"].sum(axis=4)  # [days, signals, ways, exits, fields]
    n = len(d.info)
    res = {k: rate(x[..., 0], x[..., i]) for k, i in (("net", 1), ("move", 2), ("fees", 3), ("next", 4))}
    names = [*SIGNALS, PLACEBO]
    rows = []
    for i in [len(SIGNALS), *map(names.index, SELECTED)]:
        t, move, w, _ = (v[i, 0, 1] for v in res["move"])
        fees, net, m = res["fees"][1][i, 0, 1], res["net"][1][i, 0, 1], res["net"][2][i, 0, 1]
        rows.append((names[i], f"{t / n:.0f}", pm(move, w), f"{move - fees - net:.2f}", f"{fees:.2f}", pm(net, m), f"{res['next'][1][i, 0, 1]:+.2f}"))
    show("3a. Where the money goes: follow the signal at market, sell at market 10 seconds later (cents per contract)", ["signal", "trades per window", "price moves our way", "spread paid", "fees", "left", "same, filled at the next real trades"], rows)
    rows = []
    for i, name in enumerate(SIGNALS):
        row = [name, f"{res['net'][0][i, 0, 1] / n:.0f}"]
        for e in (1, 3):
            row += [pm(res["move"][1][i, 0, e], res["move"][2][i, 0, e]), pm(res["net"][1][i, 0, e], res["net"][2][i, 0, e]), pm(res["net"][1][i, 1, e], res["net"][2][i, 1, e])]
        rows.append(row)
    show("3b. Every signal (cents per contract)", ["signal", "trades per window", "move in 10 s", "follow, net", "fade, net", "move in 60 s", "follow, net", "fade, net"], rows)
    rows = []
    for name in ("jump 4c in 1 s", "trend 10c in 15 s", "kraken 2 sd in 5 s", "contract 2 sd from 60 s average"):
        i = names.index(name)
        for way in (0, 1):
            rows.append((f"{WAYS[way]} {name}", *(pm(res["net"][1][i, way, e], res["net"][2][i, way, e]) for e in range(len(EXITS)))))
    show("3c. Every exit for four of the signals (net cents per contract)", ["rule", *EXITS], rows, "Target and stop exits give up after 120 seconds; so does the signal flip.")
    y = d.daily["delays"].sum(axis=5)
    _, mean, margin, _ = rate(y[..., 0], y[..., 1])
    rows = [(name, *(pm(mean[i, k, 0, 1], margin[i, k, 0, 1]) for k in range(len(DELAYS)))) for i, name in enumerate(SELECTED)]
    show("3d. Reaction time: follow at market, out after 60 seconds (net cents per contract)", ["signal", *(f"{v:g} s" for v in DELAYS)], rows)
    z = d.daily["market"][:, :-1]
    rows = []
    for zone, cut in (("5-20c", slice(0, 2)), ("20-80c", slice(2, 3)), ("80-95c", slice(3, 5))):
        q = z[:, :, :, :, cut].sum(axis=4)
        for way in (0, 1):
            for e in (1, 3, 4):
                cell = q[:, :, way, e].sum(axis=1)  # all 43 signals together
                a, b, f = (rate(cell[:, 0], cell[:, k]) for k in (1, 2, 3))
                rows.append((zone, WAYS[way], EXITS[e], f"{a[0]:,.0f}", pm(b[1], b[2]), f"{f[1]:.2f}", pm(a[1], a[2])))
    show("3e. By price of the contract bought, all signals together (cents per contract)", ["price paid", "way", "exit", "trades", "move", "fees", "net"], rows)


def better_moment(d: Cache) -> None:
    """Is there a time or a price at which following a jump comes close to paying?"""
    j = d.jumps
    j = j[(j["source"] == "kalshi") & (j["size"] == 4) & (j["span"] == 1)]
    price = np.clip(j["start"] - j["g"] * j["k-1"], 1, 99)  # after the jump: ``start`` is the price one second before
    j = j.assign(ten=j["k10"] - j["k0.25"], sixty=j["k60"] - j["k0.25"], far=(price - 50).abs(),
                 cost=np.where((price > 10) & (price < 90), 1.0, 0.1) + 200 * c.taker_fee(price / 100),
                 left=15 - j["t"] / 60, hour=j["window"].map(d.info["hour_ny"]), weekend=(j["day"] + 3) % 7 >= 5)
    groups = [("all", np.ones(len(j), dtype=bool))]
    groups += [(f"{a} to {b} minutes left", (j["left"] <= a) & (j["left"] > b)) for a, b in ((15, 12), (12, 9), (9, 6), (6, 3), (3, 1))]
    groups += [(f"{h:02d} to {h + 4:02d} h New York", j["hour"].between(h, h + 3)) for h in range(0, 24, 4)]
    groups += [("Monday to Friday", ~j["weekend"]), ("weekend", j["weekend"])]
    groups += [("price after the jump 30 to 70c", j["far"] <= 20), ("10 to 30c or 70 to 90c", (j["far"] > 20) & (j["far"] <= 40)), ("below 10c or above 90c", j["far"] > 40)]
    rows = [(name, f"{k.sum():,}", average(j["ten"][k], j["day"][k]), average(j["sixty"][k], j["day"][k]), f"{j['cost'][k].mean():.2f}") for name, k in groups]
    show("3f. Is there a better moment to follow a jump of 4 cents within 1 second?", ["when", "jumps", "still to come from 0.25 s to 10 s, c", "from 0.25 s to 60 s, c", "cost of market in and out, c"], rows,
         "Middle price in the direction of the jump.  It has to beat the cost in the last column.  No rule enters in the last minute.")


def resting_exit(d: Cache) -> None:
    x = d.daily["exits"].sum(axis=6)  # [days, signals, ways, y, limits, fills, fields]
    t, mean, margin, _ = rate(x[..., 0], x[..., 1])
    done = rate(x[..., 0], x[..., 2])[1]
    rows = []
    for i, name in enumerate(SELECTED):
        for way in (0, 1):
            rows.append((f"{WAYS[way]} {name}", *(f"{pm(mean[i, way, 2, 1, q], margin[i, way, 2, 1, q])} ({done[i, way, 2, 1, q]:.0%})" for q in range(len(QUEUES)))))
    show("4a. Market order in, resting sell 3 cents higher, out at market after 30 seconds", ["rule", *FILLS], rows, "Net cents per contract (share sold at the target).")
    i = SELECTED.index("kraken 2 sd in 5 s")
    rows = []
    for li, limit in enumerate(LIMITS):
        for yi, y in enumerate(Y):
            rows.append((f"+{y}c, {limit} s", *(f"{pm(mean[i, 0, yi, li, q], margin[i, 0, yi, li, q])} ({done[i, 0, yi, li, q]:.0%})" for q in range(len(QUEUES)))))
    show("4b. Follow 'kraken 2 sd in 5 s': every target and time limit", ["exit", *FILLS], rows, "Net cents per contract (share sold at the target).")


def resting_sides(d: Cache) -> None:
    n = len(d.info)
    x = d.daily["both"].sum(axis=8)  # [days, refs, x, fills, cancels, y, limits, cuts, fields]
    t, mean, margin, _ = rate(x[..., 0], x[..., 1])
    done = rate(x[..., 0], x[..., 2])[1]
    for q in (0, 2, 3, 4):
        rows = [(f"{xc}c below the ask", f"{t[0, xi, q, 0, 0, 1, 0] / n:.0f}", *(pm(mean[0, xi, q, 0, yi, 1, 0], margin[0, xi, q, 0, yi, 1, 0]) for yi in range(len(Y)))) for xi, xc in enumerate(X)]
        show(f"5a. Resting buy, resting sell, 30 seconds: fills assumed '{FILLS[q]}'", ["buy waits", "trades per window (+1c)", *(f"sell +{y}c" for y in Y)], rows, "Net cents per contract.  The buy is re-priced every five seconds; what is left after 30 seconds is sold at market.")
    g = d.daily["both"].sum(axis=8).sum(axis=2)  # all five levels at once
    gt, gm, gw, _ = rate(g[..., 0], g[..., 1])
    rows = [(f"sell +{y}c, {limit} s", *(f"{pm(gm[0, q, 0, yi, li, 0], gw[0, q, 0, yi, li, 0])} ({gt[0, q, 0, yi, li, 0] / n:.0f})" for q in range(len(QUEUES)))) for yi, y in enumerate(Y) for li, limit in enumerate(LIMITS)]
    show("5b. Grid: buys waiting 1, 2, 3, 5 and 8 cents below at the same time", ["exit", *FILLS], rows, "Net cents per contract (trades per window).")
    rows = []
    for r, ref in enumerate(REFS):
        for xi, yi in ((0, 0), (2, 2), (3, 3)):
            rows.append((ref, f"{X[xi]}c below, sell +{Y[yi]}c", *(pm(mean[r, xi, q, 0, yi, 1, 0], margin[r, xi, q, 0, yi, 1, 0]) for q in range(len(QUEUES)))))
    show("5c. Waiting below the price or below Kraken's fair value (30 seconds)", ["measured from", "rule", *FILLS], rows, "Net cents per contract.")
    rows = []
    for xi, yi in ((0, 0), (2, 2), (3, 3)):
        for ci, react in enumerate(CANCELS):
            rows.append((f"{X[xi]}c below, sell +{Y[yi]}c", "never" if react is None else f"after {react:g} s", *(f"{pm(mean[0, xi, q, ci, yi, 1, 0], margin[0, xi, q, ci, yi, 1, 0])} ({t[0, xi, q, ci, yi, 1, 0] / n:.0f})" for q in (0, 2, 4))))
    show("5d. Pulling the waiting buy when Kraken moves a cent against it (30 seconds)", ["rule", "pulled", *(FILLS[q] for q in (0, 2, 4))], rows, "Net cents per contract (trades per window).")
    rows = []
    for xi, yi in ((0, 0), (2, 2), (3, 3), (4, 4)):
        for li, limit in enumerate(LIMITS):
            rows.append((f"{X[xi]}c below, sell +{Y[yi]}c, {limit} s", *(pm(mean[0, xi, q, 0, yi, li, si], margin[0, xi, q, 0, yi, li, si]) for q in (0, 2, 4) for si in (0, 1))))
    show("5e. Time limit and stop loss", ["rule", *(f"{FILLS[q]}, {s}" for q in (0, 2, 4) for s in ("no stop", "stop at -5c"))], rows, "Net cents per contract.")
    z = d.daily["requote"].sum(axis=8)  # [days, seconds, x, fills, 1, y, limits, 1, fields]
    _, rm, rw, _ = rate(z[..., 0], z[..., 1])
    rows = []
    for xi, yi in ((0, 0), (2, 2), (3, 3)):
        for name, m_, w_ in (("every second", rm[0], rw[0]), ("every 5 seconds", None, None), ("every 15 seconds", rm[1], rw[1])):
            cells = [pm(m_[xi, k, 0, yi, 1, 0], w_[xi, k, 0, yi, 1, 0]) if m_ is not None else pm(mean[0, xi, q, 0, yi, 1, 0], margin[0, xi, q, 0, yi, 1, 0]) for k, q in enumerate(FEW)]
            rows.append((f"{X[xi]}c below, sell +{Y[yi]}c", name, *cells))
    show("5f. How often the waiting buy is re-priced (30 seconds)", ["rule", "re-priced", *(FILLS[q] for q in FEW)], rows, "Net cents per contract.")


def unsold(d: Cache) -> None:
    """Does it help to keep what did not sell, instead of paying to leave?"""
    rows = []
    both, exits = d.daily["both"].sum(axis=8), d.daily["exits"].sum(axis=6)
    i = SELECTED.index("kraken 2 sd in 5 s")
    cases = [(f"resting buy {X[k]}c below, sell +{Y[k]}c", lambda q, k=k: both[:, 0, k, q, 0, k, 1, 0]) for k in (0, 2, 3)]
    cases.append(("follow kraken 2 sd in 5 s at market, sell +3c", lambda q: exits[:, i, 0, 2, 1, q]))
    for name, cell in cases:
        for q in (0, 2, 3, 4):
            x = cell(q)
            rows.append((name, FILLS[q], f"{1 - x[:, 2].sum() / x[:, 0].sum():.0%}", *(pm(*rate(x[:, 0], x[:, f])[1:3]) for f in (1, 4, 3))))
    show("5j. Contracts that did not sell within 30 seconds: three ways to count them", ["rule", "fills assumed", "not sold", "sold at market", "worth the middle price", "kept to the result"], rows, "Net cents per contract, all trades together.")


def after_a_dip(d: Cache) -> None:
    f = d.fills
    offs = (0, 0.5, 1, 5, 10, 30, 60, 120)
    rows = []
    for q in FEW:
        for xc in X:
            g = f[(f["x"] == xc) & (f["queue"] == q)]
            rows.append((FILLS[q], f"{xc}c", f"{len(g):,}", *(average(g[f"p{o:g}"], g["day"]) if o in (0, 10, 60) else f"{g[f'p{o:g}'].mean():+.2f}" for o in offs)))
    show("5g. The price after a waiting buy is filled on a dip (middle price minus the price paid, cents)", ["fills assumed", "waited below", "fills", *(f"{o:g} s" for o in offs)], rows)
    rows = []
    for q in FEW:
        for xc in X:
            g = f[(f["x"] == xc) & (f["queue"] == q)]
            row = [FILLS[q], f"{xc}c"]
            for r in RACES:
                decided = g[g[f"r{r}"] != 0]
                up = c.clustered(decided[f"r{r}"] > 0, decided["day"])
                fair = float(np.clip((r + decided["p0"]) / (2 * r), 0, 1).mean())
                row.append(f"{up['mean']:.0%} ±{1.96 * up['se']:.0%} ({fair:.0%})")
            rows.append(row)
    show("5h. Does it come back?  Share of dips after which the price first rose that far above the price paid, rather than falling as far below", ["fills assumed", "waited below", *(f"{r}c up before {r}c down" for r in RACES)], rows,
         "In brackets: the share a coin would give, starting from where the price stood right after the fill (a rough yardstick, since prices move in steps).  Dips with neither move within 120 seconds are left out.")
    rows = []
    for q in FEW:
        g = f[(f["queue"] == q) & (f["x"] == 3)]
        for name, k in (("Kraken had not moved against it", g["c_move"] > -0.5), ("Kraken had taken 0.5 to 3c off", (g["c_move"] <= -0.5) & (g["c_move"] > -3)), ("Kraken had taken over 3c off", g["c_move"] <= -3)):
            h = g[k]
            rows.append((FILLS[q], name, f"{len(h):,}", f"{len(h) / len(g):.0%}", *(average(h[f"p{o:g}"], h["day"]) for o in (0, 10, 60)), average(h["f10"], h["day"])))
    show("5i. The same for buys 3 cents below, by what Kraken did while the order waited", ["fills assumed", "Kraken", "fills", "share of fills", "at once", "10 s", "60 s", "Kraken's fair value, next 10 s"], rows, "Cents.")


def survival(x: np.ndarray, col: int) -> np.ndarray:
    """Share of lines at least as long as each edge of ``SIZE_BINS``."""
    n = x[:, 0]
    risk = np.maximum(n[::-1].cumsum()[::-1], 1)
    return np.concatenate([[1.0], np.cumprod(1 - x[:, col] / risk)])[:-1]


def the_scalp(d: Cache) -> None:
    x, line = d.daily["scalps"], d.arrays["line"]
    n = len(d.info)
    same = np.arange(len(LINE))
    for post, how in enumerate(POSTS):
        rows = []
        for q, ahead in enumerate(LINE):
            cell = x[:, post, q, q, 0, 0]
            row = [f"{ahead:,}", f"{cell[:, 0].sum() / n:.0f}", f"{cell[:, 2].sum() / cell[:, 0].sum():.0%}"]
            row += [pm(*rate(cell[:, 0], cell[:, 1], d.views[v])[1:3]) for v in VIEWS]
            rows.append(row)
        show(f"6a. The one-cent scalp, {how}: by place in line", ["contracts ahead, each way", "trades per window", "sold at +1c", *VIEWS], rows,
             "Buy at the best bid, sell one cent higher, at market after 30 seconds, prices of 10 to 90 cents.  Net cents per contract.")
    rows = []
    for view, k in (("Apr-Aug", d.views["Apr-Aug"]), ("Sep-Dec", d.views["Sep-Dec"])):
        w = d.info["at"].isin(np.flatnonzero(k)).to_numpy()
        for a, age in enumerate(("under 0.1 s", "0.1 to 0.5 s", "0.5 to 5 s", "over 5 s")):
            z = line[w, a].sum(axis=0)
            low, high = survival(z, 2), survival(z, 1)
            short = [f"{1 - high[np.searchsorted(SIZE_BINS, v)]:.0%} to {1 - low[np.searchsorted(SIZE_BINS, v)]:.0%}" for v in (25, 100, 500, 2000)]
            median = [f"{SIZE_BINS[min(np.argmax(s <= 0.5), len(s) - 1)]:,.0f}" if (s <= 0.5).any() else "over 100,000" for s in (low, high)]
            rows.append((view, age, f"{z[:, 0].sum():,.0f}", f"{median[0]} to {median[1]}", *short))
    show("6b. How long the line at the best price really is", ["period", "the price has been the best one for", "orders that hit it", "median contracts waiting", *(f"share under {v:,}" for v in (25, 100, 500, 2000))], rows,
         "Survival estimate: an order that empties a price shows its line, one that does not shows only that the line was longer.  The two figures treat a price that vanishes right after the order as emptied, or not.")
    paces = d.daily["paces"]  # [days, reaction, posts, ahead in, ahead out, fields]
    rows = []
    for post, how in enumerate(POSTS):
        for q, ahead in enumerate(PACE_LINE):
            cells = {v: paces[:, k, post, q, q] for k, v in enumerate(PACES)} | {LATENCY / SEC: x[:, post, LINE.index(ahead), LINE.index(ahead), 0, 0]}
            rows.append((how, ahead, *(f"{pm(*rate(cells[v][:, 0], cells[v][:, 1])[1:3])} ({cells[v][:, 0].sum() / n:.0f})" for v in sorted(cells))))
    show("6c. The one-cent scalp by reaction time", ["buy at", "contracts ahead, each way", *(f"{v:g} s" for v in sorted((*PACES, LATENCY / SEC)))], rows,
         "Net cents per contract (trades per window).  The place in line is assumed here; in a real book it is what the reaction time buys.")
    # dollars: contract number k of our own order has k - 1 of ours in front of it
    cents = d.arrays["scalps"][:, :, same, same, 0, 0, 1]  # [windows, posts, place in line]
    rows = []
    late = d.info["at"].isin(np.flatnonzero(d.views["Sep-Dec"])).to_numpy()
    for post, how in enumerate(POSTS):
        for ahead in (0, 100, 500):
            for size in (10, 50, 200):
                places = ahead + np.arange(size)
                hi = np.clip(np.searchsorted(LINE, places, side="right"), 1, len(LINE) - 1)
                part = (places - np.take(LINE, hi - 1)) / (np.take(LINE, hi) - np.take(LINE, hi - 1))
                per = (cents[:, post][:, hi - 1] * (1 - part) + cents[:, post][:, hi] * part).sum(axis=1) / 100  # dollars per window
                r = [c.clustered(per[k], d.info["day"].to_numpy()[k]) for k in (np.ones(n, dtype=bool), ~late, late)]
                by_day = pd.Series(per).groupby(d.info["day"].to_numpy()).agg(["sum", "size"])
                worst = by_day.loc[by_day["sum"].idxmin()]
                rows.append((how, ahead, size, *(f"{96 * v['mean']:+,.0f} ±{96 * 1.96 * v['se']:,.0f}" for v in r), f"{per.min():+,.2f}", f"{worst['sum']:+,.2f} ({worst['size']:.0f})", f"{(per < 0).mean():.0%}"))
    show("6d. The scalp in dollars per day (96 windows), if those places in line could be had", ["buy at", "contracts ahead of us", "our size", "all", "Apr-Aug", "Sep-Dec", "worst window, $", "worst day in the sample, $ (its windows)", "windows that lose"], rows,
         f"Our own contracts wait behind each other.  The sample holds at most {d.info.groupby('day').size().max()} of the 96 windows of any day, so a real worst day is not in it.")


# ---- 7. the scoreboard ------------------------------------------------------ #


def scoreboard(d: Cache) -> None:
    rows, looks, rules = [], [], {}

    def add(family: str, under: str, n: np.ndarray, s: np.ndarray, label) -> None:
        """One family of rules under one assumption; n and s are [days, ...rules]."""
        r = {v: rate(n, s, k) for v, k in d.views.items()}
        total, _, _, t = r["all"]
        fit = (total >= MIN_TRADES) & ((n > 0).sum(axis=0) >= MIN_DAYS)
        with np.errstate(invalid="ignore"):
            up = {v: (r[v][1] > 0) & fit for v in VIEWS}
        everywhere = up["half A"] & up["half B"] & up["Apr-Aug"] & up["Sep-Dec"]
        looks.append((int(fit.sum()), everywhere, t))
        rules[family] = n[0].size
        best = np.unravel_index(np.argmax(np.where(fit, r["half A"][1], -np.inf)), total.shape)
        rows.append([family, under, n[0].size, int(up["half A"].sum()), int(everywhere.sum()), "", label(*best), *(pm(r[v][1][best], r[v][2][best]) for v in VIEWS[1:]), f"{t[best]:+.1f}"])

    def ending(ci: int, yi: int, li: int, si: int) -> str:
        pulled = "" if CANCELS[ci] is None else f", pulled {CANCELS[ci]:g} s after Kraken"
        return f"+{Y[yi]}c, {LIMITS[li]} s{pulled}" + ("" if CUT[si] is None else ", stop -5c")

    m = d.daily["market"][:, :-1]  # without the coin flip
    for zone, cut in (("all prices", slice(None)), ("5-20c", slice(0, 2)), ("80-95c", slice(3, 5))):
        x = m[:, :, :, :, cut].sum(axis=4)
        add("market in, market out", zone, x[..., 0], x[..., 1], lambda i, w, e: f"{WAYS[w]} {SIGNALS[i]}, exit {EXITS[e]}")
    x = d.daily["delays"].sum(axis=5)
    add("the same at seven reaction times", "all prices", x[..., 0], x[..., 1], lambda i, k, w, e: f"{WAYS[w]} {SELECTED[i]} after {DELAYS[k]:g} s, exit {('10 s', '60 s')[e]}")
    zones = (("all prices", slice(None)), ("5-20c", slice(0, 1)), ("80-95c", slice(2, 3)))
    for zone, cut in zones:
        y = d.daily["exits"][:, :, :, :, :, :, cut].sum(axis=6)
        for q, fill in enumerate(FILLS):
            add("market in, resting out", f"{zone}, {fill}", y[..., q, 0], y[..., q, 1], lambda i, w, yi, li: f"{WAYS[w]} {SELECTED[i]}, +{Y[yi]}c, {LIMITS[li]} s")
    for zone, cut in zones:
        y = d.daily["both"][:, :, :, :, :, :, :, :, cut].sum(axis=8)
        for q, fill in enumerate(FILLS):
            add("resting both ways", f"{zone}, {fill}", y[:, :, :, q, ..., 0], y[:, :, :, q, ..., 1], lambda r, xi, *rest: f"{X[xi]}c below {REFS[r]}, {ending(*rest)}")
    y = d.daily["both"].sum(axis=8).sum(axis=2)
    for q, fill in enumerate(FILLS):
        add("grid of five waiting buys", f"all prices, {fill}", y[:, :, q, ..., 0], y[:, :, q, ..., 1], lambda r, *rest: f"below {REFS[r]}, {ending(*rest)}")
    y = d.daily["requote"].sum(axis=8)
    for k, q in enumerate(FEW):
        add("re-priced every 1 or 15 s", f"all prices, {FILLS[q]}", y[:, :, :, k, 0, :, :, 0, 0], y[:, :, :, k, 0, :, :, 0, 1], lambda s, xi, yi, li: f"{X[xi]}c below, +{Y[yi]}c, {LIMITS[li]} s, every {REQUOTES[s]} s")
    y = d.daily["scalps"]
    for q, ahead in enumerate(LINE):
        add("scalp at the best bid", f"10-90c, {ahead:,} ahead each way", y[:, :, q, q, ..., 0], y[:, :, q, q, ..., 1], lambda p, yi, li: f"{POSTS[p]}, +{SCALP_Y[yi]}c, {SCALP_LIMITS[li]} s")
    y = d.daily["paces"]
    for q, ahead in enumerate(PACE_LINE):
        add("the same at three other reaction times", f"10-90c, {ahead:,} ahead each way", y[:, :, :, q, q, 0], y[:, :, :, q, q, 1], lambda k, p: f"{POSTS[p]}, +1c, 30 s, after {PACES[k]:g} s")

    total = sum(k for k, _, _ in looks)
    bar = sps.norm.isf(0.025 / total)
    for row, (_, everywhere, t) in zip(rows, looks, strict=True):
        with np.errstate(invalid="ignore"):
            row[5] = int((everywhere & (t > bar)).sum())
    show("7a. Scoreboard: every family, the best rule chosen on half A and followed through",
         ["family", "prices and fills", "rules", "above zero on half A", "above zero in all four parts", "and beyond luck", "best on half A", *VIEWS[1:], "t, all"], rows,
         f"Net cents per contract.  A rule needs {MIN_TRADES} trades on {MIN_DAYS} days to be ranked.  The four parts are half A, half B, April to August and September to December.  "
         f"{sum(rules.values()):,} different rules gave {total:,} results, counting price zones and fill assumptions, so luck alone reaches |t| = {bar:.1f} (and {sps.norm.isf(0.025 / sum(rules.values())):.1f} for the rules alone).")


def report() -> None:
    d = read_cache()
    print(f"# Swing trading on KXBTC15M: {len(d.info)} windows, {d.info['day'].nunique()} days")
    for part in (the_sample, check_quotes, who_moves_first, swing_sizes, market_orders, better_moment, resting_exit, resting_sides, after_a_dip, unsold, the_scalp, scoreboard):
        part(d)


if __name__ == "__main__":
    build()
    report()
