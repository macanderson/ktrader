"""Can a strategy that shifts with the market make money on Kalshi's 15-minute Bitcoin contracts?

  1 repeat   does a simple rule that did well in the last hours, days or weeks go on doing well?
  2 switch   before every window pick the rule with the best recent results, or stay out
  3 learn    start from Kalshi's price and work out anew every midnight how much weight our own odds deserve
  4 planted  do these methods find an edge that was put in on purpose?      5 notice  how soon does a lost edge show?

THE RULE, chosen on 3 September to 5 December 2026 and written down before the months before were opened
  when    at the end of minutes 1 to 13, if the best bid and ask lie between 2 and 98 cents
  worth   log-odds of Kalshi's middle price + weight x (log-odds of ``official.py`` - log-odds of the middle price),
          with an index 3 seconds old (its volatility forecast: up to the minute) and the difference cut off at 2
  weight  one for each part of the window (minutes 1-3, 4-6, 7-9, 10-11, 12-13), refitted every midnight on the days
          before; a day counts half after 40 days; without evidence a weight is 0, give or take 0.2
  buy     one contract of the side that is worth over 1 cent more than the ask and the fee; hold it to the result
  pass    from the 15th day on the average after costs is above zero by more than its margin, and it stays above zero
          with an index 5 seconds old, for the first purchase of every window alone, and with every day's drift taken out

Every decision uses what was known at that moment.  Costs: the quote at the end of the minute, and 0.07 x P x (1 - P)
for every order at market.  Waiting orders pay no fee; they count half as filled only when a trade goes beyond their
price, half as filled when one touches it.  Margins are 95%, clustered by day.

Usage: uv run --with httpx --with pandas --with pyarrow --with scipy python research/study/adaptive.py --period found|fresh
"""

from __future__ import annotations

import argparse
from types import SimpleNamespace as Box

import numpy as np
import pandas as pd
from scipy.optimize import brentq

import common as c
import official as of
from waiting import PERIODS, TINY

K, WATCH = np.arange(1, 14), 14  # decisions after 1 to 13 full minutes; days of watching before a trade counts
PARTS = ((1, 3), (4, 6), (7, 9), (10, 11), (12, 13))
HALF_LIFE, PRIOR, MARGIN, AGE = 40, 0.2, 0.01, 3  # days, spread of a weight before any evidence, dollars, seconds
FIELDS = ["yes_bid_close", "yes_ask_close", "yes_bid_high", "yes_ask_low", "price_high", "price_low", "volume"]
EXITS = {"held": (9, 9, 99), "sold 10c higher": (0.10, 9, 99), "sold 10c lower": (9, 0.10, 99), "sold after 3 min": (9, 9, 3)}
MEMORY = {"2 hours": 8, "6 hours": 24, "1 day": 96, "3 days": 288, "1 week": 672, "2 weeks": 1344, "4 weeks": 2688, "6 weeks": 4032}
WAYS = ("the best", "best if t > 2", "best if t > 3.5", "weights", "Thompson")
fee, SHOW = c.taker_fee, "{:+8.2f} ±{:.2f} ({:6,})".format


def average(cents: np.ndarray, contracts: np.ndarray, day: np.ndarray) -> tuple[float, float]:
    """Cents per contract and the margin."""
    a, b = (np.bincount(day, x)[np.bincount(day, contracts) > 0] for x in (cents, contracts))
    mean = a.sum() / b.sum()
    return mean, 1.96 * np.sqrt(((a - mean * b) ** 2).sum() * len(a) / (len(a) - 1)) / b.sum()


