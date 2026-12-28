"""Buy whichever side of a 15-minute Bitcoin window first touches 30 cents, sell it at 40: does that pay?

One side of every window trades at 30 sooner or later.  The rule buys the first one that does and sells it at 40, up
or down alike.  What never gets to 40 is held to the result.  A win brings 10 cents, a loss costs 30: it needs 75%.

Tapes: every trade of 1,027 random windows, April to 5 December.  Minutes: the first, highest, lowest and last trade
of each minute of every window since 3 September.  They do not say what came first inside a minute: if 40 was traded
in the minute of the touch and never again, it may have been before the touch.  Then the share SEEN on tapes counts.

A waiting order is filled, if first in line, by the first trade at its price (the best case); with 500 or 2,000 in the
queue, after as many contracts have traded at its price; if last in line, only by a trade beyond its price.  It costs
nothing, nor does the settlement.  A market order pays the fee and the other side of the quote (see ``swing.quotes``)
0.25 seconds (a program) or 5 seconds (a person) after the decision.  Nothing after ``common.HOLDOUT_15M`` is read.

``--period fresh`` is the exam: one rule and one measure, written down before the quotes of 20 February to 2 September
were opened.  Windows with a tape are left out, because the rule was studied on them.  Pass: the middle of first and
last in line is above zero by more than its 95% margin, and last in line alone is not below zero by more than its
margin.  Strong pass: last in line alone is above zero by more than its margin.

Usage: uv run --with pandas --with pyarrow --with scipy python research/study/touch.py --period found|fresh
"""

from __future__ import annotations

import argparse
import json

import numpy as np
import pandas as pd

import common as c
from swing import quotes

LEVEL, GOAL = 300, 400  # all prices are in tenths of a cent
PERIODS = {"found": ("2026-09-03", c.HOLDOUT_15M), "fresh": ("2026-02-20", pd.Timestamp("2026-09-03T00:00:00Z"))}
TAPES = c.DATA / "kalshi/tapes/full"
# Goal and touch in one minute, order unknown: in how many of the taped cases the goal came second.  Three cases:
# first minute of the window; the minute opened at the goal or above; it opened below.  First (0) and last (10) in line.
SEEN = {0: ((3, 73), (8, 101), (9, 45)), 10: ((4, 69), (4, 86), (8, 54))}

