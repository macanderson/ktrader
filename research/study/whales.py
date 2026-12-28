"""Whales and flow on KXBTC15M: who trades, who wins, and does following anybody pay?

Kalshi's public tape is anonymous.  All it shows is what an order looked like when it hit the
book: time, side, size, price, how many resting orders it consumed.  This study rebuilds the
orders, sorts them by what can be seen, and measures each kind against the price it paid, the
price a follower would have paid a moment later, the market 1 s to 5 min on, and settlement.

Definitions
  order       all prints with the same ticker, microsecond and taker side (one matching event)
  side price  what the taker paid per $1 contract: YES price for a YES buyer, else 1 - YES price
  at stake    contracts x min(side price, 1 - side price): the smaller of what the taker can lose
              and win.  Dollars paid alone would crown 165,000 lots bought at 99.9 cents, which
              stand to win $165, and contracts alone would crown lottery tickets at 0.1 cent
  quote       the latest print sets one side; the other side is one typical spread away
  follower    buys the same side at order time + delay.  He pays the dearer of the quote standing
              at that instant and the next price another taker actually paid, plus the taker fee.
              When nobody trades that side again there is no fill and no trade
  race        third or later order without ticket mark on one side within 20 ms.  Nobody clicks
              that fast, so these are programs reacting to the same event
  ticket      premium plus fee stops less than one 0.01-contract step below a whole dollar: the
              mark of an order entered as "buy $10 worth", most likely in the app or on the website
  in play     side price 5 to 95 cents and more than 60 s left; the main tables use only these

Two stages.  ``build`` turns raw tapes into three caches under data/study/whales (one row per
order; one row per window and 5-second step; one row per resting order tried) and only touches
windows it has not seen.
``analyse`` prints every table.  Development period only: nothing that closes after
``common.HOLDOUT_15M`` is ever read.

Averages are per order unless a table says otherwise; all use ratio-estimator errors clustered
by day, so windows of the same day count as one draw.  +- is a 95% margin throughout.

Every trading rule goes through ``judge``, which counts it and scores it on four splits:
April-August, September-December, "explored" (the first EXPLORED windows of the randomly
ordered download queue, the only ones looked at while the rules were written) and "fresh"
(all later windows, first looked at after the list was frozen: a clean test).

Which windows a run uses: the queue is in random order, so its first FIRST_RUN windows are a
random sample.  Tables 1 to 13 rest on them (the sample of the report).  Every window that
arrived later goes into tables 14 and 15: an idea that came out of the first complete run, and
the headline results once more with unchanged rules.  A rerun adds whatever tapes are new.
With 1,027 windows on disk a run takes 90 s of processor time and 1.5 GB of memory.

Usage: uv run --with pandas --with pyarrow --with scipy python research/study/whales.py
       --all        every window in every table: 0.1 s and 2.7 MB of memory per window
       --first 80   tables 1 to 13 from the first 80 windows: what was known when the rules were fixed
       --no-build   leaves the cache as it is
"""

from __future__ import annotations

import json
import sys
import time

import numpy as np
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq

import common as c

CACHE = c.STUDY / "whales"
TAPES = c.DATA / "kalshi/tapes/full"
KRAKEN = c.DATA / "spot/kraken_windows"
SLICES = c.DATA / "kalshi/exchange/slices"

SEC = 1_000_000  # tape clock: microseconds since the window opened
WINDOW = 900 * SEC
HORIZONS = (1, 5, 10, 30, 60, 300)
DELAYS = (0.1, 0.25, 0.5, 1, 2, 3, 5, 10)
SPOT_LAGS = (1, 5, 10, 30, 60)
JUMP_BP = 2.0  # a Kraken move of this size within one second is a "jump"
RACE_US = 20_000  # orders on one side this close together are racing each other
STEP = 5  # seconds between decision points of the flow grid
NONE = -1  # marks a missing price in integer columns
EXPLORED = 80  # windows, in queue order, looked at before the rule list was frozen
FIRST_RUN = 557  # windows in the first complete run
BLOCK = 500  # later windows are read this many at a time
REST = 60  # seconds a resting order stays in the book before it is cancelled


# --------------------------------------------------------------------------- #
# Stage 1: raw tapes -> orders and grid
# --------------------------------------------------------------------------- #