class Study:
    """One row per window with quotes; columns are the 13 decisions."""

    def __init__(self, period: str) -> None:
        history, begin, end = PERIODS[period]
        index = of.Official(history, end)
        m = pd.read_parquet(c.DATA / "kalshi/kxbtc15m_markets.parquet", filters=[("close_time", "<=", end)])
        m = m[m["result"].isin(["yes", "no"]) & m["strike"].notna() & (m["close_time"] - m["open_time"] == pd.Timedelta(minutes=15))]
        m = m.assign(o=c.minute_index(m["open_time"]), y=m["result"].eq("yes").astype(float)).set_index("o", drop=False).sort_index()
        result, m = m["y"], m[m["o"] >= (index.first if begin is None else max(index.first, c.minute_index([pd.Timestamp(begin, tz="UTC")])[0]))]
        parts = sorted((c.DATA / "kalshi").glob("kxbtc15m_candles_1m.parquet" if period == "found" else "quotes/part-*.parquet"))
        q = pd.concat([pd.read_parquet(p, columns=["ticker", "end_period_ts", *FIELDS], filters=[("end_period_ts", "<=", end)]) for p in parts], ignore_index=True)
        row = pd.Series(np.arange(len(m)), m["ticker"].astype(str)).reindex(q["ticker"].astype(str)).fillna(-1).to_numpy(int)
        minute = c.minute_index(q["end_period_ts"]) - m["o"].to_numpy()[row] - 1
        good = (row >= 0) & (minute >= 0) & (minute < 15)
        table = np.full((len(FIELDS), len(m), 15), np.nan)
        table[:, row[good], minute[good]] = q.loc[good, FIELDS].to_numpy(float).T
        has = np.isfinite(table[0, :, :13]).any(axis=1)
        m, self.table = m[has], table[:, has]

        o, self.n, self.date, self.y = m["o"].to_numpy(), len(m), pd.DatetimeIndex(m["open_time"]), m["y"].to_numpy()
        self.o, self.day, self.hour = o - o[0] // c.DAY * c.DAY, o // c.DAY - o[0] // c.DAY, o % c.DAY // 60
        self.days, self.late = self.day.max() + 1, self.day >= WATCH
        self.last, self.last2 = (np.repeat(result.reindex(o - back).to_numpy()[:, None], 13, 1) for back in (15, 30))
        self.bid, self.ask = bid, ask = self.table[:2, :, :13]
        self.mid, self.cost = (bid + ask) / 2, ((ask - bid) / 2 + fee(ask), (ask - bid) / 2 + fee(bid))  # over the middle: for up, for down
        self.path = np.log(index.price(o[:, None] + np.arange(-60, 15)))  # column 60 + k is the index after k minutes
        t = o[:, None] + K
        variance = index.variance(t.ravel(), np.repeat(o + 15, 13))
        move = np.log(m["expiration_value"].to_numpy()[:, None] / index.price(t)).ravel()
        self.variance = (variance * of.learned_scale(variance, move, np.tile(K, self.n), np.repeat(o // c.DAY, 13))).reshape(t.shape)
        self.odds = {age: of.odds(index.price(t, age), m["strike"].to_numpy()[:, None], self.variance) for age in (0, 3, 5, 10)}
        self.valid = (bid > 0.02 - TINY) & (ask < 0.98 + TINY) & np.isfinite(self.odds[0] + self.odds[10])
        usual = lambda x: pd.Series(x).rolling(96 * 14, min_periods=1).median().shift(1).bfill().to_numpy()
        steps = np.nan_to_num(np.diff(self.path[:, :61], axis=1))
        straight = np.abs(steps.sum(1)) / np.maximum(np.abs(steps).sum(1), 1e-9)
        self.level = np.log(self.variance[:, 0]) - usual(np.log(self.variance[:, 0]))
        self.wild, self.trend = self.level > 0, straight > usual(straight)

    def outcomes(self) -> np.ndarray:
        """Cents by kind (market, market before costs, waiting at the back, at the front), window, minute, side and exit."""
        first, at, i = lambda x: np.where(x.any(axis=1), x.argmax(axis=1), 99), np.arange(15), np.arange(self.n)

        def leave(s: Box, pay: np.ndarray, start: int, exit_: tuple, front: int = 0) -> tuple[np.ndarray, np.ndarray]:
            """What a contract bought at ``pay`` brings if it can be sold from minute ``start`` on, and what leaving cost."""
            goal, later = np.round(pay + exit_[0], 2)[:, None], at >= start
            hit = first(later & ((s.high >= goal - TINY) if front else (s.bid_high >= goal - TINY) | (s.high > goal + TINY)))
            out = first(later & (at < 14) & (s.bid <= pay[:, None] - exit_[1] + TINY))
            out = np.minimum(out, start + exit_[2] - 1 if start + exit_[2] < 15 else 99)
            b, a = (x[i, np.minimum(out, 14)] for x in (s.bid, s.ask))
            return np.where(hit <= out, np.where(hit < 99, goal[:, 0], s.win), b - fee(b)), np.where(hit <= out, 0, (a - b) / 2 + fee(b))

        bid, ask, bid_high, ask_low, high, low, _ = self.table
        up = Box(bid=bid, ask=ask, bid_high=bid_high, high=high, low=low, win=self.y)
        down = Box(bid=1 - ask, ask=1 - bid, bid_high=1 - ask_low, high=1 - low, low=1 - high, win=1 - self.y)
        out = np.full((4, self.n, 13, 2, 4), np.nan, np.float32)
        for side, s in enumerate((up, down)):
            for j in range(13):
                b, a, ok = s.bid[:, j], s.ask[:, j], (bid[:, j] > 0.02 - TINY) & (ask[:, j] < 0.98 + TINY)
                for e, exit_ in enumerate(EXITS.values()):
                    got, cost = leave(s, a, j + 1, exit_)
                    out[:2, :, j, side, e] = np.where(ok, (got - a - fee(a), got + cost - (a + b) / 2), np.nan)
                    for front in (0, 1) if e in (0, 3) else ():  # an order that waits at the best bid for one minute
                        filled = ok & (s.low[:, j + 1] < b + (TINY if front else -TINY))
                        out[2 + front, :, j, side, e] = np.where(filled, leave(s, b, j + 2, exit_, front)[0] - b, np.nan)
        return 100 * out

    def signals(self) -> None:
        """Name, side (0 up, 1 down) and minute (-1 never) of the simple rules; every rule also the other way round."""
        names, side, minute, mid, last = [], [], [], self.mid, self.last

        def add(name: str, happened: np.ndarray, up: np.ndarray) -> None:
            at = np.where(happened.any(axis=1), happened.argmax(axis=1), -1)
            down = 1 - up[np.arange(self.n), np.maximum(at, 0)].astype(int)
            for lists, new in ((names, (name, name + ", other side")), (side, (down, 1 - down)), (minute, (at, at))):
                lists.extend(new)

        for x in range(10, 50, 5):
            add(f"first side at {x}c", np.minimum(self.ask, 1 - self.bid) <= x / 100 + TINY, self.ask <= x / 100 + TINY)
        for k in (1, 2, 3, 5, 7, 9, 11, 13):
            add(f"favourite after {k} min", (K == k) & (np.abs(mid - 0.5) > 0.02), mid > 0.5)
        size = np.sqrt(self.variance[:, :1] / (13 + 1 / 3))  # expected move of a minute
        contract = {h: np.c_[np.zeros((self.n, h)), mid[:, h:] - mid[:, :-h]] for h in (1, 3)}
        bitcoin = {h: (self.path[:, 60 + K] - self.path[:, 60 + K - h]) / size / np.sqrt(h) for h in (1, 3, 10)}
        for what, moves, cuts in (("price moved {:.2f}", contract, (0.10, 0.20)), ("Bitcoin moved {} sd", bitcoin, (1, 2))):
            for h, x in ((h, x) for h in moves for x in cuts):
                add(f"{what.format(x)} in {h} min", np.abs(moves[h]) >= x - TINY, moves[h] > 0)
        hour = (self.path[:, [60]] - self.path[:, [0]]) / size / np.sqrt(60) * np.ones(13)
        add("last window's direction", (K == 1) & np.isfinite(last), last == 1)
        add("last two windows alike", (K == 1) & (last == self.last2), last == 1)
        add("last hour's direction", (K == 1) & (np.abs(hour) > 0.5), hour > 0)
        gap = np.where(self.valid, self.odds[AGE] - mid, 0)
        for a, b, x in ((1, 13, 3), (1, 13, 5), (1, 13, 8), *((a, b, x) for a, b in ((1, 3), (4, 9), (10, 13)) for x in (3, 6))):
            add(f"our odds {x}c away, minutes {a}-{b}", (np.abs(gap) > x / 100) & (K >= a) & (K <= b), gap > 0)
        self.names, self.side, self.at = names, np.stack(side, 1), np.stack(minute, 1)

    def look_up(self, table: np.ndarray) -> np.ndarray:
        """Window x rule, all exits of the first signal first; nan where a rule did not trade."""
        found = table[np.arange(self.n)[:, None], np.maximum(self.at, 0), self.side]
        return np.where((self.at >= 0)[:, :, None], found, np.nan).reshape(self.n, -1)

    def repeat(self, raw: np.ndarray) -> None:
        print("\n1. DOES A RULE THAT WORKED KEEP WORKING?  Cents before costs; surplus: over the rule's own average of all days")
        print(f"   {'stretch':10s}{'best tenth now':>16s}{'the same next':>18s}{'largest surplus now':>22s}{'the same next':>18s}{'by chance':>12s}")
        good, rng, top = np.isfinite(raw), np.random.default_rng(1), raw.shape[1] // 10
        x = np.where(good, raw, 0)
        own = np.where(good, x - x.sum(0) / good.sum(0), 0)
        for name, hours in (("hour", 1), ("4 hours", 4), ("day", 24), ("week", 168), ("two weeks", 336)):
            block = self.o // (60 * hours)
            starts = np.flatnonzero(np.r_[True, np.diff(block) > 0])

            def follow(x: np.ndarray, good: np.ndarray) -> tuple[float, float, float]:
                cents, count = np.add.reduceat(x, starts), np.add.reduceat(good.astype(float), starts)
                score = np.where(count >= max(2, 0.8 * hours), cents / np.maximum(count, 1), -np.inf)
                best = (score >= np.sort(score, axis=1)[:, [-top]]) & np.isfinite(score)
                after = average((cents[1:] * best[:-1]).sum(1), (count[1:] * best[:-1]).sum(1), (self.day if hours < 24 else block)[starts][1:])
                return (cents * best)[:-1].sum() / (count * best)[:-1].sum(), *after

            a, s = follow(x, good), follow(own, good)
            chance = np.mean([follow(own[p], good[p])[1] for p in (rng.permutation(self.n) for _ in range(5))])
            print(f"   {name:10s}{a[0]:+16.1f}{a[1]:+12.2f} ±{a[2]:.2f}{s[0]:+22.1f}{s[1]:+12.2f} ±{s[2]:.2f}{chance:+12.2f}")

    def pick(self, x: np.ndarray, count: np.ndarray, book: np.ndarray, memory: int) -> list[tuple[np.ndarray, np.ndarray]]:
        """Cents and contracts per window for each of ``WAYS`` to pick a rule from the last windows of the same kind (``book``)."""
        rules, (cents, trades, squares) = x.shape[1], (sums := np.zeros((3, *x.shape), np.float32))
        for b in np.unique(book):
            rows = np.flatnonzero(book == b)
            upto, since = np.searchsorted(rows, rows - 1), np.searchsorted(rows, rows - 1 - memory)  # the window just before is not known yet
            for j, part in enumerate((x, count, x * x)):
                total = np.vstack([np.zeros(rules), np.cumsum(part[rows], axis=0, dtype=float)])
                sums[j, rows] = total[upto] - total[since]
        known, safe = trades >= max(4, 0.1 * memory / len(np.unique(book))), np.maximum(trades, 0.5)
        mean, noise = cents / safe, np.maximum(squares / safe, 100) / safe  # noise: squared error of the mean
        score, t = np.where(known, mean, -np.inf), np.where(known, mean / np.sqrt(noise), -np.inf)
        guess, doubt = np.where(trades > 0, mean / (1 + noise), 0), np.where(trades > 0, noise / (1 + noise), 1)  # true averages lie near zero
        ways = [(score, -np.inf), (t, 2), (t, 3.5), (guess + np.sqrt(doubt) * np.random.default_rng(3).standard_normal(x.shape), 0)]
        out = [tuple(np.where(s.max(1) > least, y[np.arange(self.n), s.argmax(1)], 0) for y in (x, count)) for s, least in ways]
        weight = np.exp(np.minimum(cents * np.sqrt(8 * np.log(rules + 1) / memory) / 100, 50))
        weight /= weight.sum(1, keepdims=True) + rules  # at the start staying out weighs as much as all rules together
        return out[:3] + [((weight * x).sum(1), (weight * count).sum(1))] + out[3:]

    def switch(self, market: np.ndarray, wait: np.ndarray) -> None:
        print("\n2. SWITCHING before every window.  Cents per contract after costs, contracts a day, worst week in cents at one contract")
        books = {"one book for all": self.wild * 0, "calm and wild apart": self.wild, "trend and chop apart": self.trend, "four times of day": self.hour // 6}
        late, day, x, count = self.late, self.day[self.late] - WATCH, np.nan_to_num(market), np.isfinite(market).astype(np.float32)
        both = np.concatenate([x, np.nan_to_num(wait).mean(0)], 1), np.concatenate([count, np.isfinite(wait).mean(0, dtype=np.float32)], 1)
        for title, (cents, number), chosen in (("orders at market only", (x, count), list(books)), ("waiting orders as well", both, list(books)[:2])):
            print(f"\n   {title}: {cents.shape[1]} rules, on average {cents[late].sum() / number[late].sum():+.2f}")
            for name in chosen:
                print(f"   {name:21s}" + "".join(f"{way:>27s}" for way in WAYS))
                for memory, length in MEMORY.items():
                    line = f"     {memory:14s}"
                    for a, b in ((a[late], b[late]) for a, b in self.pick(cents, number, books[name], length)):
                        rest = b.sum() / (self.days - WATCH), np.bincount(day // 7, a).min()
                        line += "{:+12.2f} ±{:.2f}{:4.0f}{:+6.0f}".format(*average(a, b, day), *rest) if b.sum() > 100 else f"{'hardly ever trades':>27s}"
                    print(line)

    def by_part(self, x: np.ndarray) -> np.ndarray:
        return np.stack([np.where(self.valid & (K >= a) & (K <= b), x, 0) for a, b in PARTS], 2)

    def ours(self, age: int = AGE) -> np.ndarray:
        """How far our odds are from Kalshi's price, one input for each part of the window."""
        return self.by_part(np.clip(c.logit(self.odds[age], 0.003) - c.logit(self.mid, 0.003), -2, 2))

    def everything(self) -> np.ndarray:
        """All that is known, above zero where it speaks for up, in units of its spread over the first two weeks."""
        lean, squares = c.logit(self.mid, 0.003), np.cumsum(np.nan_to_num(np.diff(self.path, axis=1)) ** 2, axis=1)
        moves = [np.clip((self.path[:, 60 + K] - self.path[:, 60 + K - h]) / np.sqrt(self.variance), -3, 3) for h in (1, 3, 10, 60)]
        moves += [np.clip(lean - np.c_[np.zeros((self.n, h)), lean[:, :-h]], -3, 3) for h in (1, 3)]
        shaky = np.log(np.maximum((squares[:, 59 + K] - squares[:, 49 + K]) / self.variance[:, :1], 0.01))  # last ten minutes against the forecast
        volume = pd.DataFrame(np.log(np.maximum(self.table[6][:, :13], 1)))
        busy = (volume - volume.rolling(288, min_periods=20).median().shift(1).bfill()).to_numpy()
        kinds = [self.level[:, None], shaky, busy, self.date.dayofweek.to_numpy()[:, None] >= 5, *(self.hour[:, None] // 6 == a for a in range(4))]
        plain = [*moves, 2 * self.last - 1, 2 * self.last2 - 1, lean * 0 + 1, *(np.clip(x, -2, 2) * lean for x in kinds)]
        x = np.nan_to_num(np.concatenate([self.ours(), self.by_part(lean), np.where(self.valid[:, :, None], np.stack(plain, 2), 0)], 2))
        return x / x[~self.late].std(axis=(0, 1))

    def learn(self, x: np.ndarray, y: np.ndarray, half_life: float, prior: float = PRIOR) -> tuple[np.ndarray, np.ndarray]:
        """What up is worth over the middle price, and the weights of every day: one step of a logistic regression from Kalshi's price."""
        p, fade = x.shape[2], 0.5 ** (1 / half_life)
        h, g, shift, weights = np.zeros((p, p)), np.zeros(p), np.zeros(self.mid.shape), np.zeros((self.days, p))
        for d in range(self.days):
            today = self.day == d
            weights[d] = np.linalg.solve(h + np.eye(p) / prior**2, g)
            shift[today] = x[today] @ weights[d]
            ok = self.valid[today]
            z, mid, won = x[today][ok], self.mid[today][ok], np.broadcast_to(y, self.mid.shape)[today][ok]
            h, g = fade * h + (z * (mid * (1 - mid))[:, None]).T @ z, fade * g + z.T @ (won - mid)
        return 1 / (1 + np.exp(-c.logit(self.mid, 0.003) - shift)) - self.mid, weights

    def buy(self, worth: np.ndarray, margin: float = MARGIN) -> np.ndarray:
        """1 buys up, -1 buys down, 0 stays out."""
        return (self.valid & (worth - self.cost[0] > margin)).astype(int) - (self.valid & (-worth - self.cost[1] > margin))

    def earned(self, side: np.ndarray, y: np.ndarray) -> np.ndarray:
        """Cents after costs of contracts held to the result; ``y`` is the result or the true chance of up."""
        return 100 * np.where(side > 0, y - self.mid - self.cost[0], np.where(side < 0, self.mid - y - self.cost[1], 0))

    def result(self, side: np.ndarray, where: np.ndarray | bool = True, cents: np.ndarray | None = None) -> tuple[float, float, int]:
        """Cents per contract from the 15th day on, margin, number of contracts."""
        cents = self.earned(side, self.y[:, None]) if cents is None else cents
        on = (side != 0) & self.late[:, None] & where & np.isfinite(cents)
        return *(average(cents[on], np.ones(on.sum()), np.repeat(self.day[:, None], 13, 1)[on]) if on.sum() > 20 else (np.nan, np.nan)), on.sum()

    def learning(self) -> None:
        print("\n3. LEARNING.  Cents per contract after costs, buying what promises more than 0, 1 and 2 cents after costs")
        for name, x, prior, lives in (("weight of our odds", self.ours(), PRIOR, (5, 10, 20, 40, 9999)), ("all 27 inputs", self.everything(), 0.018, (10, 40, 9999))):
            for h in lives:
                worth = self.learn(x, self.y[:, None], h, prior)[0]
                print(f"   {name}, half-life {h if h < 9999 else 'all':3} days".ljust(45) + "".join(SHOW(*self.result(self.buy(worth, m))) for m in (0, 0.01, 0.02)))

    def planted(self, net: np.ndarray) -> None:
        print("\n4. A PLANTED EDGE of 3 cents after costs.  Results are dealt out again among windows with the same minute and price\n"
              "   Learner: our odds are right when over 4 cents away in minutes 4-9; kept in each third of the time, cents a day\n"
              "   Switching (best if t > 2): the first side at 30c, held, earns 3 cents; cents a day by memory")
        rng, days, valid, gap = np.random.default_rng(11), self.days - WATCH, self.valid, self.odds[AGE] - self.mid
        third, one, up = ((self.day - WATCH) * 3 // days)[self.late], self.ours(), self.mid > 0.5
        cell = np.where(valid, np.round(100 * np.abs(self.mid - 0.5)) * 14 + K, 0).astype(int)  # same price of the favourite, same minute
        share = (np.bincount(cell.ravel(), (up == self.y[:, None]).ravel()) / np.maximum(np.bincount(cell.ravel()), 1))[cell]
        lean = np.where(valid & (np.abs(gap) > 0.04) & (K >= 4) & (K <= 9), np.sign(gap), 0)
        right = np.clip(self.mid + lean * (np.where(lean > 0, *self.cost) + 0.03), 0, 1)
        two, dealt = np.concatenate([one * self.wild[:, None, None], one * ~self.wild[:, None, None]], 2), np.empty_like(net)
        for j in range(13):
            old, new = (np.argsort(np.round(100 * self.mid[:, j]) + 0.9 * rng.random(self.n)) for _ in range(2))
            dealt[new, j] = net[old, j]
        dealt, target = self.look_up(dealt), self.names.index("first side at 30c") * len(EXITS)
        for name, on in {"never": self.day < 0, "always": self.day >= 0, "only in wild markets": self.wild, "every second fortnight": self.day // 14 % 2 == 0}.items():
            truth = np.where((lean != 0) & on[:, None], right, np.where(up, share, 1 - share))  # chance of up
            most, x = np.bincount(third, self.earned(lean * on[:, None], truth).sum(1)[self.late]), dealt.copy()
            x[on, target] += 3 - np.nanmean(x[:, target])
            print(f"   {name}: {most.sum() / days:.0f} cents a day to be had by the learner, {np.nansum(x[self.late & on, target]) / days:.0f} by switching")
            for label, inputs, half_life in (("half-life 5 days", one, 5), ("half-life 40 days", one, 40), ("40 days, calm and wild apart", two, 40)):
                draws = ((rng.random((self.n, 1)) < truth).astype(float) for _ in range(8))  # one lottery number a window decides all its minutes
                made = sum(np.bincount(third, self.earned(self.buy(self.learn(inputs, won, half_life)[0]), truth).sum(1)[self.late]) for won in draws) / 8
                print(f"      learner, {label:30s}" + ("".join(f"{a:7.0%}" for a in made / most) if on.any() else " " * 21) + f"{made.sum() / days:+8.0f}")
            for label, book in (("one book for all", self.wild * 0), ("calm and wild apart", self.wild)):
                made = {m: self.pick(np.nan_to_num(x), np.isfinite(x).astype(np.float32), book, MEMORY[m])[1][0][self.late].sum() / days for m in ("1 day", "2 weeks", "6 weeks")}
                print(f"      switching, {label:28s}" + "".join(f"{m:>10s} {a:+5.0f}" for m, a in made.items()))

    def notice(self, net: np.ndarray, market: np.ndarray, side: np.ndarray) -> None:
        print("\n5. HOW SOON DOES A TURN FROM +2 TO -2 CENTS SHOW?  A rule is stopped once it is as far below its best moment as a healthy one")
        print("   gets once a year (limit, cents at one contract).  Last: the t that +2 cents reach after two and after six weeks")
        (i, j), column = np.nonzero((side != 0) & self.late[:, None] & (K <= 11)), self.names.index("first side at 30c") * len(EXITS)
        cases = {f"THE RULE to minute 11, {e}": (net[i, j, (side[i, j] < 0) * 1, x], self.day[i]) for x, e in enumerate(EXITS)}
        for name, (x, day) in (cases | {f"first side at 30c, {e}": (market[:, column + x], self.day) for x, e in enumerate(EXITS)}).items():
            x, day = x[np.isfinite(x)], day[np.isfinite(x)]
            cents, count = np.bincount(day, x - x.mean()), np.bincount(day)
            spread, a_day = np.sqrt((cents**2).sum() / (count > 0).sum()) / count[count > 0].mean(), count[count > 0].mean()
            z = brentq(lambda z: (np.exp(z) - z - 1) * spread**2 / 8 - 365, 0.001, 50)  # Siegmund's formula for the time to a fall of a random walk
            print(f"   {name:40s}{a_day:4.0f} a day, spread of a trade {x.std():3.0f}c, of a day's average {spread:4.1f}c, limit {(z * spread / 4 - 1.17) * spread * a_day:6,.0f}c, "
                  f"shows after {(np.exp(-z) + z - 1) * spread**2 / 8:4.1f} days{2 / spread * 14**0.5:8.1f}{2 / spread * 42**0.5:5.1f}")

    def the_rule(self, out: np.ndarray) -> np.ndarray:
        run = {age: self.learn(self.ours(age), self.y[:, None], HALF_LIFE) for age in (0, 3, 5, 10)}
        side, older = self.buy(run[AGE][0]), {age: self.buy(worth) for age, (worth, _) in run.items()}
        on, up, cents = (side != 0) & self.late[:, None], side > 0, self.earned(side, self.y[:, None])
        paid, month = 100 * np.where(up, self.ask, 1 - self.bid), self.date.strftime("%Y-%m")
        drift = np.bincount(self.day, np.where(self.valid, self.y[:, None] - self.mid, 0).sum(1)) / np.maximum(np.bincount(self.day, self.valid.sum(1)), 1)
        rows = {"index 5 seconds old": self.result(older[5]), "first purchase of a window": self.result(side, np.cumsum(on, axis=1) == 1)}
        rows["every day's drift taken out"] = self.result(side, True, cents - 100 * side * drift[self.day][:, None])
        mean, margin, count = self.result(side)
        print(f"\nTHE RULE, days 15 to {self.days}: {'PASS' if mean > margin and min(row[0] for row in rows.values()) > 0 else 'FAIL'}\n   cents a contract after costs         {SHOW(mean, margin, count)} contracts")
        rows |= {"index 0 seconds old": self.result(older[0]), "index 10 seconds old": self.result(older[10])}
        other = {"waiting a minute, back of the queue": (2, 0, 13), "waiting a minute, front of the queue": (3, 0, 13), "sold after 3 min, before costs": (1, 3, 11)}
        rows |= {name: self.result(side, K <= last, out[kind][np.arange(self.n)[:, None], np.arange(13), (side < 0) * 1, e]) for name, (kind, e, last) in other.items()}
        rows |= {f"minutes {a}-{b}": self.result(side, (K >= a) & (K <= b)) for a, b in PARTS}
        rows |= {f"paid {a}-{b}c": self.result(side, (paid >= a) & (paid < b)) for a, b in ((2, 30), (30, 70), (70, 85), (85, 99))}
        rows |= {name: self.result(side, where) for name, where in (("buys up", up), ("buys down", ~up), ("calm", ~self.wild[:, None]), ("wild", self.wild[:, None]))}
        for name, row in (rows | {m: self.result(side, (month == m)[:, None]) for m in sorted(set(month))}).items():
            print(f"   {name:37s}{SHOW(*row)}")
        day = np.bincount(self.day[self.late] - WATCH, cents.sum(1)[self.late])
        fall = (np.cumsum(day) - np.maximum.accumulate(np.r_[0, np.cumsum(day)])[1:]).min()
        print(f"   one contract a time: {day.mean():+.0f} cents a day, {on.sum() / len(day):.0f} contracts at {paid[on].mean():.0f}c in {on.any(1).sum() / len(day):.0f} windows, {np.mean(day > 0):.0%} of the days up, "
              f"worst day {day.min():.0f}, worst week {np.bincount(np.arange(len(day)) // 7, day).min():.0f}, deepest fall {fall:.0f}\n   weights by part of the window on the last day {run[AGE][1][-1].round(2)}")
        return side


def main() -> None:
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("--period", choices=PERIODS, required=True)
    s = Study(a.parse_args().period)
    print(f"{s.n:,} windows on {s.days} days from {s.date[0]:%d %B %Y}")
    out = s.outcomes()
    s.signals()
    market, before, back, front = map(s.look_up, out)
    side = s.the_rule(out)
    s.repeat(before)
    s.switch(market, np.stack([back, front])[:, :, np.isfinite(front).any(axis=0)])
    s.learning()
    s.planted(out[0])
    s.notice(out[0], market, side)


if __name__ == "__main__":
    main()