SEC, NEVER, END = 1_000_000, 1 << 60, 899_000_000  # a tape's clock: microseconds since the open.  No market order after END
LEVELS, ABOVE = (150, 200, 250, 300, 350, 400, 450), {"+5c": 50, "+10c": 100, "+15c": 150, "+20c": 200, "+30c": 300, "to the result": None}
PAIRS = ((300, 400), (300, 350), (300, 450), (300, 500), (300, 600), (200, 300), (250, 350), (350, 450), (400, 500))
DELAYS, QUEUES, TURNS = {"program": SEC // 4, "by hand": 5 * SEC}, np.array([500, 2000]), (10, 20, 30, 50)
CUTS, WAITS, FEE = np.array([50, 100, 150]), np.array([1, 2, 5]), 1000 * c.taker_fee(np.arange(1001) / 1000)
OUT = ("first in line", "500 ahead", "2,000 ahead", "last in line", "at market")
IN = [*(f"at market, {x}" for x in DELAYS), *(f"waiting, {x}" for x in OUT[:4])]
IN += [f"{x}, {y}" for x in (*(f"once back {r // 10}c up" for r in TURNS), "the other side") for y in DELAYS]
STOPS = ["no stop", *(f"stop {x // 10}c lower" for x in CUTS), *(f"out after {x} min" for x in WAITS)]


def windows(begin: str, end: pd.Timestamp) -> pd.DataFrame:
    m = pd.read_parquet(c.DATA / "kalshi/kxbtc15m_markets.parquet", filters=[("close_time", "<=", end)])
    m = m[m["result"].isin(["yes", "no"]) & (m["close_time"] - m["open_time"] == pd.Timedelta(minutes=15)) & (m["open_time"] >= pd.Timestamp(begin, tz="UTC"))]
    m = m.assign(ticker=m["ticker"].astype(str), up=m["result"].eq("yes"), open=c.minute_index(m["open_time"]))
    return m.assign(day=m["open"] // c.DAY, month=m["open_time"].dt.strftime("%Y-%m")).sort_values("open").set_index("ticker")


def both_sides(m: dict[str, np.ndarray]) -> tuple[dict, dict]:
    """The same minutes in the prices of up and in the prices of down."""
    flip = {"open": "open", "close": "close", "high": "low", "low": "high", "bid": "ask", "ask": "bid"}
    return m, {k: 1000 - m[v] for k, v in flip.items() if v in m}


def minutes(period: str) -> tuple[pd.DataFrame, tuple[dict, dict]]:
    """The windows in order of time, and their minutes as [window, minute] for up and for down."""
    w, end = windows(*PERIODS[period]), PERIODS[period][1]
    files = sorted((c.DATA / "kalshi/quotes").glob("part-*.parquet")) if period == "fresh" else [c.DATA / "kalshi/kxbtc15m_candles_1m.parquet"]
    if period == "fresh":
        w = w[~w.index.isin([json.loads(x)["ticker"] for x in (TAPES / "ledger.jsonl").read_text().splitlines()])]
    names = {"open": "price_open", "high": "price_high", "low": "price_low", "close": "price_close", "bid": "yes_bid_close", "ask": "yes_ask_close"}
    q = pd.concat([pd.read_parquet(p, columns=["ticker", "end_period_ts", *names.values()], filters=[("end_period_ts", "<=", end)]) for p in files])
    row = w.index.get_indexer(q["ticker"].astype(str))
    minute = c.minute_index(q["end_period_ts"]) - w["open"].to_numpy()[row] - 1
    keep, m = (row >= 0) & (minute >= 0) & (minute < 15), {k: np.full((len(w), 15), np.nan) for k in names}
    for k, name in names.items():
        m[k][row[keep], minute[keep]] = np.rint(1000 * q[name].to_numpy()[keep])
    there = np.bincount(row[keep], minlength=len(w)) > 0  # a minute without a row is a minute without a trade
    print(f"{there.sum():,} of {len(w):,} windows, {w['day'][there].nunique()} days; {np.isnan(m['high'][there]).any(axis=1).sum()} have a minute without a trade")
    return w[there], both_sides({k: v[there] for k, v in m.items()})


def rule(w: pd.DataFrame, sides: tuple[dict, dict], beyond: int = 0, level: int = LEVEL, goal: int = GOAL, seen: tuple | None = None) -> pd.DataFrame:
    """The first touch of every window, and the chance that the goal was traded after it.  ``beyond`` is 0 for orders
    first in line, and 10 for orders last in line, which are filled when a trade goes one cent beyond them."""
    low, high, row = level - beyond, goal + beyond, np.arange(len(w))
    hit = [np.where((s["low"] <= low).any(axis=1), (s["low"] <= low).argmax(axis=1), 99) for s in sides]
    minute, own = np.minimum(*hit), np.minimum(np.minimum(*hit), 14)
    up = (hit[0] < hit[1]) | ((hit[0] == hit[1]) & (sides[0]["open"][row, own] < 500))
    mine = {k: np.where(up[:, None], sides[0][k], sides[1][k]) for k in ("open", "high", "close")}
    # Both sides at the level within one minute: whichever came first went on to the level of the other one.
    sure = (hit[0] == hit[1]) | ((mine["high"] >= high) & (np.arange(15) > minute[:, None])).any(axis=1) | (mine["close"][row, own] >= high)
    unknown = ~sure & (mine["high"][row, own] >= high)
    opened = sides[0]["open"][row, np.isfinite(sides[0]["open"]).argmax(axis=1)]
    traded = (minute < 99) & (opened > level) & (opened < 1000 - level)  # opened beyond the level: no trade
    case = np.where(~unknown | ~traded, -1, np.where(minute == 0, 0, np.where(mine["open"][row, own] >= high, 1, 2)))
    chance = np.where(sure, 1.0, np.array([yes / max(of, 1) for yes, of in seen or SEEN[beyond]] + [0.0])[case])
    chance, won = np.where(traded, chance, np.nan), np.where(up, w["up"], ~w["up"])
    before = np.where(own > 0, mine["close"][row, own - 1], mine["open"][:, 0]) / 10
    cents = (chance * goal + (1 - chance) * 1000 * won - level) / 10
    return pd.DataFrame({"up": up, "minute": own, "case": case, "chance": chance, "won": won, "before": before, "cents": cents, "day": w["day"], "month": w["month"]}, w.index)


def by_hand(sides: tuple[dict, dict], r: pd.DataFrame) -> np.ndarray:
    """Somebody who looks once a minute and buys the side that touched at market, at the first minute end from the touch
    on at which it is offered at 26 to 34 cents.  A waiting sell at 40, first in line.  Exchange quotes, all costs."""
    minute, (ask, high) = np.arange(15), (np.where(r["up"].to_numpy()[:, None], sides[0][k], sides[1][k]) for k in ("ask", "high"))
    there = (minute >= r["minute"].to_numpy()[:, None]) & (minute < 14) & (ask >= 260) & (ask <= 340)
    at = there.argmax(axis=1)
    paid, sold = ask[np.arange(len(r)), at], ((high >= GOAL) & (minute > at[:, None])).any(axis=1)
    cents = (np.where(sold, GOAL, 1000 * r["won"]) - paid - np.interp(paid, np.arange(1001), FEE)) / 10
    return np.where(there.any(axis=1) & r["cents"].notna(), cents, np.nan)


class Side:
    """One taped window in the prices of one side.  Trades of one instant and one taker side are one order: its time, its
    highest and lowest price, and the quote after it.  ``trades`` are the single trades: time, price, taker bought, size."""

    def __init__(self, t: np.ndarray, high: np.ndarray, low: np.ndarray, bid: np.ndarray, ask: np.ndarray, trades: tuple) -> None:
        self.t, self.high, self.low, self.bid, self.ask, self.trades, self.at_price = t, high, low, bid, ask, trades, {}
        self.clock, self.sale = np.append(t, NEVER), bid - FEE[bid]  # what a sale at market brings

    def first(self, condition: np.ndarray, since: int = 0) -> int:
        """The first order from ``since`` on that meets the condition; the number of orders if none does."""
        rest = condition[since:]
        return since + int(rest.argmax()) if rest.any() else len(self.t)

    def eaten(self, price: int, buyers: bool, since: int) -> np.ndarray:
        """When takers have bought (sold) more contracts at exactly ``price`` than each of QUEUES."""
        if (price, buyers) not in self.at_price:
            t, px, buy, n = self.trades
            here = (px == price) & (buy == buyers)
            self.at_price[price, buyers] = np.append(t[here], NEVER), np.append(0, np.cumsum(n[here]))
        t, total = self.at_price[price, buyers]
        return t[np.searchsorted(total[1:], total[np.searchsorted(t, since, side="right")] + QUEUES, side="right")]

    def exits(self, start: int, paid: int, taker: bool, delay: int, base: int, won: int) -> np.ndarray:
        """Cents per contract bought at ``start``: [OUT, ABOVE, STOPS]."""
        a, b = np.searchsorted(self.t, [start, start + delay], side="right")
        goals, high, best = base + np.array([*ABOVE.values()][:-1]), np.maximum.accumulate(self.high[b:]), np.maximum.accumulate(self.bid[b:])
        touched, passed = (self.clock[b + np.searchsorted(high, goals, side=s)] for s in ("left", "right"))
        queued = [self.eaten(g, True, start + delay) if t < NEVER else (NEVER, NEVER) for g, t in zip(goals, touched)]
        sold = np.stack([touched, *np.minimum(passed, np.transpose(queued)), passed, self.clock[b + np.searchsorted(best, goals)] + delay])
        stop = np.r_[NEVER, self.clock[a + np.searchsorted(-np.minimum.accumulate(self.bid[a:]), CUTS - paid)] + delay, start + WAITS * 60 * SEC]
        sold[4, sold[4] >= END], stop[stop >= END] = NEVER, NEVER
        gets, cut = np.stack([goals] * 4 + [self.sale[np.searchsorted(self.t, sold[4], side="right") - 1]]), self.sale[np.searchsorted(self.t, stop, side="right") - 1]
        gets[:, (goals <= paid) | (goals >= 1000)] = np.nan  # no such trade
        sold, gets = np.c_[sold, np.full(5, NEVER)][..., None], np.c_[gets, np.zeros(5)][..., None]
        return (np.where(sold < stop, gets, np.where(stop < NEVER, cut, won)) + 0 * gets - paid - (FEE[paid] if taker else 0)) / 10

    def again(self, won: int, level: int, goal: int, beyond: int) -> list[float]:
        """Results of buying at every return to the level, each time after the sale, first (0) or last (10) in line."""
        i, out = 0, []
        while (i := self.first(self.low <= level - beyond, i) + 1) <= len(self.t):
            i = self.first(self.high >= goal + beyond, i) + 1
            out.append(((goal if i <= len(self.t) else won) - level) / 10)
        return out

    def sellers(self) -> dict[str, float]:
        """How the price got to 30, and who sold in the minute before."""
        (t, _, buy, n), j = self.trades, self.first(self.low <= LEVEL)
        touch, above, now = self.t[j], np.flatnonzero(self.high[:j] >= GOAL), (t > self.t[j] - 60 * SEC) & (t <= self.t[j])
        size = np.bincount(np.unique(t[now & ~buy], return_inverse=True)[1], n[now & ~buy]) if (now & ~buy).any() else np.array([np.nan])
        fall, large = (touch - self.t[above[-1]]) / SEC if len(above) else np.nan, size[size >= 500].sum() / size.sum()
        return {"seconds from 40 to 30": fall, "sell orders, last minute": len(size), "typical sell order": np.median(size), "part sold in orders of 500+": large,
                "sellers among the takers": size.sum() / n[now].sum(), "size of the touching order": n[(t == touch) & ~buy].sum()}


def every_way(up: Side, down: Side, level: int, up_won: bool) -> np.ndarray:
    """Cents per contract for every way to trade the first touch of ``level``: [IN, OUT, ABOVE, STOPS].  NaN: no trade."""
    out = np.full((len(IN), len(OUT), len(ABOVE), len(STOPS)), np.nan, np.float32)
    first = [s.first(s.low <= level) for s in (up, down)]
    j, (fell, other) = min(first), (up, down) if first[0] < first[1] else (down, up)
    if j in (0, len(up.t)):  # opened beyond the level
        return out
    touch, passed, won = int(fell.t[j]), int(fell.clock[fell.first(fell.low < level, j)]), 1000 * (up_won == (fell is up))
    ways = [(fell, touch + d, None, d) for d in DELAYS.values()]
    ways += [(fell, t, level, DELAYS["program"]) for t in (touch, *np.minimum(passed, fell.eaten(level, False, touch - 1)), passed)]
    ways += [(fell, int(fell.clock[fell.first(fell.high >= level + r, j + 1)]) + d, None, d) for r in TURNS for d in DELAYS.values()]
    ways += [(other, touch + d, None, d) for d in DELAYS.values()]
    for i, (side, start, price, delay) in enumerate(ways):
        paid = price or int(side.ask[np.searchsorted(side.t, start, side="right") - 1])
        if start < END and 20 <= paid <= 950:
            out[i] = side.exits(start, paid, price is None, delay, *((level, won) if side is fell else (1000 - level, 1000 - won)))
    return out


def study_tapes() -> tuple[pd.DataFrame, np.ndarray, tuple[dict, dict], pd.DataFrame, pd.DataFrame]:
    """The taped windows, every way to trade each of them, their minutes, the trades of somebody who buys again, the sellers."""
    w, ways, bars, trades, facts = windows("2026-04-01", c.HOLDOUT_15M), [], [], [], {}
    for path in sorted(TAPES.glob("part-*.parquet")):
        f = pd.read_parquet(path, filters=[("time", "<=", c.HOLDOUT_15M)])
        for name, g in f[~f["block"] & f["ticker"].isin(w.index)].sort_values(["ticker", "time"]).groupby("ticker", observed=True):
            one, t = w.loc[name], ((g["time"] - w.loc[name, "open_time"]) // pd.Timedelta(microseconds=1)).to_numpy()
            px, buy, n = g["yes_mills"].to_numpy(np.int64), g["taker_yes"].to_numpy(), g["count"].to_numpy()
            at = np.flatnonzero(np.r_[True, (np.diff(t) != 0) | (buy[1:] != buy[:-1])])
            high, low = np.maximum.reduceat(px, at), np.minimum.reduceat(px, at)
            bid, ask = quotes(buy[at], np.where(buy[at], high, low))
            up, down = Side(t[at], high, low, bid, ask, (t, px, buy, n)), Side(t[at], 1000 - low, 1000 - high, 1000 - ask, 1000 - bid, (t, 1000 - px, ~buy, n))
            ways.append(np.stack([every_way(up, down, level, one["up"]) for level in LEVELS]))
            cut = np.searchsorted(t, np.arange(16) * 60 * SEC)
            bars.append([[px[x], px[x:y].max(), px[x:y].min(), px[y - 1]] if y > x else [np.nan] * 4 for x, y in zip(cut[:-1], cut[1:])])
            for level, goal, beyond in ((*x, y) for x in PAIRS for y in SEEN):
                lead = up.first(up.low <= level - beyond) < down.first(down.low <= level - beyond)
                for side in (up, down):
                    got = side.again(1000 * (one["up"] == (side is up)), level, goal, beyond)
                    trades += [(name, one["day"], level, goal, beyond, lead == (side is up), k, x) for k, x in enumerate(got, 1)]
            facts[name] = (up if up.first(up.low <= LEVEL) < down.first(down.low <= LEVEL) else down).sellers()
    bars = both_sides(dict(zip(("open", "high", "low", "close"), np.moveaxis(np.array(bars, float), 2, 0))))
    trades = pd.DataFrame(trades, columns=["ticker", "day", "level", "goal", "beyond", "first", "k", "cents"])
    return w.loc[[*facts]], np.stack(ways), bars, trades.set_index(["level", "goal", "beyond"]).sort_index(), pd.DataFrame(facts).T


def rate(x: np.ndarray, day: np.ndarray) -> tuple[float, float, int, float]:
    """Average, 95% margin, number and t, clustered by day.  NaN is no trade."""
    x, ok = np.asarray(x, float), np.isfinite(np.asarray(x, float))
    r = c.clustered(x[ok], np.asarray(day)[ok])
    return r["mean"], 1.96 * r["se"], r["n"], r["t"]


def pm(mean: float, margin: float, *_: float) -> str:
    return f"{mean:+.2f} ±{margin:.2f}"


def result(*parts: tuple[pd.DataFrame, tuple], goal: int = GOAL) -> tuple[float, float]:
    """Average of one or more measures of the same windows, and its 95% margin: the days, and the shares seen on the tapes."""
    mean, margin, *_ = rate(np.mean([r["cents"] for r, _ in parts], axis=0), parts[0][0]["day"])
    part = lambda r, i: (r["case"] == i).sum() / r["cents"].count()  # noqa: E731
    share = [np.sqrt(sum(part(r, i) ** 2 * y / n * (1 - y / n) / n for i, (y, n) in enumerate(seen) if n)) for r, seen in parts]
    return float(mean), float(np.hypot(margin, 1.96 * np.mean(share) * goal / 10))


def table(title: str, rows: list[dict] | pd.DataFrame) -> None:
    print(f"\n{title}\n{pd.DataFrame(rows).to_string(index=isinstance(rows, pd.DataFrame))}")


def exam(w: pd.DataFrame, sides: tuple[dict, dict]) -> tuple[pd.DataFrame, pd.DataFrame, np.ndarray]:
    """The rule and its verdict.  The rows below the first one are for information and cannot change it."""
    first, last = rule(w, sides), rule(w, sides, 10)
    hand, day, rows = by_hand(sides, first), first["day"], []
    parts = {"THE RULE": day > 0} | {m: first["month"] == m for m in first["month"].unique()} | {"last four weeks": day > day.max() - 28}
    for name, k in (parts | {"up touched first": first["up"], "down touched first": ~first["up"]}).items():
        a, b = (first[k], SEEN[0]), (last[k], SEEN[10])
        row = {"": name, "trades": first["cents"][k].count(), "got to 40": f"{first['chance'][k].mean():.1%}", "last in line": pm(*result(b)), "middle": pm(*result(a, b))}
        rows.append(row | {"first in line": pm(*result(a)), "by hand at market": pm(*rate(hand[k], day[k]))})
    table("Buy the first touch of 30, sell at 40: cents per contract.  Without costs 75% must get to 40", rows)
    (low, low_margin), (middle, margin) = result((last, SEEN[10])), result((first, SEEN[0]), (last, SEEN[10]))
    print(f"\nVERDICT: {'STRONG PASS' if low > low_margin else 'PASS' if middle > margin and low > -low_margin else 'FAIL'}")
    return first, last, hand


def groups(x: np.ndarray, k: int) -> pd.Series:
    return pd.qcut(pd.Series(np.asarray(x)).rank(method="first"), k, labels=[f"{i} of {k}" for i in range(1, k + 1)])  # low to high


def known(w: pd.DataFrame, r: pd.DataFrame) -> dict[str, pd.Series]:
    """What was known when the minute of the touch began.  Bitcoin's price is Bitstamp's, as in ``common``."""
    bins = lambda x, edges: pd.cut(pd.Series(np.asarray(x)), edges, right=False, labels=[f"{a} to {b}" for a, b in zip(edges[:-1], edges[1:])])  # noqa: E731
    spot, begin, sign = c.load_spot(), (w["open"] + r["minute"]).to_numpy(), np.where(r["up"], 1, -1)
    v, price, ny, record = c.fit_volatility(spot.close, spot.stale), spot.close, w["open_time"].dt.tz_convert("America/New_York"), r["chance"].shift(1)
    level, sd = pd.Series(v.level[15]), np.sqrt(v.settlement_variance(begin, w["open"].to_numpy() + 15))
    chance = c.student_cdf(np.log(price[begin] / w["strike"].to_numpy()) / sd, 8)
    return {
        "minutes since the open": bins(r["minute"], [0, 1, 2, 3, 5, 7, 10, 15]),
        "its price when that minute began": bins(r["before"], [30, 33, 36, 40, 45, 50, 70]),
        "the last window": pd.Series(np.where(np.r_[False, w["up"].to_numpy()[:-1]] == r["up"], "won by this side", "lost by this side")),
        "volatility against its month": groups((level / level.rolling(28 * c.DAY, min_periods=c.DAY).median())[begin], 5),
        "last hour's move to this side": groups(sign * np.log(price[begin] / price[begin - 60]), 5),
        "our odds minus the price": groups(100 * np.where(r["up"], chance, 1 - chance) - r["before"], 5),
        "bounces, last 96 windows": groups(record.rolling(96).mean(), 5),
        "bounces, last 672 windows": groups(record.rolling(672).mean(), 5),
        "hour in New York": bins(ny.dt.hour, list(range(0, 25, 3))),
        "weekday": pd.Series(ny.dt.strftime("%u %a").to_numpy()),
    }


def report(w: pd.DataFrame, sides: tuple[dict, dict], first: pd.DataFrame, last: pd.DataFrame, hand: np.ndarray) -> None:
    """The tables of the found period."""
    tw, ways, bars, trades, facts = study_tapes()
    day, at, best, rows, exact = tw["day"].to_numpy(), LEVELS.index(LEVEL), (LEVEL, GOAL, 0), [], {}
    for level, goal, beyond in ((*x, y) for x in PAIRS for y in SEEN):
        r, x = rule(tw, bars, beyond, level, goal), trades.loc[(level, goal, beyond)]
        x = exact[level, goal, beyond] = x[x["first"] & (x["k"] == 1)].set_index("ticker")["cents"].reindex(tw.index).where(r["cents"].notna()).to_numpy()
        seen = tuple((int((x[r["case"] == i] == (goal - level) / 10).sum()), int((r["case"] == i).sum())) for i in range(3))
        every = rule(w, sides, beyond, level, goal, seen)
        rows.append({"buy, sell, in line": f"{level // 10} to {goal // 10}, {'last' if beyond else 'first'}", "needs": f"{level / goal:.1%}", "tapes, cents": pm(*rate(x, day)),
                     "surely sold": f"{(every['chance'] == 1).mean():.1%}", "cannot tell": f"{(every['case'] >= 0).mean():.1%}", "seen on the tapes": ", ".join(f"{a} of {b}" for a, b in seen),
                     "sold": f"{every['chance'].mean():.1%}", "all windows, cents": pm(*result((every, seen), goal=goal))})
    table(f"1. The rule, trade by trade ({len(tw):,} taped windows on {len(np.unique(day))} days) and on all windows", rows)
    i, j = w.index.get_indexer(both := w.index.intersection(tw.index)), tw.index.get_indexer(both)
    print(f"{len(both)} windows have both.  Highest and lowest trade agree in {np.mean([sides[0][k][i] == bars[0][k][j] for k in ('high', 'low')]):.1%} of the minutes."
          f"  The rule there: {pm(*rate(exact[best][j], day[j]))} trade by trade, {pm(*rate(first['cents'].to_numpy()[i], day[j]))} from the minutes")

    def everywhere(x: np.ndarray) -> str:
        """All windows: the best case measured there, plus how far this way is from it on the tapes."""
        z = [np.where(np.isfinite(v), v - np.nanmean(v), 0) / np.isfinite(v).mean() for v in (x, exact[best])]
        return pm(mean + np.nanmean(x) - np.nanmean(exact[best]), np.hypot(margin, rate(z[0] - z[1], day)[1]))

    flat, names = ways.reshape(len(ways), -1), pd.MultiIndex.from_product([LEVELS, IN, OUT, ABOVE, STOPS], names=["level", "bought", "sold", "goal", "stop"])
    s = pd.DataFrame([rate(x, day) for x in flat.T], names, ["mean", "margin", "n", "t"])
    cents, (mean, margin) = pd.Series([pm(*x) for x in zip(s["mean"], s["margin"])], names), result((first, SEEN[0]))
    x = cents.xs((LEVEL, "+10c", "no stop"), level=("level", "goal", "stop")).unstack("sold", sort=False)
    table("2a. Bought at 30 (rows), sold at 40 (columns), on the tapes", x.assign(**{"all windows, 2,000 ahead": [everywhere(ways[:, at, i, 2, 1, 0]) for i in range(len(IN))]}))
    x = {f"{a}; sold {b}": cents.xs((a, b), level=("bought", "sold")) for a, b in ((IN[1], OUT[2]), (IN[2], OUT[0]), (IN[4], OUT[2]), (IN[5], OUT[3]))}
    table("2b. One thing changed at a time", pd.DataFrame({k: pd.concat([v[LEVEL, :, "no stop"], v[LEVEL, "+10c", :], v[:, "+10c", "no stop"]]) for k, v in x.items()}))
    held = {level: [rule(w, sides, beyond, level).dropna(subset="cents") for beyond in SEEN] for level in LEVELS}
    table("2c. Held to the result, all windows", [{"bought at": level // 10} | {f"{k} in line": f"{x['won'].mean():.1%} won, {pm(*rate(100.0 * x['won'] - level / 10, x['day']))}" for k, x in zip(("first", "last"), both)} for level, both in held.items()])
    x = trades.loc[(LEVEL, GOAL)].reset_index()
    table("2d. Buying again at every return to 30, first (0) or last (10) in line", [{"side": "first at 30" if a else "the other", "line": b, "trade": k, "trades": len(v), "cents": pm(*rate(v["cents"], v["day"]))} for (a, b, k), v in x.groupby(["first", "beyond", x["k"].clip(upper=3)])])
    s = s.query("n >= 200 and (goal != 'to the result' or sold == 'first in line')")  # held to the result: the same under every way to sell
    table(f"2e. All {len(s):,} ways with 200 trades or more: part of them above zero, highest t", s.groupby(["bought", "sold"], sort=False).apply(lambda x: f"{(x['mean'] > 0).mean():.0%}, {x['t'].max():+.1f}").unstack("sold", sort=False))
    half = np.isin(day, np.random.default_rng(7).permutation(np.unique(day))[: len(np.unique(day)) // 2])
    a, b = (pd.Series(np.nanmean(flat[k][:, names.get_indexer(s.index)], axis=0), s.index) for k in (half, ~half))
    print(f"Best on a random half of the days: {', '.join(map(str, a.idxmax()))}: {a.max():+.2f}; on the other half {b[a.idxmax()]:+.2f}")

    ok, rng, need = first["cents"].notna().to_numpy(), np.random.default_rng(1), {}
    every = {"% that got to 40": 100 * first["chance"], "first in line": first["cents"], "last in line": last["cents"], "by hand at market": hand}
    taped = {"first in line": exact[best], "last in line": exact[LEVEL, GOAL, 10], "by hand at market": ways[:, at, 1, 0, 1, 0]}
    for title, by, d, values in (("3a. What was known at the touch, all windows", known(w[ok], first[ok]), first["day"].to_numpy()[ok], {k: np.asarray(x)[ok] for k, x in every.items()}),
                                 ("3b. The same on the tapes", {k: groups(x, 4) for k, x in facts.items()}, day, {"% that got to 40": np.where(np.isnan(exact[best]), np.nan, 100.0 * (exact[best] == 10))} | taped)):
        table(title, [{"known": name, "group": label, "windows": len(k)} | {v: pm(*rate(x[k], d[k])).removeprefix("+" if v[0] == "%" else "") for v, x in values.items()} for name, g in by.items() for label, k in g.groupby(g, observed=True).groups.items()])

    runs = {k: pd.Series(np.where(rng.random(len(r)) < r["chance"], 10.0, -30.0), r["day"])[ok] for k, r in (("first in line", first), ("last in line", last))} | {"by hand at market": pd.Series(hand, first["day"]).dropna()}
    rows = {f"ahead after {n} trades": {k: f"{(np.convolve(x, np.ones(n), 'valid') > 1e-6).mean():.0%}" for k, x in runs.items()} for n in (10, 20, 50, 100, 300, 1000)}
    week = {k: x.groupby(x.index // 7).mean() for k, x in runs.items()}
    rows |= {"weeks above zero": {k: f"{(x > 0).sum()} of {len(x)}" for k, x in week.items()}, "best week, cents a trade": {k: f"{x.max():+.2f}" for k, x in week.items()}}
    streak = {k: (v := np.diff(np.flatnonzero(np.r_[True, x < 0, True])) - 1)[v > 0] for k, x in runs.items()}
    rows |= {name: {k: f"{f(v):.0f}" for k, v in streak.items()} for name, f in (("average winning streak", np.mean), ("one streak in ten reaches", lambda v: np.quantile(v, 0.9)), ("longest", np.max))}
    table("4. Somebody who starts at a random moment and takes every trade", pd.DataFrame(rows).T)

    for i, (k, goal) in ((i, x) for i in (1, 0, 4, 2) for x in enumerate([*ABOVE.values()][:-1])):
        x, y = ways[:, at, i, 2, k, 0], ways[:, at, i, 0, 5, 0]  # sold with 2,000 ahead; held to the result, which shows price and fee
        cost, gets = np.where(y > 0, 100 - y, -y)[np.isfinite(x)].mean(), (LEVEL + goal) / 10
        need.setdefault(IN[i], {})[f"sold at {gets:.0f}"] = f"{cost / gets:.1%}, is {(np.nanmean(x) + cost) / gets:.1%}"
    table("5. Part that must be sold to break even, and part that is, with 2,000 ahead on the way out", pd.DataFrame(need).T)


def main() -> None:
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("--period", choices=PERIODS, required=True)
    pd.set_option("display.width", 300, "display.max_columns", 30, "display.max_rows", 500)
    w, sides = minutes(period := a.parse_args().period)
    found = exam(w, sides)
    if period == "found":
        report(w, sides, *found)


if __name__ == "__main__":
    main()