def markets() -> pd.DataFrame:
    """Development windows with outcome, clock and trailing size; the row label is the window id."""
    cols = ["ticker", "open_time", "close_time", "result", "volume"]
    m = pd.read_parquet(c.DATA / "kalshi/kxbtc15m_markets.parquet", columns=cols)
    m = m[(m["close_time"] <= c.HOLDOUT_15M) & m["result"].isin(["yes", "no"])]
    m = m.sort_values("close_time")
    m["y"] = m["result"].eq("yes").astype(np.int8)
    m["open_us"] = m["open_time"].dt.tz_localize(None).to_numpy(dtype="datetime64[us]").astype(np.int64)
    m["day"] = (m["open_us"] // (86_400 * SEC)).astype(np.int32)
    # mean contracts per window over the previous 24 h: known when this window opens
    m["v24"] = m["volume"].rolling(96, min_periods=48).mean().shift(1)
    return m


def merge_prints(us: np.ndarray, yes: np.ndarray, n: np.ndarray, buy: np.ndarray) -> dict[str, np.ndarray]:
    """One row per matching event.  Prices are integer mills (tenths of a cent)."""
    side = np.where(buy, yes, 1000 - yes).astype(np.int64)
    new = np.ones(len(us), dtype=bool)
    new[1:] = (us[1:] != us[:-1]) | (buy[1:] != buy[:-1])
    at = np.flatnonzero(new)
    oid = np.cumsum(new) - 1
    size = np.add.reduceat(n, at)
    dollars = np.add.reduceat(n * side / 1000.0, at)
    fee = np.add.reduceat(0.07 * side / 1000.0 * (1 - side / 1000.0) * n, at)
    worst, best = np.maximum.reduceat(side, at), np.minimum.reduceat(side, at)
    ranked = np.lexsort((side, oid))
    step = np.ones(len(us), dtype=np.int64)
    step[1:] = (side[ranked][1:] != side[ranked][:-1]) | (oid[ranked][1:] != oid[ranked][:-1])
    cost = dollars + fee
    whole = np.ceil(cost - 1e-6)
    short = (whole - cost) / (0.01 * cost / size)  # distance to the whole dollar in 0.01-contract steps
    integer = np.abs(size - np.round(size)) < 1e-6
    ticket = (cost >= 0.95) & (short < 1.02) & ~integer
    b = buy[at]
    return {
        "t": us[at], "buy": b, "n": size, "paid": dollars / size, "best": best, "worst": worst,
        "last": np.where(b, worst, 1000 - worst),  # YES price at which the order stopped
        "prints": np.minimum(np.diff(np.append(at, len(us))), 32_000), "levels": np.add.reduceat(step, at),
        "integer": integer, "ticket": np.where(ticket, whole, 0),
    }  # fmt: skip


def quotes(buy: np.ndarray, last: np.ndarray, us: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Bid and ask (YES, mills) after each order, using only this and earlier orders.

    The typical spread is the running mean gap between adjacent opposite-side orders less than
    250 ms apart, separately for the cent and the tenth-of-a-cent price zones, started at one tick.
    """
    fine = (last < 100) | (last > 900)
    size = np.where(fine, 1.0, 10.0)
    gap = np.zeros(len(last))
    gap[1:] = np.where(buy[1:], last[1:] - last[:-1], last[:-1] - last[1:])
    flip = np.zeros(len(last), dtype=bool)
    flip[1:] = (buy[1:] != buy[:-1]) & (us[1:] - us[:-1] < SEC // 4) & (fine[1:] == fine[:-1])
    spread = np.empty(len(last))
    for zone in (fine, ~fine):
        use = flip & zone
        total = np.cumsum(np.where(use, np.clip(gap, size, 10 * size), 0.0))
        spread[zone] = ((10 * size + total) / (10 + np.cumsum(use)))[zone]
    spread = np.maximum(np.round(spread), 1)
    ask = np.where(buy, last, np.minimum(last + spread, 1000))
    bid = np.where(buy, np.maximum(last - spread, 0), last)
    return bid.astype(np.int16), ask.astype(np.int16)


def before(times: np.ndarray, at: np.ndarray) -> np.ndarray:
    """Index of the last event at or before ``at`` (-1 when there is none)."""
    return np.searchsorted(times, at, side="right") - 1


def take(values: np.ndarray, idx: np.ndarray, ok: np.ndarray) -> np.ndarray:
    return np.where(ok, values[np.clip(idx, 0, len(values) - 1)], NONE).astype(np.int16)


def next_fill(us: np.ndarray, price: np.ndarray, at: np.ndarray) -> np.ndarray:
    """First price paid on one side strictly after ``at``."""
    if not len(us):
        return np.full(len(at), NONE, dtype=np.int16)
    j = np.searchsorted(us, at, side="right")
    return take(price, j, j < len(us))


def jumps(us: np.ndarray, lp: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Moments when Kraken first stands JUMP_BP away from its price one second earlier."""
    move = lp - lp[np.maximum(before(us, us - SEC), 0)]
    state = np.where(move >= JUMP_BP, 1, np.where(move <= -JUMP_BP, -1, 0))
    prev = np.concatenate([[0], state[:-1]])
    start = (state != 0) & (state != prev)
    return us[start], state[start]


def same_size_before(cents: np.ndarray, us: np.ndarray, within: int) -> np.ndarray:
    """How many orders of exactly this many contracts came in the last ``within`` microseconds."""
    order = np.lexsort((us, cents))
    c_, u_ = cents[order], us[order]
    key = c_.astype(np.float64) * 2.0**31 + u_  # both ascending, so one sorted key suffices
    lo = np.maximum(np.searchsorted(key, key - within, side="left"), np.searchsorted(c_, c_, side="left"))
    out = np.empty(len(us), dtype=np.int64)
    out[order] = np.arange(len(us)) - lo
    return np.minimum(out, 30_000)


def same_side_before(us: np.ndarray, buy: np.ndarray, count: np.ndarray, within: int) -> np.ndarray:
    """How many earlier orders flagged in ``count`` hit the same side in the last ``within`` microseconds."""
    out = np.zeros(len(us), dtype=np.int64)
    for side in (True, False):
        mine = np.flatnonzero(buy == side)
        seen = np.concatenate([[0], np.cumsum(count[mine])])
        out[mine] = seen[np.arange(len(mine))] - seen[np.searchsorted(us[mine], us[mine] - within, side="left")]
    return out


def rest_fills(us: np.ndarray, reach: np.ndarray, at: np.ndarray, bid: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Would a bid placed at ``at`` be hit before it is cancelled?

    ``us``/``reach`` are the opposite takers and the worst price each accepted.  "touch": somebody
    sold at our price, so we are filled if first in the queue.  "through": somebody sold below it,
    so we are filled wherever we stood.  The truth lies in between; the queue is not on the tape.
    """
    touch, through = np.zeros(len(at), dtype=bool), np.zeros(len(at), dtype=bool)
    lo, hi = np.searchsorted(us, at, side="right"), np.searchsorted(us, at + REST * SEC, side="right")
    for i, (a, b, x) in enumerate(zip(lo.tolist(), hi.tolist(), (1000 - bid).tolist())):
        if b > a:
            worst = reach[a:b].max()
            touch[i], through[i] = worst >= x, worst > x
    return touch, through


def one_window(w: int, us: np.ndarray, yes: np.ndarray, n: np.ndarray, buy: np.ndarray, cus: np.ndarray, cpx: np.ndarray) -> tuple[dict, dict, dict]:
    """Orders, grid and resting orders of one window; ``cus``/``cpx`` are Kraken trade times and prices."""
    r = merge_prints(us, yes, n, buy)
    t, b, best = r["t"], r["buy"], r["best"]
    bid, ask = quotes(b, r["last"], t)
    lp = 1e4 * np.log(cpx)
    now = lp[np.maximum(before(cus, t), 0)]
    kinds = {"t": np.int32, "buy": bool, "n": np.float32, "paid": np.float32, "best": np.int16, "worst": np.int16, "prints": np.int16, "levels": np.int16, "integer": bool, "ticket": np.int32}
    o = {"w": np.full(len(t), w, dtype=np.int32), **{k: r[k].astype(v) for k, v in kinds.items()}}
    o["same60"] = same_size_before(np.round(r["n"] * 100).astype(np.int64), t, 60 * SEC).astype(np.int16)
    o["bid0"] = np.concatenate([[NONE], bid[:-1]]).astype(np.int16)
    o["ask0"] = np.concatenate([[NONE], ask[:-1]]).astype(np.int16)
    for h in HORIZONS:
        j, ok = before(t, t + h * SEC), t + h * SEC < WINDOW
        o[f"bid{h}"], o[f"ask{h}"] = take(bid, j, ok), take(ask, j, ok)
    for back in (10, 60):
        j = before(t, t - back * SEC)
        o[f"was{back}"] = take(bid + ask, j, j >= 0)  # twice the midpoint this long ago
    buys, sells = (t[b], best[b]), (t[~b], best[~b])
    for d in DELAYS:
        when = t + int(d * SEC)
        o[f"next{d}"] = np.where(b, next_fill(*buys, when), next_fill(*sells, when)).astype(np.int16)
        j = before(t, when)
        o[f"seen{d}"] = np.where(b, ask[j], 1000 - bid[j]).astype(np.int16)  # quote at that instant
    for k in SPOT_LAGS:
        past, ahead = lp[np.maximum(before(cus, t - k * SEC), 0)], lp[np.maximum(before(cus, t + k * SEC), 0)]
        o[f"spot-{k}"] = np.clip(100 * (now - past), -32_000, 32_000).astype(np.int16)
        o[f"spot+{k}"] = np.where(t + k * SEC < WINDOW, np.clip(100 * (ahead - now), -32_000, 32_000), -32_768).astype(np.int16)
    o["race"] = np.minimum(same_side_before(t, b, r["ticket"] == 0, RACE_US), 30_000).astype(np.int16)
    ju, js = jumps(cus, lp)
    ju, js = np.concatenate([[-2_000_000_000], ju, [2_000_000_000]]), np.concatenate([[0], js, [0]])
    j = before(ju, t)  # the last jump up to now; j + 1 is the next one, for descriptive tables only
    o["jump_age"], o["jump"] = np.minimum(t - ju[j], 2_000_000_000).astype(np.int32), js[j].astype(np.int8)
    o["next_jump_in"], o["next_jump"] = np.minimum(ju[j + 1] - t, 2_000_000_000).astype(np.int32), js[j + 1].astype(np.int8)

    g = np.arange(STEP, 900, STEP, dtype=np.int64) * SEC
    j = before(t, g)
    grid = {"w": np.full(len(g), w, dtype=np.int32), "s": (g // SEC).astype(np.int16), "bid": take(bid, j, j >= 0), "ask": take(ask, j, j >= 0)}
    for d in DELAYS:  # what a buyer of either side pays: the dearer of standing quote and next price paid
        when = g + int(d * SEC)
        a, z, j = next_fill(*buys, when), next_fill(*sells, when), before(t, when)
        grid[f"yes{d}"] = np.where((a < 0) | (j < 0), NONE, np.maximum(a, ask[j])).astype(np.int16)
        grid[f"no{d}"] = np.where((z < 0) | (j < 0), NONE, np.maximum(z, 1000 - bid[j])).astype(np.int16)
    for h in HORIZONS:
        j, ok = before(t, g + h * SEC), g + h * SEC < WINDOW
        grid[f"bid{h}"], grid[f"ask{h}"] = take(bid, j, ok), take(ask, j, ok)
    gl = lp[np.maximum(before(cus, g), 0)]
    for k in SPOT_LAGS:
        grid[f"spot-{k}"] = (gl - lp[np.maximum(before(cus, g - k * SEC), 0)]).astype(np.float32)

    # a bid at the best price behind every large order, and on both sides every 5 s for comparison
    stake = r["n"] * np.minimum(r["paid"], 1 - r["paid"])
    big = np.flatnonzero(stake >= 250)
    when = np.concatenate([t[big], g, g])
    side = np.concatenate([b[big], np.ones(len(g), dtype=bool), np.zeros(len(g), dtype=bool)])
    pad = np.zeros(2 * len(g))
    rest = {"w": np.full(len(when), w, dtype=np.int32), "t": when.astype(np.int32), "buy": side, "stake": np.concatenate([stake[big], pad]).astype(np.float32), "ticket": np.concatenate([r["ticket"][big], pad]).astype(np.int32)}
    for d in (1, 5):
        at = when + d * SEC
        j = before(t, at)
        price = np.where(j < 0, NONE, np.where(side, bid[j], 1000 - ask[j]))
        touch, through = np.zeros(len(at), dtype=bool), np.zeros(len(at), dtype=bool)
        for yes_side, (us_, reach) in ((True, (t[~b], r["worst"][~b])), (False, (t[b], r["worst"][b]))):
            on = side == yes_side
            touch[on], through[on] = rest_fills(us_, reach, at[on], price[on])
        rest |= {f"price{d}": price.astype(np.int16), f"touch{d}": touch & (price > 0), f"through{d}": through & (price > 0)}
    return o, grid, rest


def ledger(folder) -> list[dict]:
    path = folder / "ledger.jsonl"
    return [json.loads(x) for x in path.read_text().splitlines() if x.strip()] if path.exists() else []


def part_index(folder) -> dict[str, list]:
    """Which files hold which ticker (the downloaders never rewrite a finished part)."""
    where: dict[str, list] = {}
    for path in sorted(folder.glob("part-*.parquet")):
        for name in pd.read_parquet(path, columns=["ticker"])["ticker"].astype(str).unique():
            where.setdefault(name, []).append(path)
    return where


def clock(frame: pd.DataFrame, open_us: int) -> np.ndarray:
    return frame["time"].dt.tz_localize(None).to_numpy(dtype="datetime64[us]").astype(np.int64) - open_us


def build(batch: int = 40) -> int:
    """Add every window that is complete in both ledgers and not cached yet; return the total."""
    CACHE.mkdir(parents=True, exist_ok=True)
    m = markets().reset_index(names="w").set_index("ticker")
    done_path = CACHE / "done.json"
    done = set(json.loads(done_path.read_text())) if done_path.exists() else set()
    have = {r["ticker"] for r in ledger(TAPES) if r.get("complete")} & {r["ticker"] for r in ledger(KRAKEN) if r["trades"] > 0}
    todo = (have & set(m.index)) - done
    if not todo:
        return len(done)
    began = time.monotonic()
    kal, spot = part_index(TAPES), part_index(KRAKEN)
    # neighbours in the same raw file are processed together, so each file is read about once
    names = sorted((x for x in todo if x in kal and x in spot), key=lambda x: (str(kal[x][0]), str(spot[x][0])))

    def load(where: dict, some: list[str]) -> dict[str, pd.DataFrame]:
        files = sorted({p for x in some for p in where[x]})
        f = pd.concat([pd.read_parquet(p, filters=[("ticker", "in", some)]) for p in files], ignore_index=True)
        return dict(list(f.groupby(f["ticker"].astype(str), sort=False)))

    for i in range(0, len(names), batch):
        some = names[i : i + batch]
        k, s = load(kal, some), load(spot, some)
        rows: dict[str, list] = {"orders": [], "grid": [], "rest": []}
        for name in some:
            a, q, row = k[name][~k[name]["block"]], s[name], m.loc[name]
            us, cu = clock(a, row["open_us"]), clock(q, row["open_us"])
            i1, i2 = np.argsort(us, kind="stable"), np.argsort(cu, kind="stable")
            made = one_window(int(row["w"]), us[i1], a["yes_mills"].to_numpy()[i1].astype(np.int64), a["count"].to_numpy()[i1], a["taker_yes"].to_numpy()[i1], cu[i2], q["price"].to_numpy()[i2])
            for kind, part in zip(rows, made):
                rows[kind].append(part)
        stamp = int(time.time() * 1000)
        for kind, parts in rows.items():
            table = pa.table({key: np.concatenate([r[key] for r in parts]) for key in parts[0]})
            pq.write_table(table, CACHE / f"{kind}-{stamp}.parquet", compression="zstd", use_dictionary=False)
        done |= set(some)
        done_path.write_text(json.dumps(sorted(done)))
    print(f"cache: added {len(names)} windows in {time.monotonic() - began:.0f} s, {len(done)} in total\n")
    return len(done)


# --------------------------------------------------------------------------- #
# Stage 2: reading the caches, statistics
# --------------------------------------------------------------------------- #

STAKES = (0, 1, 10, 50, 100, 250, 500, 1000, 2500, np.inf)  # dollars at stake
STAKE_NAMES = ["under $1", "$1-10", "$10-50", "$50-100", "$100-250", "$250-500", "$500-1k", "$1k-2.5k", "over $2.5k"]
SMALL, LARGE, WHALE = 50, 250, 1000
PERIODS = ("all", "Apr-Aug", "Sep-Dec")
RULES: list[dict] = []  # every trading rule evaluated, with its scores


def fee(p: np.ndarray) -> np.ndarray:
    """common.taker_fee without the rounding to a millionth, which is invisible here and slow."""
    return 0.07 * p * (1 - p)


def queue_end() -> int:
    """Tables 1 to 13 use the first this many windows of the download queue."""
    if "--first" in sys.argv:
        return int(sys.argv[sys.argv.index("--first") + 1])
    return 10**9 if "--all" in sys.argv else FIRST_RUN


class Orders:
    """Cached orders that pass ``keep``; columns are read when asked for."""

    def __init__(self, keep=None, start: int = 0, end: int | None = None) -> None:
        self.parts = sorted(CACHE.glob("orders-*.parquet"))
        self.keep = None
        m = markets()
        self.m = m
        place = m["ticker"].map({r["ticker"]: i for i, r in enumerate(ledger(TAPES))})  # position in the queue
        w, t, paid, n = self.raw("w"), self.raw("t"), self.raw("paid"), self.raw("n")
        left = (WINDOW - t) / SEC
        end = queue_end() if end is None else end
        if start > 0 or end < 10**9:
            self.keep = np.isin(w, m.index[(place >= start) & (place < end)])
        if keep is not None:
            self.keep = keep(paid, left) & (True if self.keep is None else self.keep)
        if self.keep is not None:
            w, t, paid, n, left = (x[self.keep] for x in (w, t, paid, n, left))
        self.w, self.t, self.paid, self.n, self.left = w, t, paid, n, left.astype(np.float32)
        self.buy = self["buy"]
        self.starts = np.flatnonzero(np.diff(w, prepend=-1))  # each window is one block of rows
        self.wins = np.unique(w)
        assert len(self.wins) == len(self.starts), "a window is cached twice"
        self.wi = np.searchsorted(self.wins, w).astype(np.int32)
        info = m.loc[self.wins]
        self.days, self.wd = np.unique(info["day"].to_numpy(), return_inverse=True)
        self.d = self.wd[self.wi].astype(np.int32)  # day index of each order
        month = info["close_time"].dt.month.to_numpy()
        day_month = np.zeros(len(self.days), dtype=int)
        day_month[self.wd] = info["open_time"].dt.month.to_numpy()
        self.month = month[self.wi].astype(np.int8)
        late = day_month >= 9
        self.fresh = place.loc[self.wins].to_numpy() >= EXPLORED  # by window
        self.period = {"all": np.ones(len(self.days), dtype=bool), "Apr-Aug": ~late, "Sep-Dec": late}
        self.win = (info["y"].to_numpy()[self.wi] == 1) == self.buy
        self.stake = self.n * np.minimum(self.paid, 1 - self.paid)

    def raw(self, name: str) -> np.ndarray:
        return np.concatenate([pq.read_table(p, columns=[name])[name].to_numpy() for p in self.parts])

    def __getitem__(self, name: str) -> np.ndarray:
        x = self.raw(name)
        return x if self.keep is None else x[self.keep]

    # every price below is the price of the side the taker bought, in dollars, NaN when unknown
    def mid(self, h: int) -> np.ndarray:
        bid, ask = self[f"bid{h}"], self[f"ask{h}"]
        yes = (bid.astype(np.float32) + ask) / 2000
        yes[(bid < 0) | (ask < 0)] = np.nan
        return np.where(self.buy, yes, 1 - yes)

    def exit(self, h: int) -> np.ndarray:
        """What selling the side again brings after h seconds, before the second fee."""
        bid, ask = self[f"bid{h}"].astype(np.float32), self[f"ask{h}"].astype(np.float32)
        out = np.where(self.buy, bid, 1000 - ask) / 1000
        out[(bid < 0) | (ask < 0)] = np.nan
        return out

    def follow(self, delay: float, kind: str = "dearer") -> np.ndarray:
        """What a copy of the order costs ``delay`` seconds later (NaN when nobody trades that side again)."""
        paid = self[f"next{delay}"].astype(np.float32) / 1000
        paid[paid < 0] = np.nan
        if kind == "next":
            return paid
        quote = self[f"seen{delay}"].astype(np.float32) / 1000
        quote[np.isnan(paid)] = np.nan
        return quote if kind == "quote" else np.maximum(paid, quote)

    def sums(self, x: np.ndarray, mask: np.ndarray, weight: np.ndarray | None = None) -> tuple[np.ndarray, np.ndarray]:
        """Sum of ``x`` and of its weights over the masked orders, by day."""
        rows = np.flatnonzero(mask)
        if len(rows) < len(mask) // 6:
            sx, sw, _ = day_sums(self.d[rows], len(self.days), x[rows], None if weight is None else weight[rows])
        else:  # large classes: summing whole windows in place is several times faster
            w = (np.isfinite(x) & mask).astype(np.float64)
            if weight is not None:
                w *= weight
            by_window = (np.add.reduceat(v, self.starts) for v in (np.nan_to_num(x) * w, w))
            sx, sw = (np.bincount(self.d[self.starts], v, len(self.days)) for v in by_window)
        return sx.reshape(-1), sw.reshape(-1)

    def window_means(self, x: np.ndarray, mask: np.ndarray, weight: np.ndarray | None = None) -> tuple[np.ndarray, np.ndarray]:
        """Like ``sums``, but every window counts once: busy windows cannot carry the result."""
        on = np.flatnonzero(mask & np.isfinite(x))
        w = np.ones(len(on)) if weight is None else weight[on].astype(np.float64)
        total, size = (np.bincount(self.wi[on], v, len(self.wins)) for v in (x[on] * w, w))
        has = size > 0
        return np.bincount(self.wd[has], total[has] / size[has], len(self.days)), np.bincount(self.wd[has], minlength=len(self.days)).astype(np.float64)

    def avg(self, x: np.ndarray, mask: np.ndarray, weight: np.ndarray | None = None) -> str:
        """Average of ``x`` over the masked orders with its margin, in cents, clustered by day."""
        r, se = ratio(*self.sums(x, mask, weight))
        return cents(float(r), float(se))

    def spot(self, lag: str) -> np.ndarray:
        """Kraken move in bp, signed so that plus means towards the side bought."""
        x = self[f"spot{lag}"].astype(np.float32)
        x[x == -32_768] = np.nan
        return np.where(self.buy, x, -x) / 100


def day_sums(d: np.ndarray, days: int, x: np.ndarray, weight: np.ndarray | None = None, cell: np.ndarray | None = None, cells: int = 1) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Sums of weight x value, weight, and counts per (cell, day), ignoring NaN values."""
    ok = np.isfinite(x)
    key = d[ok] if cell is None else cell[ok].astype(np.int64) * days + d[ok]
    w = None if weight is None else weight[ok].astype(np.float64)
    v = x[ok] if w is None else x[ok] * w
    size = cells * days
    sx = np.bincount(key, v, size).reshape(cells, days)
    count = np.bincount(key, minlength=size).reshape(cells, days).astype(np.float64)
    return sx, (count if w is None else np.bincount(key, w, size).reshape(cells, days)), count


def ratio(sx: np.ndarray, sw: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Weighted mean per row and its standard error, one draw per day (last axis)."""
    total = np.maximum(sw.sum(-1), 1e-12)
    r = sx.sum(-1) / total
    g = (sw > 0).sum(-1)
    e = sx - r[..., None] * sw
    se = np.sqrt((e**2).sum(-1) * g / np.maximum(g - 1, 1)) / total
    return np.where(g > 1, r, np.nan), np.where(g > 1, se, np.nan)


def cents(r: float, se: float) -> str:
    return "" if not np.isfinite(r) else f"{100 * r:+.2f} ±{196 * se:.2f}"


def judge(family: str, rule: str, delay: float, how: str, pnl: np.ndarray, d: np.ndarray, late: np.ndarray, fresh: np.ndarray) -> dict:
    """Score one trading rule: net dollars per contract of each trade, ``d`` its day, ``late`` by day."""
    ok = np.isfinite(pnl)
    days = len(late)
    key = d[ok] + days * fresh[ok]
    sx = np.bincount(key, pnl[ok], 2 * days).reshape(2, days)
    sw = np.bincount(key, minlength=2 * days).reshape(2, days).astype(np.float64)
    ax, aw = sx.sum(0), sw.sum(0)
    row = {"family": family, "rule": rule, "delay": f"{delay:g}s", "exit": how, "trades": int(aw.sum()), "days": int((aw > 0).sum())}
    for label, (x, w) in {"all": (ax, aw), "Apr-Aug": (ax[~late], aw[~late]), "Sep-Dec": (ax[late], aw[late]), "explored": (sx[0], sw[0]), "fresh": (sx[1], sw[1])}.items():
        r, se = (float(v) for v in ratio(x, w))
        row[label], row[f"_m {label}"], row[f"_t {label}"] = cents(r, se), r, r / se if se > 0 else np.nan
    RULES.append(row)
    return row


def show(title: str, rows: list[dict] | pd.DataFrame) -> None:
    f = rows if isinstance(rows, pd.DataFrame) else pd.DataFrame(rows)
    print(f"\n== {title}")
    print(f.to_string(index=False))


# --------------------------------------------------------------------------- #
# Tables 1-3: the sample, the quote estimate, orders and their sizes
# --------------------------------------------------------------------------- #


def table_sample(o: Orders) -> None:
    rows = []
    for k in sorted(set(o.month)):
        s = o.month == k
        nw = len(np.unique(o.wi[s]))
        stake, play = o.stake[s], (o.paid[s] >= 0.05) & (o.paid[s] <= 0.95) & (o.left[s] > 60)
        q = np.quantile(stake, [0.5, 0.9, 0.99, 0.999])
        paid = np.quantile((o.n * o.paid)[s], [0.5, 0.99, 0.999])
        big = np.sort(stake)[::-1]
        rows.append({"month": k, "windows": nw, "orders/window": f"{s.sum() / nw:,.0f}", "contracts/window": f"{o.n[s].sum() / nw:,.0f}",
                     "$ at stake/window": f"{stake.sum() / nw:,.0f}", "in play": f"{play.mean():.0%}",
                     "median $": f"{q[0]:.1f}", "p90": f"{q[1]:.0f}", "p99": f"{q[2]:.0f}", "p99.9": f"{q[3]:,.0f}",
                     "paid: median $": f"{paid[0]:.1f}", "paid p99": f"{paid[1]:.0f}", "paid p99.9": f"{paid[2]:,.0f}",
                     "top 1% share of stake": f"{big[: len(big) // 100].sum() / big.sum():.0%}"})  # fmt: skip
    show("1a orders by month (one order = one matching event); dollars are 'at stake' unless marked 'paid'", rows)

    f = pd.DataFrame({"wi": o.wi, "stake": o.stake, "n": o.n})
    g = f.groupby("wi")
    v = np.log(o.m.loc[o.wins, "v24"].to_numpy())
    rows = []
    for name, y in [("orders per window", g.size()), ("median contracts", g["n"].median()), *[(f"p{100 * q:g} at stake", g["stake"].quantile(q)) for q in (0.5, 0.9, 0.99, 0.999)]]:
        slope, base = np.polyfit(v, np.log(y.to_numpy()), 1)
        rows.append({"per window": name, "elasticity to trailing volume": f"{slope:.2f}", "at 0.3M contracts": f"{np.exp(base + slope * np.log(3e5)):,.1f}", "at 3M contracts": f"{np.exp(base + slope * np.log(3e6)):,.1f}"})
    show("1b did orders grow with the market?  1.00 = in step with volume, 0.00 = not at all", rows)


def stake_quantile_curve(o: Orders, q: float) -> np.ndarray:
    """Size exceeded by a share 1 - q of orders, as a power of trailing volume, for each order."""
    v = np.log(o.m.loc[o.wins, "v24"].to_numpy())
    y = np.log(pd.Series(o.stake).groupby(o.wi).quantile(q).to_numpy())
    slope, base = np.polyfit(v, y, 1)
    return np.exp(base + slope * v)[o.wi]


def table_quotes(grid: pd.DataFrame, m: pd.DataFrame, wins: np.ndarray) -> None:
    grid = grid[grid["w"].isin(wins)]
    q = pd.read_parquet(c.DATA / "kalshi/kxbtc15m_candles_1m.parquet", columns=["ticker", "end_period_ts", "yes_bid_close", "yes_ask_close"])
    ids = m.loc[np.unique(grid["w"])].reset_index(names="w")[["ticker", "w", "open_time"]]
    q = q.merge(ids, on="ticker")
    q["s"] = (q["end_period_ts"] - q["open_time"]).dt.total_seconds().astype(int)
    j = grid[(grid["s"] % 60 == 0) & (grid["bid"] >= 0)][["w", "s", "bid", "ask"]].merge(q, on=["w", "s"])
    j = j[j["yes_bid_close"].notna() & j["yes_ask_close"].notna()]
    err = (j["bid"] + j["ask"]) / 20 - 50 * (j["yes_bid_close"] + j["yes_ask_close"])
    wide = 100 * (j["yes_ask_close"] - j["yes_bid_close"])
    print(f"\n== 2 quote rebuilt from the tape against the exchange's minute-end quote: {j['w'].nunique()} windows since 3 Sep, {len(j):,} minutes")
    print(f"midpoint identical (within 0.05c) {np.mean(err.abs() < 0.051):.0%}, average miss {err.mean():+.3f}c, average absolute miss {err.abs().mean():.3f}c; quoted spread one tick or less {np.mean(wide < 1.01):.0%}")


def table_merge(o: Orders) -> None:
    """How much do the answers move when prints a few milliseconds apart are called one order?"""
    rows = []
    same = np.zeros(len(o.w), dtype=bool)
    same[1:] = (o.w[1:] == o.w[:-1]) & (o.buy[1:] == o.buy[:-1])
    gap = np.zeros(len(o.w), dtype=np.int64)
    gap[1:] = o.t[1:].astype(np.int64) - o.t[:-1]
    dollars, worst, best = o.n * o.paid, o["worst"], o["best"]
    mid10, follow1 = o.mid(10), o.follow(1)
    for ms in (0, 1, 5, 20):
        first = np.flatnonzero(~(same & (gap <= 1000 * ms)))
        last = np.append(first[1:], len(o.w)) - 1
        n = np.add.reduceat(o.n.astype(np.float64), first)
        paid = np.add.reduceat(dollars, first) / n
        stake = n * np.minimum(paid, 1 - paid)
        reach = np.maximum.reduceat(worst, first) - np.minimum.reduceat(best, first)
        play = (paid >= 0.05) & (paid <= 0.95) & (o.left[last] > 60)
        big, d = play & (stake >= WHALE), o.d[last]
        row = {"tolerance": "same microsecond" if ms == 0 else f"{ms} ms", "orders/window": f"{len(first) / len(o.wins):,.0f}", "p99 $": f"{np.quantile(stake, 0.99):.0f}",
               "p99.9 $": f"{np.quantile(stake, 0.999):,.0f}", "over $1k/window": f"{(stake >= WHALE).sum() / len(o.wins):.1f}", "share over several prices": f"{np.mean(reach > 0):.1%}"}  # fmt: skip
        for name, x in (("over $1k: after 10s", mid10[last] - paid), ("settled", o.win[last] - paid), ("follow 1s later, settled, net", o.win[last] - follow1[last] - fee(follow1[last]))):
            sx, sw, _ = day_sums(d[big], len(o.days), x[big])
            r, se = ratio(sx, sw)
            row[name] = cents(r[0], se[0])
        rows.append(row)
    show("3 merging prints into orders: exact microsecond against looser rules (cents per contract, in play)", rows)


def table_tickets(o: Orders) -> None:
    """Is the ticket mark real?  Popular amounts, and the same test at amounts nobody would type."""
    ticket, whole = o["ticket"], o["integer"]
    late = o.period["Sep-Dec"][o.d]
    kinds = {"ticket mark": ticket > 0, "whole number of contracts": (ticket == 0) & whole, "fractional, no mark (mostly what was left at a price)": (ticket == 0) & ~whole}
    big = o.stake >= WHALE
    show("1c what order counts look like", [{"count": k, "orders, Apr-Aug": f"{np.mean(x[~late]):.0%}", "orders, Sep-Dec": f"{np.mean(x[late]):.0%}", "$ at stake": f"{o.stake[x].sum() / o.stake.sum():.0%}", f"orders of ${WHALE:,}+": f"{np.mean(x[big]):.0%}"} for k, x in kinds.items()])
    amounts = pd.Series(ticket[ticket > 0]).value_counts(normalize=True)
    print("most common ticket amounts: " + ", ".join(f"${a:,} {v:.1%}" for a, v in amounts.head(16).items()) + f"; together {amounts.head(16).sum():.0%} of tickets")
    each = o.paid + fee(o.paid)  # dollars per contract, fee included
    cost, step = o.n * each, 0.01 * each
    base = (o["levels"] == 1) & ~whole & (cost >= 1)

    def near(shift: float) -> np.ndarray:
        x = cost - shift
        short = (np.ceil(x - 0.05 * step) - x) / step
        return short < 1.02

    rows = []
    real, fake = near(0), [near(x) for x in (0.13, 0.37, 0.53, 0.71)]
    for lo, hi in ((1, 10), (10, 50), (50, 250), (250, 1000), (1000, np.inf)):
        on = base & (cost >= lo) & (cost < hi)
        a, b = real[on].mean(), np.mean([x[on].mean() for x in fake])
        rows.append({"dollars spent": f"${lo:,}-{hi:,}" if np.isfinite(hi) else f"${lo:,} and more", "fractional orders": f"{on.sum():,}", "stop just short of a whole dollar": f"{a:.1%}", "stop just short of $x.13, .37, .53, .71": f"{b:.2%}", "marks that are real": f"{1 - b / a:.0%}"})
    show("1d the ticket mark against chance (orders filled at one price)", rows)


# --------------------------------------------------------------------------- #
# Tables 4-5: does size know something?
# --------------------------------------------------------------------------- #


def situation(o: Orders) -> tuple[np.ndarray, int]:
    """Cell of comparable orders: time left x price paid x what Kraken and Kalshi did in the last 10 s.

    Kraken trades only every second or two and reacts after Kalshi, so Kalshi's own move is the
    better record of what everybody could already see when the order went in.
    """
    left = np.digitize(o.left, [120, 240, 420, 660])
    price = np.digitize(o.paid, [0.1, 0.2, 0.35, 0.5, 0.65, 0.8, 0.9])
    spot = np.digitize(o.spot("-10"), [-1.5, -0.3, 0.3, 1.5])
    now, was = (o["bid0"].astype(np.int32) + o["ask0"]) / 20, o["was10"] / 20
    move = np.where((o["was10"] < 0) | (o["bid0"] < 0), 0, np.where(o.buy, now - was, was - now))
    own = np.digitize(move, [-3, -0.7, 0.7, 3])
    return ((left * 8 + price) * 5 + spot) * 5 + own, 5 * 8 * 5 * 5


def table_size_effect(o: Orders, tickets: bool = True) -> None:
    """Raw result by size, then larger against small orders in the same situation, then dose-response.

    With ``tickets=False`` orders with a ticket mark are left out of both sides of the comparison.
    """
    band = np.digitize(o.stake, STAKES[1:-1])
    k, days = len(STAKE_NAMES), len(o.days)
    cell, cells = situation(o)
    small = np.asarray([b <= SMALL for b in STAKES[1:]])
    base = {"settled": o.win - o.paid, **{f"{h}s": o.mid(h) - o.paid for h in HORIZONS}}
    lead = {f"Kraken +{h}s": o.spot(f"+{h}") / 100 for h in SPOT_LAGS}  # so that "cents" prints basis points
    if not tickets:
        base, lead = {k: base[k] for k in ("settled", "1s", "10s", "60s")}, {k: lead[k] for k in ("Kraken +10s",)}
    raw = [{"at stake": n} for n in STAKE_NAMES]
    match = {per: [{"at stake": n} for n in STAKE_NAMES[small.sum() :]] for per in PERIODS}
    slope = [{"horizon": h} for h in (*base, *lead)]
    count = np.bincount(band, minlength=k)
    decade = np.log10(np.maximum(o.stake, 1e-3))
    marked = o["ticket"] > 0
    for name, x in {**base, **lead}.items():
        if not tickets:
            x = np.where(marked, np.nan, x)  # NaN values are skipped everywhere below
        sx, _, sn = day_sums(o.d, days, x, cell=band * cells + cell, cells=k * cells)
        sx, sn = sx.reshape(k, cells, days), sn.reshape(k, cells, days)
        if name in base:
            r, se = ratio(sx.sum(1), sn.sum(1))
            for b in range(k):
                raw[b]["orders"] = f"{count[b]:,}"
                raw[b][name] = cents(r[b], se[b])
        for per in PERIODS:
            in_ = o.period[per]
            ax, an = sx[small][..., in_].sum(0), sn[small][..., in_].sum(0)  # small orders: cell x day
            ref_n = an.sum(1)
            ref = np.where(ref_n > 0, ax.sum(1) / np.maximum(ref_n, 1), np.nan)
            noise = ax - np.nan_to_num(ref)[:, None] * an
            for j, b in enumerate(np.flatnonzero(~small)):
                bx, bn = sx[b][:, in_], sn[b][:, in_] * (ref_n > 0)[:, None]
                own = bn.sum(1)
                total = own.sum()
                gain = (bx * (ref_n > 0)[:, None] - np.nan_to_num(ref)[:, None] * bn).sum(0)
                mean = gain.sum() / total
                infl = gain - mean * bn.sum(0) - (own / np.maximum(ref_n, 1)) @ noise
                g = (bn.sum(0) > 0).sum()
                se = np.sqrt((infl**2).sum() * g / max(g - 1, 1)) / total
                match[per][j][name] = cents(mean, se)
        # slope per tenfold size inside each cell, orders of $10 and more
        ok = np.isfinite(x) & (o.stake >= 10)
        cz, xz, zz, dz = cell[ok], x[ok], decade[ok], o.d[ok]
        nn = np.maximum(np.bincount(cz, minlength=cells), 1)
        xr, zr = xz - (np.bincount(cz, xz, cells) / nn)[cz], zz - (np.bincount(cz, zz, cells) / nn)[cz]
        den = np.bincount(dz, zr * zr, days)
        num = np.bincount(dz, zr * xr, days)
        for per in PERIODS:
            in_ = o.period[per]
            beta = num[in_].sum() / den[in_].sum()
            e = num[in_] - beta * den[in_]
            g = in_.sum()
            next(r for r in slope if r["horizon"] == name)[per] = cents(beta, np.sqrt((e**2).sum() * g / (g - 1)) / den[in_].sum())
    if not tickets:
        show("4e as 4b (all), without ticket orders on either side", match["all"])
        show("4f as 4c, without ticket orders", slope)
        return
    show("4a result of the order itself, before fees: market price later minus price paid, cents per contract", raw)
    for per in PERIODS:
        show(f"4b {per}: larger orders minus small ones (under ${SMALL}) at the same time left, price and recent moves of Kraken and Kalshi (cents; Kraken columns: basis points)", match[per])
    show("4c dose-response: extra cents (Kraken rows: bp) per tenfold increase in size, same comparison, orders over $10", slope)


def table_path(o: Orders) -> None:
    """Market price h seconds after the order, and settlement, against what each buyer paid plus fee."""
    marks = {**{f"{h}s": o.mid(h) for h in HORIZONS}, "settled": o.win.astype(np.float64)}
    groups = {f"under ${SMALL}": o.stake < SMALL, f"${LARGE} and more": o.stake >= LARGE, f"${WHALE:,} and more": o.stake >= WHALE}
    rows: dict[str, list[dict]] = {name: [] for name in groups}
    for d in (0, 0.25, 1, 2, 5, 10):
        pay = o.paid if d == 0 else o.follow(d)
        cost = pay + fee(pay)
        for name, mask in groups.items():
            row = {"order": name, "bought by": "the trader himself" if d == 0 else f"a follower {d:g}s later"}
            for label, x in marks.items():
                row[f"after {label}" if label != "settled" else label] = o.avg(x - cost, mask) if label == "settled" or int(label[:-1]) > d else ""
            rows[name].append(row)
    show("4d market midpoint later minus price paid and one fee, cents per contract (selling out would cost another half spread and fee)", [r for block in rows.values() for r in block])


def racers(o: Orders) -> np.ndarray:
    return (o["race"] >= 2) & (o["ticket"] == 0)


def follow_classes(o: Orders) -> dict[str, np.ndarray]:
    slow, race = o.spot("-10"), racers(o)
    at = np.flatnonzero(race)
    key = (o.w[at].astype(np.int64) * 2 + o.buy[at]) * 2**31 + o.t[at]
    at, key = at[np.argsort(key, kind="stable")], np.sort(key, kind="stable")
    first = np.zeros(len(o.w), dtype=bool)
    first[at[np.diff(key, prepend=-(2**40)) > SEC]] = True
    return {
        "any order under $50": o.stake < SMALL,
        "$250 and more": o.stake >= LARGE,
        "$1,000 and more": o.stake >= WHALE,
        "$2,500 and more": o.stake >= 2500,
        "top 1% for the day's volume": o.stake >= stake_quantile_curve(o, 0.99),
        "top 0.1% for the day's volume": o.stake >= stake_quantile_curve(o, 0.999),
        "$1,000+, Kraken flat for 10s": (o.stake >= WHALE) & (np.abs(slow) < 0.3),
        "$1,000+, against Kraken": (o.stake >= WHALE) & (slow < -0.3),
        "$250+ through 3 or more prices": (o.stake >= LARGE) & (o["levels"] >= 3),
        "every order in a race": race,
        "the start of a race (one trade each)": first,
        "$250+ in a race": race & (o.stake >= LARGE),
    }


def table_follow(o: Orders) -> None:
    """Copy each order of a class: same side, ``delay`` later, fee included."""
    groups = follow_classes(o)
    back = o.exit(60)
    back = back - fee(back)
    late, fresh = o.period["Sep-Dec"], o.fresh[o.wi]
    rows = []
    for d in DELAYS:
        pay = o.follow(d)
        cost = pay + fee(pay)
        for name, mask in groups.items():
            row = {"copy": name, "delay": f"{d:g}s", "who": "bot" if d <= 2 else "person", "paid more than the original": o.avg(pay - o.paid, mask)}
            for how, value in (("settled", o.win), ("sold after 60s", back)):
                r = judge("copy an order class", f"copy {name}", d, how, (value - cost)[mask], o.d[mask], late, fresh[mask])
                for split in ("all", "Apr-Aug", "Sep-Dec", "fresh") if how == "settled" else ("all",):
                    row[f"{how}: {split}"] = r[split]
            rows.append(row)
    f = pd.DataFrame(rows).sort_values("copy", kind="stable", key=lambda x: x.map({n: i for i, n in enumerate(groups)}))
    show("5a copying: net cents per contract after spread and fee (selling after 60 s gets the bid and pays a second fee)", f)


def table_rest(o: Orders) -> None:
    """Follow with a resting order instead: no fee and no spread, but filled when the price comes to us."""
    r = pd.concat([pd.read_parquet(p) for p in sorted(CACHE.glob("rest-*.parquet"))], ignore_index=True)
    r = r[r["w"].isin(o.wins) & (r["t"] < WINDOW - (60 + REST) * SEC)].reset_index(drop=True)
    wi = np.searchsorted(o.wins, r["w"])
    d, fresh, late = o.wd[wi], o.fresh[wi], o.period["Sep-Dec"]
    buy, stake, plain = r["buy"].to_numpy(), r["stake"].to_numpy(), r["ticket"].to_numpy() == 0
    win = (o.m.loc[r["w"], "y"].to_numpy() == 1) == buy
    groups = {"every 5 s, both sides (no signal)": stake == 0, f"behind ${LARGE}+ orders": plain & (stake >= LARGE), f"behind ${WHALE:,}+ orders": plain & (stake >= WHALE)}
    rows = []
    for name, mask in groups.items():
        for delay in (1, 5):
            price = r[f"price{delay}"].to_numpy() / 1000
            on = mask & (price >= 0.05) & (price <= 0.95)
            row = {"bid placed": name, "delay": f"{delay}s"}
            for fill, label in (("touch", "first in the queue"), ("through", "last in the queue")):
                hit = on & r[f"{fill}{delay}"].to_numpy()
                x = judge("rest behind an order class", f"rest {name}", delay, f"settled, {label}", (win - price)[hit], d[hit], late, fresh[hit])
                row |= {f"{label}: filled": f"{hit.sum() / on.sum():.0%}", f"{label}: cents": x["all"], f"{label}: Apr-Aug": x["Apr-Aug"], f"{label}: Sep-Dec": x["Sep-Dec"], f"{label}: fresh": x["fresh"]}
            rows.append(row)
    show(f"5c following with a resting bid at the best price, cancelled after {REST} s, held to settlement, no fee: cents per filled contract", rows)


def table_fill_check(o: Orders) -> None:
    """Is the fill price fair?  Next price somebody paid against the quote standing at that instant."""
    rows = []
    big = o.stake >= WHALE
    for d in (0.1, 1, 3, 10):
        a, b, dear = o.follow(d, "next"), o.follow(d, "quote"), o.follow(d)
        row = {"delay": f"{d:g}s", "nobody traded that side again": f"{np.mean(~np.isfinite(a[big])):.1%}", "next price paid minus standing quote": o.avg(a - b, big)}
        for name, x in (("next price paid", a), ("standing quote", b), ("dearer of both (used)", dear)):
            row[f"settled net at {name}"] = o.avg(o.win - x - fee(x), big)
        rows.append(row)
    show(f"5b fill-price check on orders of ${WHALE:,} and more", rows)


# --------------------------------------------------------------------------- #
# Tables 6-8: who are they?
# --------------------------------------------------------------------------- #


def table_speed(o: Orders) -> None:
    """Who is fast?  Timing against Kraken's jumps, and orders that race each other."""
    ticket = o["ticket"] > 0
    kinds = {"tickets": ticket, "other under $50": ~ticket & (o.stake < SMALL), "$50-250": ~ticket & (o.stake >= SMALL) & (o.stake < LARGE), "$250 and more": ~ticket & (o.stake >= LARGE)}
    side = np.where(o.buy, 1, -1)
    ahead, behind = o["next_jump_in"] / SEC, o["jump_age"] / SEC
    edges = (0, 0.05, 0.1, 0.2, 0.5, 1, 2, 5)
    rows = []
    bins = [("before", a, b, ahead, o["next_jump"]) for a, b in reversed(list(zip(edges, edges[1:])))] + [("after", a, b, behind, o["jump"]) for a, b in zip(edges, edges[1:])]
    for when, a, b, gap, jump in bins:
        on = (gap >= a) & (gap < b)
        row = {"order came": f"{a:g}-{b:g}s {when} Kraken's jump"}
        for name, mask in kinds.items():
            with_it, against = (np.sum(on & mask & (jump * side == sign)) for sign in (1, -1))
            row[name] = f"{with_it / max(against, 1):.2f}"
        rows.append(row)
    show(f"6a orders in the direction of a Kraken jump ({JUMP_BP:g} bp within a second) per order against it, before and after Kraken shows it", rows)

    net = {"after 1s, before fee": o.mid(1) - o.paid, "after 60s, before fee": o.mid(60) - o.paid, "settled, before fee": o.win - o.paid, "settled, after fee": o.win - o.paid - fee(o.paid)}
    rows = []
    for a, b in ((0, 0.15), (0.15, 0.5), (0.5, 1), (1, 2), (2, 5), (5, 10)):
        for label, sign in (("with it", 1), ("against it", -1)):
            on = (behind >= a) & (behind < b) & (o["jump"] * side == sign)
            rows.append({"order came": f"{a:g}-{b:g}s after Kraken's jump", "side": label, "orders": f"{on.sum():,}"} | {k: o.avg(x, on) for k, x in net.items()})
    show("6b trading on a Kraken jump once it is visible: the trader's own result, cents per contract", rows)

    race = o["race"]
    rows = []
    for lo, hi, name in ((0, 1, "none"), (1, 2, "1"), (2, 3, "2"), (3, 5, "3-4"), (5, 10, "5-9"), (10, 40_000, "10 and more")):
        on = ~ticket & (race >= lo) & (race < hi)
        row = {"orders on that side in the 20 ms before": name, "share of orders": f"{on.mean():.1%}", "of them $250+": f"{np.mean(o.stake[on] >= LARGE):.1%}"}
        row |= {k: o.avg(x, on) for k, x in net.items() if k != "settled, before fee"}
        for per in PERIODS[1:]:
            row[f"after 1s, {per}"] = o.avg(net["after 1s, before fee"], on & o.period[per][o.d])
        rows.append(row)
    show("6c racing orders (no ticket mark): the trader's own result by how crowded the last 20 ms were", rows)


def company(o: Orders, within: int = 60) -> np.ndarray:
    """Large orders without ticket mark on the same side in the last ``within`` seconds (-1 for other orders)."""
    out = np.full(len(o.w), -1)
    big = np.flatnonzero((o["ticket"] == 0) & (o.stake >= LARGE))
    key = (o.w[big].astype(np.int64) * 2 + o.buy[big]) * 2**31 + o.t[big]
    rank = np.argsort(key, kind="stable")
    k = key[rank]
    out[big[rank]] = np.arange(len(k)) - np.searchsorted(k, k - within * SEC)
    return out


def order_types(o: Orders) -> dict[str, np.ndarray]:
    """Everything the tape shows about one order.  Overlapping on purpose."""
    ticket, lots, same, levels, whole = o["ticket"], np.round(o.n), o["same60"], o["levels"], o["integer"]
    before_it = company(o)
    age, toward = o["jump_age"] / SEC, o["jump"] * np.where(o.buy, 1, -1)
    was = o["was60"].astype(np.float64) / 2000
    was[was < 0] = np.nan
    now = (o["bid0"].astype(np.float64) + o["ask0"]) / 2000
    change = np.where(o.buy, now - was, was - now)  # how far the side bought moved in the last minute
    plain = ticket == 0
    return {
        "every order in play": np.ones(len(o.w), dtype=bool),
        "ticket up to $10": (ticket > 0) & (ticket <= 10),
        "ticket $11-99": (ticket > 10) & (ticket < 100),
        "ticket $100 and more": ticket >= 100,
        "no ticket, under $1": plain & (o.stake < 1),
        "no ticket, $1-50": plain & (o.stake >= 1) & (o.stake < SMALL),
        "no ticket, $50-250": plain & (o.stake >= SMALL) & (o.stake < LARGE),
        "no ticket, $250-1k": plain & (o.stake >= LARGE) & (o.stake < WHALE),
        "no ticket, $1k and more": plain & (o.stake >= WHALE),
        "whole count, no ticket, $250+": plain & whole & (o.stake >= LARGE),
        "$1k+, alone for 60s": (before_it == 0) & (o.stake >= WHALE),
        "third or later large in 60s": before_it >= 2,
        "round hundreds, $50+": whole & (lots % 100 == 0) & (o.stake >= SMALL),
        "through 3 or more prices": levels >= 3,
        "through 2 or more, $250+": (levels >= 2) & (o.stake >= LARGE),
        "same size 10+ times in 60s": plain & (same >= 10),
        "race: third or later in 20ms": racers(o),
        "alone: no other in 20ms": plain & (o["race"] == 0),
        "with Kraken's jump, 10s after": (toward == 1) & (age <= 10),
        "against Kraken's jump, 10s after": (toward == -1) & (age <= 10),
        "favourite, 70c and more": o.paid >= 0.7,
        "longshot, 30c and less": o.paid <= 0.3,
        "side rose 5c+ in 60s": change >= 0.05,
        "side fell 5c+ in 60s": change <= -0.05,
        "$250+, side rose 5c+": (change >= 0.05) & (o.stake >= LARGE),
        "$250+, side fell 5c+": (change <= -0.05) & (o.stake >= LARGE),
        "first 2 minutes": o.left > 780,
        "last 3 minutes": o.left < 180,
    }


def table_types(o: Orders) -> dict[str, np.ndarray]:
    types = order_types(o)
    own = {"60s": o.mid(60) - o.paid, "settled": o.win - o.paid}
    late, fresh = o.period["Sep-Dec"], o.fresh[o.wi]
    copies = {}
    for d in (1, 5):  # a bet against the order buys the other side at the standing quote
        same, other = o.follow(d), 1 - o.exit(d)
        copies["copy", d], copies["bet against", d] = o.win - same - fee(same), 1 - o.win - other - fee(other)
    rows, trades, halves = [], [], {k: [] for k in own}
    for name, mask in types.items():
        d = o.d[mask]
        row = {"type": name, "orders": f"{mask.mean():.1%}", "stake": f"{o.stake[mask].sum() / o.stake.sum():.0%}", "paid c": f"{100 * o.paid[mask].mean():.0f}"}
        for label, x in own.items():
            sx, sw, _ = day_sums(d, len(o.days), x[mask])
            pair = [ratio(sx[:, o.period[per]], sw[:, o.period[per]]) for per in PERIODS]
            row |= {f"{label}: {per}": cents(r[0], se[0]) for per, (r, se) in zip(PERIODS, pair)}
            halves[label].append([r[0] for r, _ in pair[1:]])
        row["settled after fee"] = o.avg(own["settled"] - fee(o.paid), mask)
        rows.append(row)
        row = {"type": name}
        for (style, delay), x in copies.items():
            r = judge(f"{style} an order type", f"{style} {name}", delay, "settled", x[mask], d, late, fresh[mask])
            row |= {f"{style} {delay}s later": r["all"], f"{style} {delay}s, fresh": r["fresh"]}
        trades.append(row)
    show("7a order types: the trader's own result before fees after 60 s and at settlement (cents per contract)", rows)
    for label, x in halves.items():
        a = pd.DataFrame(x[1:]).dropna()
        print(f"{label}: rank correlation of the types' results between Apr-Aug and Sep-Dec {a[0].corr(a[1], method='spearman'):+.2f} ({len(a)} types)")
    show("7b copying a type, or buying the other side, held to settlement, net cents per contract", trades)
    return types


def table_sizes(o: Orders) -> None:
    """Could an exact size be somebody's signature?  A skilled trader who always sends 333 contracts would show up here."""
    pick = np.flatnonzero((o["ticket"] == 0) & (o.stake >= SMALL))
    lots = np.round(o.n[pick] * 100).astype(np.int64)
    sizes, times = np.unique(lots, return_counts=True)
    sizes = sizes[times >= 100]
    kept = np.isin(lots, sizes)
    code, days, d = np.searchsorted(sizes, lots[kept]), len(o.days), o.d[pick[kept]]
    late = o.period["Sep-Dec"]
    rows, best = [], []
    for label, x in (("10s", o.mid(10) - o.paid), ("60s", o.mid(60) - o.paid), ("settled", o.win - o.paid)):
        sx, sw, _ = day_sums(d, days, x[pick[kept]] - np.nanmean(x[pick]), cell=code, cells=len(sizes))
        often = (sw.sum(1) >= 100) & ((sw > 0).sum(1) >= 20)
        r, se = ratio(sx[often], sw[often])
        t = r / se
        half = [ratio(sx[often][:, k], sw[often][:, k])[0] for k in (~late, late)]
        both = (sw[often][:, ~late].sum(1) >= 40) & (sw[often][:, late].sum(1) >= 40)
        k = len(t)
        rows.append({"result after": label, "exact sizes tested": k, "t above 2": int((t > 2).sum()), "t below -2": int((t < -2).sum()), "expected by luck, each": f"{0.025 * k:.0f}", "best t": f"{t.max():+.1f}", "worst t": f"{t.min():+.1f}",
                     "rank correlation Apr-Aug with Sep-Dec": f"{pd.Series(half[0][both]).corr(pd.Series(half[1][both]), method='spearman'):+.2f} ({both.sum()} sizes)"})  # fmt: skip
        top = np.argsort(-t)[:5]
        best.append(f"{label}: " + ", ".join(f"{sizes[often][i] / 100:g} contracts {cents(r[i], se[i])}" for i in top))
    show(f"7d exact order sizes that come back (orders of ${SMALL}+ without ticket mark; result against the average of all of them)", rows)
    print("five best sizes, " + "; ".join(best))


def exclusive(o: Orders, types: dict[str, np.ndarray]) -> tuple[list[str], np.ndarray]:
    """One label per order: ticket, else racer, else whale, else large, else repeated size, else the rest."""
    ticket = types["ticket up to $10"] | types["ticket $11-99"] | types["ticket $100 and more"]
    tests = [ticket, types["race: third or later in 20ms"], o.stake >= WHALE, o.stake >= LARGE, types["same size 10+ times in 60s"]]
    return ["tickets, any size", "racers", "other $1k and more", "other $250-1k", "repeated size", "everybody else"], np.select(tests, range(5), 5)


def table_money(o: Orders, types: dict[str, np.ndarray]) -> None:
    """Exclusive groups in dollars per window: who pays, who collects."""
    names, label = exclusive(o, types)
    days, size = len(o.days), o.n.astype(np.float64)
    windows = np.bincount(o.wd, minlength=days).astype(np.float64)
    parts = {"market after 60s": size * (o.mid(60) - o.paid), "settlement": size * (o.win - o.paid), "fees": -size * fee(o.paid)}
    parts["settlement net of fees"] = parts["settlement"] + parts["fees"]
    late = o.period["Sep-Dec"]
    rows = []
    for g, name in enumerate([*names, "all takers"]):
        on = label == g if g < len(names) else np.ones(len(label), dtype=bool)
        held = np.bincount(o.d[on], size[on], days)
        row = {"taker group": name, "orders/window": f"{np.bincount(o.d[on], minlength=days)[late].sum() / windows[late].sum():,.0f}", "contracts/window": f"{held[late].sum() / windows[late].sum():,.0f}"}
        for k, x in parts.items():
            money = np.bincount(o.d[on], np.nan_to_num(x[on]), days)
            r, se = ratio(money[late], windows[late])
            row[f"$ {k}"] = f"{r:+,.0f} \u00b1{1.96 * se:,.0f}"
        for per in PERIODS[1:]:
            r, se = ratio(money[o.period[per]], held[o.period[per]])
            row[f"net c per contract, {per}"] = cents(float(r), float(se))
        rows.append(row)
    show("8 who pays whom: dollars per window, Sep-Dec, orders in play (resting orders earn the mirror image before fees and pay none)", rows)


def table_outside(o: Orders) -> None:
    """The orders the other tables leave out: near-certain sides, lottery tickets, the last minute."""
    early = o.left > 60
    groups = {"over 95c": early & (o.paid > 0.95), "under 5c": early & (o.paid < 0.05), "last 60s, 5-95c": ~early & (o.paid >= 0.05) & (o.paid <= 0.95), "last 60s, over 95c": ~early & (o.paid > 0.95), "last 60s, under 5c": ~early & (o.paid < 0.05)}
    rows = []
    for name, mask in groups.items():
        for size, more in (("all sizes", mask), (f"${LARGE}+ at stake", mask & (o.stake >= LARGE))):
            row = {"orders": name, "size": size, "per window": f"{more.sum() / len(o.wins):,.1f}", "share of contracts": f"{o.n[more].sum() / o.n.sum():.1%}"}
            x = o.win - o.paid - fee(o.paid)
            rows.append(row | {"settled net, per order": o.avg(x, more), "settled net, per contract": o.avg(x, more, o.n)})
    show("7c orders outside the main sample", rows)


# --------------------------------------------------------------------------- #
# Tables 9-10: flow meters as a signal
# --------------------------------------------------------------------------- #

LOOKBACKS = (10, 30, 60, 300)


def flow_classes(stake: np.ndarray, ticket: np.ndarray) -> dict[str, np.ndarray]:
    plain = ticket == 0  # a large ticket is still somebody typing dollars into the app
    return {"$1,000 and more": plain & (stake >= WHALE), "$250 and more": plain & (stake >= LARGE), "under $50": stake < SMALL, "tickets": ticket > 0}


Flows = dict[tuple[str, int], np.ndarray]


def flow_grid(o: Orders, grid: pd.DataFrame) -> tuple[pd.DataFrame, Flows, Flows]:
    """Flow of the orders before each 5-second step, by class and look-back, in dollars at stake.

    First version: net over gross, from -1 (all NO) to +1 (all YES).  Second version: net dollars
    against the contracts that usually trade in that time (previous 24 hours), capped at its 1%
    and 99% points, so that a large one-sided burst counts for more than a lone order.
    """
    steps, nw = 900 // STEP, len(o.wins)
    g = grid[(grid["bid"] >= 0) & grid["w"].isin(o.wins)].reset_index(drop=True)
    gi, step = np.searchsorted(o.wins, g["w"]), (g["s"] // STEP).to_numpy()
    g["mid"] = (g["bid"] + g["ask"]) / 2000
    g["mid60"] = np.where(g["bid60"] >= 0, (g["bid60"] + g["ask60"]) / 2000, np.nan)
    path = np.full((nw, steps + 1), np.nan)
    path[gi, step] = g["mid"]
    key = o.wi.astype(np.int64) * steps + np.minimum(o.t // (STEP * SEC), steps - 1)
    signed = np.where(o.buy, o.stake, -o.stake)
    flows, amounts = {}, {}
    usual = o.m.loc[o.wins, "v24"].to_numpy()[gi] / 900
    for back in LOOKBACKS:
        g[f"was{back}"] = path[gi, np.maximum(step - back // STEP, 0)]
    for name, mask in flow_classes(o.stake, o["ticket"]).items():
        net, gross = (np.bincount(key[mask], v[mask], nw * steps).reshape(nw, steps) for v in (signed, o.stake))
        net, gross = (np.concatenate([np.zeros((nw, 1)), np.cumsum(v, axis=1)], axis=1) for v in (net, gross))
        for back in LOOKBACKS:
            start = np.maximum(step - back // STEP, 0)
            top, bottom = net[gi, step] - net[gi, start], gross[gi, step] - gross[gi, start]
            flows[name, back] = np.where(bottom > 1e-6, top / np.maximum(bottom, 1e-6), 0.0)
            amount = top / (usual * back)
            amounts[name, back] = np.clip(amount, *np.quantile(amount, [0.01, 0.99]))
    g["y"], g["d"] = o.m.loc[g["w"], "y"].to_numpy(), o.wd[gi]
    g["late"], g["fresh"] = o.period["Sep-Dec"][g["d"]], o.fresh[gi]
    g["use"] = (g["mid"] > 0.05) & (g["mid"] < 0.95) & (g["s"] >= 30) & (g["s"] <= 840)
    return g, flows, amounts


def points(fit: pd.DataFrame, row: int = 1) -> str:
    """Logit coefficient of a standardised signal as points of probability at a 50 cent price."""
    return f"{25 * fit.beta[row]:+.1f} \u00b1{49 * fit.se[row]:.1f}"


def slope(x: np.ndarray, y: np.ndarray, day: np.ndarray) -> tuple[float, float]:
    """Least-squares slope and its day-clustered error."""
    a, b = x - x.mean(), y - y.mean()
    beta = (a * b).sum() / (a * a).sum()
    return beta, c.clustered(a * (b - beta * a), day)["se"] * len(a) / (a * a).sum()


def table_flow(g: pd.DataFrame, flows: Flows, amounts: Flows) -> None:
    use, late, y, d = (g[k].to_numpy() for k in ("use", "late", "y", "d"))
    offset = c.logit(g["mid"].to_numpy())
    spot = np.column_stack([g["spot-10"], g["spot-60"]])
    spot = spot / spot[use].std(0)
    ahead = (g["mid60"] - g["mid"]).to_numpy()
    one = np.ones(len(g))
    rows, limits = [], []
    for (name, back), x in flows.items():
        z = x / x[use].std()
        past = (g["mid"] - g[f"was{back}"]).to_numpy()
        seen, known = use & np.isfinite(past), use & np.isfinite(ahead)
        row = {"net flow of orders": name, "over": f"{back}s", "correlation with the price move so far": f"{np.corrcoef(x[seen], past[seen])[0, 1]:+.2f}"}
        limits.append({"meter": name, "over": f"{back}s"} | {f"{label}, {per}": f"{np.quantile(np.abs(x[on]), q):.2f}" for label, q in (("median", 0.5), ("top fifth", 0.8), ("top twentieth", 0.95)) for per, on in (("Apr-Aug", use & ~late), ("Sep-Dec", use & late))})
        beta, se = slope(z[known], ahead[known], d[known])
        row["price in the next 60s, cents"] = cents(beta, se)
        for per, on in (("all", use), ("Apr-Aug", use & ~late), ("Sep-Dec", use & late)):
            fit = c.logistic(np.column_stack([one, z])[on], y[on], d[on], offset[on])
            row[f"outcome: {per}"] = points(fit)
            if per == "all":
                row["t"] = f"{fit.t[1]:+.1f}"
        row["outcome, Kraken held fixed"] = points(c.logistic(np.column_stack([one, z, spot])[use], y[use], d[use], offset[use]))
        amount = amounts[name, back]
        fit = c.logistic(np.column_stack([one, amount / amount[use].std()])[use], y[use], d[use], offset[use])
        row |= {"outcome, net dollars": points(fit), "t net dollars": f"{fit.t[1]:+.1f}"}
        rows.append(row)
    show("9a does net flow say anything the price does not?  Effect of one standard deviation more YES flow; outcome in points of probability at 50 cents", rows)
    rows = []
    for back in LOOKBACKS:
        big, small = (flows[k, back] / flows[k, back][use].std() for k in ("$250 and more", "under $50"))
        fit = c.logistic(np.column_stack([one, big, small])[use], y[use], d[use], offset[use])
        rows.append({"over": f"{back}s", "$250 and more": points(fit, 1), "t large": f"{fit.t[1]:+.1f}", "under $50": points(fit, 2), "t small": f"{fit.t[2]:+.1f}", "correlation of the two": f"{np.corrcoef(big[use], small[use])[0, 1]:+.2f}"})
    show("9b large and small flow in one regression", rows)
    show("9c how one-sided the meters usually are: |net/gross| at the median, the top fifth and the top twentieth of moments", limits)


def table_rules(o: Orders, g: pd.DataFrame, flows: Flows) -> None:
    """Trade whenever a meter is in its most one-sided fifth (cut-off fixed on the explored windows)."""
    use, y, fresh = (g[k].to_numpy() for k in ("use", "y", "fresh"))
    rows = []
    for (name, back), x in flows.items():
        cut = np.quantile(np.abs(x[use & ~fresh]), 0.8)
        strong = use & (np.abs(x) >= cut) & (x != 0)
        for style in ("follow", "fade"):
            yes = (x > 0) == (style == "follow")
            out = np.where(yes, g["bid60"], 1000 - g["ask60"]) / 1000
            out = np.where(g["bid60"] >= 0, out - fee(out), np.nan)
            row = {"signal": f"{style} {name}, {back}s", "cut-off": f"{cut:.2f}", "moments": int(strong.sum()), "windows": len(np.unique(g["w"].to_numpy()[strong]))}
            for d in (1, 5):
                price = np.where(yes, g[f"yes{d}"], g[f"no{d}"]) / 1000
                cost = np.where(price > 0, price + fee(price), np.nan)
                for how, value in (("settled", np.where(yes, y, 1 - y)), ("sold after 60s", out)):
                    r = judge("trade a flow meter", f"{style} {name} flow, {back}s", d, how, (value - cost)[strong], g["d"].to_numpy()[strong], o.period["Sep-Dec"], fresh[strong])
                    if how == "settled" and d == 1:
                        row |= {f"settled: {k}": r[k] for k in ("all", "Apr-Aug", "Sep-Dec", "explored", "fresh")} | {"t": f"{r['_t all']:+.1f}"}
                    elif d == 5:
                        row[f"5s delay, {how}"] = r["all"]
            rows.append(row)
    show("10 flow rules: net cents per contract, average over every 5-second moment with a strong reading; 1 s delay unless stated", rows)


# --------------------------------------------------------------------------- #
# Table 11: the same questions on other windows (random slices of the exchange tape)
# --------------------------------------------------------------------------- #


def slice_orders(m: pd.DataFrame) -> dict[str, np.ndarray]:
    """KXBTC15M orders inside random few-second slices of the exchange tape (cached until slices are added)."""
    files = sorted(SLICES.glob("part-*.parquet"))
    cache = CACHE / f"slices-{len(files)}-{sum(p.stat().st_size for p in files)}.parquet"
    if cache.exists():
        return {k: v.to_numpy() for k, v in pd.read_parquet(cache).items()}
    ids = m.reset_index(names="w").set_index("ticker")
    frames = []
    for path in files:
        f = pd.read_parquet(path)
        f = f.assign(ticker=f["ticker"].astype(str))
        frames.append(f[f["ticker"].isin(ids.index) & ~f["block"]])
    f = pd.concat(frames, ignore_index=True)
    info = ids.loc[f["ticker"]]
    f["w"], f["us"] = info["w"].to_numpy(), clock(f, 0) - info["open_us"].to_numpy()
    f = f[(f["us"] >= 0) & (f["us"] < WINDOW)]
    f = f.sort_values(["w", "at", "us"], kind="stable")
    out = []
    for (w, at), x in f.groupby(["w", "at"], sort=False):
        us = x["us"].to_numpy()
        r = merge_prints(us, x["yes_mills"].to_numpy().astype(np.int64), x["count"].to_numpy(), x["taker_yes"].to_numpy())
        bid, ask = quotes(r["buy"], r["last"], r["t"])
        mid = (bid.astype(np.float64) + ask) / 2000
        row = {k: r[k] for k in ("t", "buy", "n", "paid", "ticket", "levels")}
        for h in (1, 5):
            later = np.where(r["t"] + h * SEC <= us[-1], mid[before(r["t"], r["t"] + h * SEC)], np.nan)
            row[f"mid{h}"] = np.where(r["buy"], later, 1 - later)
        row |= {"w": np.full(len(r["t"]), w), "slice": np.full(len(r["t"]), len(out)), "end": np.full(len(r["t"]), mid[-1])}
        out.append(row)
    table = {k: np.concatenate([r[k] for r in out]) for k in out[0]}
    for old in CACHE.glob("slices-*.parquet"):
        old.unlink()
    pd.DataFrame(table).to_parquet(cache)
    return table


def table_slices(m: pd.DataFrame, used: np.ndarray) -> None:
    if not any(SLICES.glob("part-*.parquet")):
        return
    r = slice_orders(m)
    r = {k: v[~np.isin(r["w"], used)] for k, v in r.items()}  # only windows the other tables have not seen
    r["slice"] = np.unique(r["slice"], return_inverse=True)[1]
    info = m.loc[r["w"]]
    days, d = np.unique(info["day"], return_inverse=True)
    win = (info["y"].to_numpy() == 1) == r["buy"]
    left = (WINDOW - r["t"]) / SEC
    stake = r["n"] * np.minimum(r["paid"], 1 - r["paid"])
    play = (r["paid"] >= 0.05) & (r["paid"] <= 0.95) & (left > 60)
    band = np.digitize(stake, STAKES[1:-1])
    tests = {name: band == b for b, name in enumerate(STAKE_NAMES)}
    tests |= {"tickets up to $10": (r["ticket"] > 0) & (r["ticket"] <= 10), "tickets over $10": r["ticket"] > 10, "no ticket": r["ticket"] == 0, "through 3 or more prices": r["levels"] >= 3, "favourite, 70c and more": r["paid"] >= 0.7, "longshot, 30c and less": r["paid"] <= 0.3}

    def avg(x: np.ndarray, mask: np.ndarray, weight: np.ndarray | None = None) -> str:
        a, b = ratio(*day_sums(d[mask], len(days), x[mask], None if weight is None else weight[mask])[:2])
        return cents(a[0], b[0])

    rows = []
    for name, mask in tests.items():
        on = play & mask
        gross = win - r["paid"]
        rows.append({"orders": name, "count": f"{on.sum():,}", "windows": len(np.unique(r["w"][on])), "after 1s": avg(r["mid1"] - r["paid"], on), "after 5s": avg(r["mid5"] - r["paid"], on), "settled": avg(gross, on), "settled after fee": avg(gross - fee(r["paid"]), on), "settled after fee, per contract": avg(gross - fee(r["paid"]), on, r["n"])})
    show(f"11a other windows, 1 Aug to 15 Nov: {len(np.unique(r['w'])):,} windows on {len(days)} days, a few random seconds each; the trader's own result, cents per contract", rows)

    first = np.unique(r["slice"], return_index=True)[1]
    k = len(first)
    y, day, mid = info["y"].to_numpy()[first], info["day"].to_numpy()[first], r["end"][first]
    use = (mid > 0.05) & (mid < 0.95) & (left[first] > 60)
    rows = []
    for name, mask in flow_classes(stake, r["ticket"]).items():
        net, gross = (np.bincount(r["slice"][mask], v[mask], k) for v in (np.where(r["buy"], stake, -stake), stake))
        x = np.where(gross > 1e-6, net / np.maximum(gross, 1e-6), 0.0)
        z = x / x[use].std()
        fit = c.logistic(np.column_stack([np.ones(use.sum()), z[use]]), y[use], day[use], c.logit(mid[use]))
        rows.append({"net flow of orders": name, "slices": int(use.sum()), "outcome beyond the price, points": points(fit), "t": f"{fit.t[1]:+.1f}"})
    show("11b other windows: does the net flow of those seconds predict the outcome beyond the last price?  (one standard deviation, as in 9a)", rows)


# --------------------------------------------------------------------------- #
# Tables 12-13: what the app needs, and the verdict on the rules
# --------------------------------------------------------------------------- #


def table_definitions(o: Orders) -> None:
    """How often each badge would light up, and how long a record must be before it means something."""
    ticket, race = o["ticket"] > 0, racers(o)
    repeat = ~ticket & (o["same60"] >= 10)
    q99, q999 = stake_quantile_curve(o, 0.99), stake_quantile_curve(o, 0.999)
    classes = {"every order": np.ones(len(o.w), dtype=bool), f"large: ${LARGE}+": o.stake >= LARGE, f"whale: ${WHALE:,}+": o.stake >= WHALE, "top 1% for the volume": o.stake >= q99, "top 0.1% for the volume": o.stake >= q999,
               "whale: both (the larger bar)": o.stake >= np.maximum(q999, WHALE), "racer: third or later in 20ms": race, "repeated size, 10+ in 60s": repeat, "ticket": ticket, f"under ${SMALL}, no ticket": ~ticket & (o.stake < SMALL)}  # fmt: skip
    months = o.m.loc[o.wins, "open_time"].dt.month.to_numpy()
    spans = {"Apr-Jun": months <= 6, "Jul-Sep": (months >= 7) & (months <= 9), "Oct-Dec": months >= 10}
    pnl = (o.win - o.paid - fee(o.paid)) * o.n
    nw = len(o.wins)
    rows = []
    for name, mask in classes.items():
        per_window = np.bincount(o.wi[mask], minlength=nw)
        row = {"badge": name} | {f"per window, {k}": f"{per_window[v].mean():,.1f}" for k, v in spans.items()}
        row |= {"share of orders": f"{mask.mean():.2%}", "share of $ at stake": f"{o.stake[mask].sum() / o.stake.sum():.0%}"}
        sx, sw = np.bincount(o.wi[mask], pnl[mask], nw), np.bincount(o.wi[mask], o.n[mask], nw)
        r = sx.sum() / sw.sum()
        sd = np.sqrt(np.mean((sx - r * sw) ** 2)) / sw.mean()
        row |= {"net c per contract, all orders": f"{100 * r:+.2f} \u00b1{196 * sd / np.sqrt(nw):.2f}", "margin of a one-day record": f"\u00b1{196 * sd / np.sqrt(96):.1f}c", "days of tape for \u00b11c": f"{(196 * sd) ** 2 / 96:,.1f}"}
        rows.append(row)
    show("12 badges: how often, and how long a win/loss record takes to mean anything (errors by window, 96 windows a day)", rows)


def table_verdict() -> None:
    f = pd.DataFrame(RULES).drop_duplicates(["delay", "exit", "trades", "_m all"])  # one class sits in two families
    splits = ("Apr-Aug", "Sep-Dec", "explored", "fresh")
    t = f["_t all"]
    every = (f[[f"_m {k}" for k in splits]] > 0).all(axis=1)
    print(f"\n== 13 all {len(f)} rules: " + ", ".join(f"{k} {n}" for k, n in f["family"].value_counts(sort=False).items()))
    print(f"average result positive {np.mean(f['_m all'] > 0):.0%}; t above 2: {np.sum(t > 2)}, above 3: {np.sum(t > 3)}, below -2: {np.sum(t < -2)}, below -3: {np.sum(t < -3)}; positive on all four splits: {every.sum()}")
    cols = ["rule", "delay", "exit", "trades", "days", "all", "t", *splits]
    best = f.assign(t=t.map("{:+.1f}".format), every=every).sort_values("_t all", ascending=False)
    show("13a the twelve best rules by t-value on all windows", best[cols].head(12))
    show("13b the twelve best rules on the explored windows, and what they did on the fresh ones", f.sort_values("_t explored", ascending=False)[["rule", "delay", "exit", "explored", "fresh"]].head(12))
    if every.any():
        show("13c rules positive on all four splits", best.loc[best["every"], cols].head(20))


def in_play(paid: np.ndarray, left: np.ndarray) -> np.ndarray:
    return (paid >= 0.05) & (paid <= 0.95) & (left > 60)


def late_lines(o: Orders):
    """What the windows after the first complete run are used for: (table, line, value, orders, weight)."""
    ticket, race = o["ticket"] > 0, racers(o)
    strong = race & (o["race"] >= 4)
    own = o.win - o.paid - fee(o.paid)
    yield 14, "the racers themselves", own, strong, None
    groups = {"any order under $50": o.stake < SMALL, "$250 and more": o.stake >= LARGE, "$1,000 and more": o.stake >= WHALE, "every order in a race": race}
    for d in (0.1, 0.5, 1, 3, 5, 10):
        pay = o.follow(d)
        net = o.win - pay - fee(pay)
        yield 14, f"a follower {d:g}s later", net, strong, None
        for name, mask in groups.items():
            if d in (1, 5) or (d == 0.1 and mask is race):
                yield 15, f"copy {name}, {d:g}s later, settled", net, mask, None
    yield 15, "tickets, own result, settled", own, ticket, o.n
    yield 15, "$1,000 and more, own result, settled", own, groups["$1,000 and more"], o.n
    yield 15, "every order in a race, own result, settled", own, race, o.n
    drift = o.mid(60) - o.paid
    yield 15, "under $50, price after 60s, before fee", drift, groups["any order under $50"], None
    yield 15, "$250-1,000 without ticket mark, price after 60s, before fee", drift, ~ticket & (o.stake >= LARGE) & (o.stake < WHALE), None


def table_late() -> None:
    """Windows after the first complete run: an idea that run suggested (14) and the headline rules, unchanged (15)."""
    sums: dict[tuple, dict[str, list]] = {}
    queue = len(ledger(TAPES))
    blocks = [(f"first {FIRST_RUN}", 0, FIRST_RUN)] + [("later", i, i + BLOCK) for i in range(FIRST_RUN, queue, BLOCK)]
    seen: dict[str, list] = {}
    for label, start, end in blocks:  # one block at a time, so that memory does not grow with the tapes
        o = Orders(in_play, start, end)
        if not len(o.wins):
            continue
        month = np.zeros(len(o.days), dtype=int)
        month[o.wd] = o.m.loc[o.wins, "open_time"].dt.month.to_numpy()
        seen.setdefault(label, []).append((len(o.wins), int(o.period["Sep-Dec"][o.wd].sum())))
        for table, line, x, mask, weight in late_lines(o):
            kept = sums.setdefault((table, line), {})
            for name, (sx, sw) in ((label, o.sums(x, mask, weight)), ("equal", o.window_means(x, mask, weight))):
                kept.setdefault(name, []).append(pd.DataFrame({"x": sx, "w": sw, "month": month}, index=o.days))
    for label, n in seen.items():
        days = pd.concat(next(iter(sums.values()))[label]).index.nunique()
        print(f"\n{label} windows: {sum(a for a, _ in n)} on {days} days, of which {sum(b for _, b in n)} from Sep-Dec")
    rows: dict[int, list] = {14: [], 15: []}
    by_month = []
    for (table, line), parts in sums.items():
        parts = {k: pd.concat(v) for k, v in parts.items()}
        equal = parts.pop("equal")
        parts |= {"all": pd.concat(parts.values()), "every window counts the same, all": equal}
        row = {"who" if table == 14 else "rule": line}
        for label, f in parts.items():
            f = f.groupby(level=0).agg({"x": "sum", "w": "sum", "month": "first"})  # the same day can be in several blocks
            spans = {"": f["w"] >= 0, ", Apr-Aug": f["month"] <= 8, ", Sep-Dec": f["month"] >= 9}
            row |= {f"{label} windows{k}": cents(*map(float, ratio(f["x"][on].to_numpy(), f["w"][on].to_numpy()))) for k, on in spans.items()}
        rows[table].append(row)
        if table == 14:
            by_month.append({"who": line} | {str(k): cents(*map(float, ratio(g["x"].to_numpy(), g["w"].to_numpy()))) for k, g in parts["all"].groupby(level=0).agg({"x": "sum", "w": "sum", "month": "first"}).groupby("month")})
    show("14 a late idea: copy the fifth and later orders within 20 ms on one side, held to settlement, net cents per contract", rows[14])
    show("14a the same by month, all windows", by_month)
    show("15 the headline results again, rules unchanged, cents per contract after fees unless stated (own results are weighted by contracts)", rows[15])


def analyse() -> None:
    m = markets()
    grid = pd.concat([pd.read_parquet(p) for p in sorted(CACHE.glob("grid-*.parquet"))], ignore_index=True)
    whole = Orders()
    print(f"{len(whole.wins)} windows on {len(whole.days)} days ({(~whole.fresh).sum()} explored, {whole.fresh.sum()} fresh; {o_period(whole)}), {len(whole.w):,} orders")
    table_sample(whole)
    table_quotes(grid, m, whole.wins)
    table_merge(whole)
    table_tickets(whole)
    table_outside(whole)
    g, flows, amounts = flow_grid(whole, grid)
    table_flow(g, flows, amounts)
    table_rules(whole, g, flows)
    table_definitions(whole)
    used = whole.wins
    del whole, g, flows, amounts
    table_slices(m, used)
    o = Orders(in_play)
    table_size_effect(o)
    table_size_effect(o, tickets=False)
    table_path(o)
    table_follow(o)
    table_fill_check(o)
    table_rest(o)
    table_speed(o)
    types = table_types(o)
    table_sizes(o)
    table_money(o, types)
    table_verdict()
    del o, types
    table_late()


def o_period(o: Orders) -> str:
    late = o.period["Sep-Dec"][o.wd]
    return f"{(~late).sum()} from April-August, {late.sum()} from September-December"


if __name__ == "__main__":
    pd.set_option("display.width", 250)
    pd.set_option("display.max_columns", 60)
    began = time.monotonic()
    if "--no-build" not in sys.argv:
        build()
    analyse()
    print(f"\nfinished in {time.monotonic() - began:.0f} s")
