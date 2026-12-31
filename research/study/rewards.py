"""Do Kalshi's cash rewards for waiting orders pay more than the fills cost?

Kalshi photographs every rewarded book once a second and splits a daily pool among the orders that wait near the best
price.  Nobody publishes old books, so the study joins two halves: what an extra order would have earned, from real books
recorded every five minutes on one night, and what it would have lost to fills, from the minute and hourly quotes of a
random sample of old market-days.  An order is always set from quotes that were known before.

    python rewards.py draw       draw the market-days (their quotes and results come from fetch/rewards.py)
    python rewards.py books      what every way of quoting would earn in the recorded books
    python rewards.py choosing   rewards and losses in the weeks used for choosing (to 12 December)
    python rewards.py untouched  the same for 14 to 26 December; run once, after the rule was written down
    python rewards.py lists      two lists for the last test (download their hourly quotes, too)
    python rewards.py corner     the one corner that is left, on those lists, and what three accounts would have kept
    python rewards.py bitcoin    markets on the price of Bitcoin, also with a bot that leaves when Bitcoin jumps
"""

from __future__ import annotations

import json
import sys

import numpy as np
import pandas as pd

import common as c

DATA, SEED, DAY, HOUR = c.DATA / "kalshi/rewards", 20261228, pd.Timedelta(days=1), pd.Timedelta(hours=1)
FIRST, LAST = pd.Timestamp("2026-11-17T05:00Z"), pd.Timestamp("2026-12-26T05:00Z")  # days start at midnight Eastern
UNTOUCHED, SEEN = pd.Timestamp("2026-12-14T00:00Z"), pd.Timestamp("2026-12-28T00:00Z")  # weeks that are opened once
WINDOWS = pd.to_datetime([f"2026-{d}T05:00Z" for d in ("11-17", "11-21", "11-25", "11-29", "12-03", "12-07", "12-14", "12-18", "12-22")])
LAYERS = {"high": (24, 22), "middle": (24, 22), "low": (30, 28)}  # draws a day: choosing weeks, untouched weeks
BITCOIN = r"KXBTC(EVENT|PRICE|MAXMON|MINMON|HITBY|HIT\d+K|\d+VS\d+)$"
TARGET, DISCOUNT, DEEP = 1000.0, 0.5, 48  # contracts a side must hold, weight lost per tick, levels kept
PRICES, GAPS = (0.0105, 0.0305, 0.1005, 0.3505, 0.6505, 0.9005), (2, 4)  # price of a side and ticks between the sides, in groups
PRICE_NAMES, GAP_NAMES, CELLS = ("1c", "2-3c", "4-10c", "10-35c", "35-65c", "65-90c", ">90c"), ("1", "2-3", "4+"), 7 * 3
MOODS, CALM, FRESH = ("unknown", "busy", "quiet", "fresh"), 48, 24  # see mood(); hours
LEFT, LEFT_NAMES = (-99, 2, 5, 10, 30, 90, 9999), ("<2d", "2-5d", "5-10d", "10-30d", "30-90d", ">90d")  # days to the planned close
STYLES, SIZES, WAIT = {"better": -1, "best": 0, "one under": 1, "two under": 2}, (100, 300, 1000), 60  # ticks below the best bid; contracts; minutes off after a fill
REACTIONS, COPYCAT = ("x0", "x1", "x2", "x5", "copy"), 2500  # see snapshots(); a rival did add that many once


def market_days(p: pd.DataFrame) -> pd.DataFrame:
    """One row per market and day on which a programme ran, with its dollars and hours on that day."""
    rows = []
    for day in pd.date_range(FIRST, LAST, freq="D"):
        x = p[(p.on < day + DAY) & (p.off > day) & (p.off < SEEN)]
        x = x.assign(day=day, untouched=x.off >= UNTOUCHED, rate=x.usd / ((x.off - x.on) / DAY))
        x = x.assign(on=x.on.clip(lower=day), off=x.off.clip(upper=day + DAY), start=day - 2 * HOUR, end=day + 25.5 * HOUR)
        rows.append(x.assign(hours=(x.off - x.on) / HOUR))
    f = pd.concat(rows)
    f = f[(f.hours >= 1) & (f.untouched == (f.day >= UNTOUCHED)) & (f.day != pd.Timestamp("2026-12-13T05:00Z"))]
    return f.assign(usd=f.rate * f.hours / 24).sort_values(["rate", "ticker"]).drop_duplicates(["day", "ticker"], keep="last")


def draw(f: pd.DataFrame) -> pd.DataFrame:
    """Systematic draw in each day and pool layer, chance proportional to hours; w = market-days that one draw stands for."""
    rng, picked = np.random.default_rng(SEED), []
    for (_, layer), g in f.assign(layer=layer_of(f.rate)).groupby(["day", "layer"]):
        g = g.sample(frac=1, random_state=int(rng.integers(1 << 31)))
        step = g.hours.sum() / (n := LAYERS[layer][int(g.untouched.iloc[0])])
        at = np.searchsorted(g.hours.cumsum(), rng.uniform(0, step) + step * np.arange(n))
        picked.append(g.iloc[np.unique(at[at < len(g)])].assign(w=lambda x: (step / x.hours).clip(lower=1)))
    return pd.concat(picked, ignore_index=True)


def draw_bitcoin(f: pd.DataFrame) -> pd.DataFrame:
    """The markets on the price of Bitcoin, drawn on their own: the same number every day."""
    f = f[f.series.str.match(BITCOIN)].assign(layer=lambda x: layer_of(x.rate))
    picked = [g.sample(min(len(g), 8 if g.untouched.iloc[0] else 16), random_state=SEED).assign(w=lambda x, g=g: len(g) / len(x)) for _, g in f.groupby("day")]
    return pd.concat(picked, ignore_index=True)


def draw_windows(f: pd.DataFrame, n: int, seed: int, seen: set = frozenset()) -> pd.DataFrame:
    """For hourly quotes, a sixtieth of the cost: n markets in each window of four days; seen = market-windows to leave out."""
    out = []
    for first in WINDOWS:
        x = f[(f.day >= first) & (f.day < first + 4 * DAY)]
        names = x.ticker.drop_duplicates()[lambda t, first=first: [(name, first) not in seen for name in t]]
        x = x[x.ticker.isin(names.sample(n, random_state=seed))]
        out.append(x.assign(w=len(names) / n / x.known, window=first, start=first, end=first + 97 * HOUR))
    return pd.concat(out, ignore_index=True)


def layer_of(rate: pd.Series) -> np.ndarray:
    return np.select([rate >= 60, rate >= 18], ["high", "middle"], "low")


def markets() -> pd.DataFrame:
    """Kind, tick size, times and result of every market of the events that were looked up."""
    rows = [{**m, "event": e["event"], "series": e["series"], "category": e["category"]} for e in map(json.loads, (DATA / "events.jsonl").open()) for m in e["markets"]]
    m = pd.DataFrame(rows).drop_duplicates("ticker").set_index("ticker")
    m["opens"], m["closes"], m["planned"] = (pd.to_datetime(m[x], utc=True, format="ISO8601") for x in ("open_time", "close_time", "expected_expiration_time"))
    m["value"], m["kind"] = m.result.map({"yes": 1.0, "no": 0.0}), [kind_of(*x) for x in zip(m.series, m.category)]
    bid, ask = m.yes_bid_dollars.astype(float), m.yes_ask_dollars.astype(float)  # y, n: the result, or today's bid while the market is open
    return m.assign(fine=m.price_level_structure != "linear_cent", y=m.value.fillna(bid), n=(1 - m.value).fillna(1 - ask))


def kind_of(series: str, category: str) -> str:
    if series == "KXRT" or any(x in series for x in ("HORMUZ", "SUEZ", "PANAMA", "BABELMANDEB")):
        return "film scores" if series == "KXRT" else "ship traffic"
    names = {"crypto": "Crypto", "finance": "Financials Commodities", "economics": "Economics", "entertainment": "Entertainment", "politics": "Elections Politics", "sports": "Sports", "climate": "Climate and Weather"}
    return next((k for k, v in names.items() if category and category in v), "science, companies, rest")


def ticks(price: np.ndarray, fine: np.ndarray) -> np.ndarray:
    """Steps from 0 to a price: whole cents, or tenths of a cent below 10c and above 90c where the market has them."""
    m = np.round(np.asarray(price, float) * 1000)
    return np.where(fine, np.where(m <= 100, m, np.where(m <= 900, 100 + (m - 100) // 10, m - 720)), m // 10).astype(int)


def dollars(tick: np.ndarray, fine: np.ndarray) -> np.ndarray:
    t = np.asarray(tick, float)
    return np.where(fine, np.where(t <= 100, t / 1000, np.where(t <= 180, 0.1 + (t - 100) / 100, (t + 720) / 1000)), t / 100)


def share(at: np.ndarray, size: np.ndarray, own: np.ndarray, q: float) -> dict[str, np.ndarray]:
    """Kalshi's formula for one side of many books: at, size = ticks and contracts per level, best first; own = tick of our q."""
    has, add = own >= 0, np.where(own >= 0, q, 0.0)
    level_total = np.cumsum(size, 1) + add[:, None] * (at <= own[:, None])
    own_total = (size * (at >= own[:, None])).sum(1) + add

    def first(need: float) -> np.ndarray:  # best price at which the running total reaches a size
        return np.maximum(np.where((size > 0) & (level_total >= need), at, -999).max(1), np.where(has & (own_total >= need), own, -999))

    reference, last = first(TARGET / 5), first(TARGET)
    deep = last > -999
    weight = np.where(has & deep & (own >= last), DISCOUNT ** np.clip(reference - own, 0, 60).astype(float), 0.0)
    others = (size * DISCOUNT ** np.clip(reference[:, None] - at, 0, 60).astype(float) * (at >= last[:, None])).sum(1) * deep
    return {"share": weight * q / np.maximum(weight * q + others, 1e-9), "others": others, "weight": weight, "deep": deep, "reference": reference}


def snapshots(info: pd.DataFrame) -> pd.DataFrame:
    """One row per recorded book and side: price, gap, others' score, and the share of every way of quoting and size.

    x0 is Kalshi's formula with our order added and nobody moving: 1,000 contracts at the best price push everybody below
    out of the count.  Bots will not stand still for that, so in x1 the others keep the score they had before we came; in x2
    and x5 it is two or five times as large; in "copy" a rival adds 2,500 contracts at our price.
    """
    out = []
    lists = pd.concat([pd.read_parquet(f) for f in (DATA / "books").glob("programmes-*.parquet")]).drop_duplicates()
    for path in sorted((DATA / "books").glob("books-*.parquet")):
        b = pd.read_parquet(path).astype({"ticker": str, "side": str})
        names = b.ticker.unique()
        b = pd.concat([b, pd.DataFrame({"ticker": np.repeat(names, 2), "side": np.tile(["y", "n"], len(names)), "price": 0.0, "size": 0.0, "at": b["at"].min()})])
        b = b.assign(key=b.ticker + "|" + b.side).sort_values(["key", "price"], ascending=[True, False])
        code, keys = pd.factorize(b.key)
        start = np.r_[0, np.flatnonzero(np.diff(code)) + 1]
        level = np.arange(len(b)) - np.repeat(start, np.diff(np.r_[start, len(b)]))
        key = pd.Series(keys).str.split("|", expand=True)
        known, seen = key[0].map(info.fine), key[0].isin(set(b.ticker[np.abs(b.price * 100 - (b.price * 100).round()) > 1e-6]))
        fine = np.where(known.notna(), known.eq(True), seen)  # the tick size belongs to the market, not to the series
        at, size, k = np.full((len(keys), DEEP), -999), np.zeros((len(keys), DEEP)), level < DEEP
        at[code[k], level[k]], size[code[k], level[k]] = ticks(b.price.to_numpy()[k], fine[code[k]]), b["size"].to_numpy()[k]
        alone, best = share(at, size, np.full(len(at), -1), 0), at[:, 0]
        d = pd.DataFrame({"ticker": key[0], "side": key[1], "at": b["at"].min(), "fine": fine, "price": dollars(best, fine), "others": alone["others"], "deep": alone["deep"], "below": np.where(alone["deep"], best - alone["reference"], np.nan)})
        other = d.set_index(["ticker", "side"]).reindex(pd.MultiIndex.from_arrays([d.ticker, d.side.map({"y": "n", "n": "y"})]))
        d["price_other"], d["deep_other"], offer = other.price.to_numpy(), other.deep.to_numpy(), ticks(1 - other.price.to_numpy(), fine)
        d["gap"] = offer - best
        for style, own in {**{s: best - below for s, below in STYLES.items()}, "reference": np.maximum(alone["reference"], 1)}.items():
            own = np.where((own >= 1) & (own < offer), own, -1)
            d[f"{style} pays"], d[f"{style} queue"] = np.where(own > 0, dollars(own, fine), np.nan), (size * (at == own[:, None])).sum(1)
            for q in SIZES:
                still = share(at, size, own, q)
                pull, base = still["weight"] * q, np.maximum(alone["others"], still["others"])
                for name, m, more in (("x0", 0, 0), ("x1", 1, 0), ("x2", 2, 0), ("x5", 5, 0), ("copy", 1, COPYCAT)):
                    room = share(at, size * m, own, q)["weight"] > 0 if m > 1 else True
                    d[f"{style} {q} {name}"] = (np.minimum(still["share"], pull / np.maximum(pull + m * base + more, 1e-9)) * room).astype("float32")
        out.append(d)
    lists["rate"] = lists.usd / ((lists.off - lists.on) / DAY)
    d = pd.concat(out, ignore_index=True).merge(lists.sort_values("rate").drop_duplicates("ticker", keep="last")[["ticker", "event", "series", "rate", "on", "off"]], on="ticker")
    d = d.assign(at=pd.to_datetime(d["at"], unit="s", utc=True), cell=np.digitize(d.price, PRICES) * len(GAP_NAMES) + np.digitize(d.gap, GAPS))
    d = d.assign(kind=d.series.map(info.drop_duplicates("series").set_index("series").kind).fillna(kind_of("", "")), left=(d.ticker.map(info.planned) - d["at"]) / DAY)
    return grouped(d)


def fills(minute: np.ndarray, contracts: np.ndarray, q: float, wait: int) -> list[tuple[int, float]]:
    """Walk through the minutes in which contracts were on offer to us; what is filled comes back after `wait` minutes."""
    out: list[tuple[int, float]] = []
    for t, x in zip(minute, contracts):
        open_now = sum(y for s, y in out if t < s + wait)
        if (y := min(x, q - open_now)) > 1e-9:
            out.append((int(t), float(y)))
    return out


def mood(m: dict[str, np.ndarray]) -> np.ndarray:
    """Before each hour: 3 = this side was empty within a day; 2 = no sale at or below the best bid for 48 hours; 1 = a sale; 0 = not known."""
    t, before = np.arange(len(m["bid"])), np.r_[0, m["bid"][:-1]]
    sold = np.r_[0, np.cumsum((before > 0) & (np.minimum(m["ask_low"], m["low"]) <= before + 1e-9))]
    empty = np.r_[0, np.cumsum(m["bid"] <= 0)]
    calm, fresh = sold[t] == sold[np.maximum(t - CALM, 0)], empty[t] > empty[np.maximum(t - FRESH, 0)]
    return np.where(t < CALM, 0, np.where(fresh, 3, np.where(calm, 2, 1)))


def one_side(m: dict[str, np.ndarray], active: np.ndarray, over: np.ndarray, fine: bool, final: float, queue_share, step: int, follow: bool, styles, sizes) -> list[dict]:
    """All ways of quoting on one side of one market-day, split by mood, price and gap when the order was placed; m = its prices."""
    rows, n, wait, size = [], len(m["bid"]), WAIT // step, CELLS * len(MOODS)
    bid, ask, low, high, mean, volume = (m[k] for k in ("bid", "ask", "low", "high", "mean", "volume"))
    mid, later = np.where(over, final, (bid + ask) / 2), np.minimum(np.arange(n) + wait, n - 1)
    out_now = np.where(over, final, bid - c.taker_fee(np.clip(bid, 0, 1)))  # what is left when the position is sold at once
    best, offer = ticks(bid, np.full(n, fine)), ticks(ask, np.full(n, fine))
    cell = np.r_[0, (np.digitize(bid, PRICES) * 3 + np.digitize(offer - best, GAPS))[:-1]] + CELLS * (mood(m) if step == 60 else 0)
    for style in styles:
        below = STYLES[style]
        own = np.r_[0, (best - below)[:-1]]  # set from the quotes at the end of the minute before
        on = active & np.r_[False, ((bid > 0) & (ask < 1) & (offer - best >= (2 if style == "better" else 1)))[:-1]] & (own >= 1)
        p, minutes = dollars(own, np.full(n, fine)), np.bincount(cell[on], minlength=size)
        near_low = np.where(high > low + 1e-9, (high - mean) / np.maximum(high - low, 1e-9), 1.0) * volume  # traded near the low
        under = np.where(low < p - 1e-9, np.where(high < p - 1e-9, volume, near_low), 0.0)
        exact = np.where(np.abs(low - p) < 1e-9, near_low, np.where((under > 0) & (np.abs(high - p) < 1e-9), volume - near_low, 0.0))
        crossed, middle = m["ask_low"] <= p + 1e-9, np.r_[0, mid[:-1]]
        risen = follow & ~crossed & (volume > 0) & (low > p + 1e-9) & (low < middle)  # sold into a bid that rose since the order was set
        i, live = np.flatnonzero(on & (crossed | risen | (under > 0) | (exact > 0))), np.r_[0, np.cumsum(on)]
        for q in sizes:
            line = {"last": 0.0, "first": 1.0} if style == "better" else {"last": 0.0, "fair": queue_share(style, q), "first": 1.0}
            for place, part in line.items():
                offered = np.where(crossed[i], q, np.minimum(q, np.where(risen[i], volume[i], under[i] + part * exact[i])))
                sums = {"minutes": minutes, "paid": np.bincount(cell[on], p[on], minlength=size)}
                for name, pause, value in (("hour", wait, mid[later]), ("exit", wait, out_now[later]), ("end", 10**6, np.full(n, final))):
                    f = fills(i, offered, q, pause)
                    t, y = (np.array(x) for x in zip(*f)) if f else (np.zeros(0, int), np.zeros(0))
                    off = y / q * (live[np.minimum(t + pause, n)] - live[t + 1]) if f else y
                    sums |= {f"{name}_{k}": np.bincount(cell[t], v, minlength=size) for k, v in (("loss", y * (np.where(risen, low, p)[t] - value[t])), ("filled", y), ("off", off))}
                rows += [{"style": style, "q": q, "place": place, "cell": k % CELLS, "mood": MOODS[k // CELLS], **{a: float(v[k]) for a, v in sums.items()}} for k in np.flatnonzero(minutes)]
    return rows


def simulate(name: str, sample: pd.DataFrame, info: pd.DataFrame, queue_share, step: int = 1, leave=None, follow: bool = False, styles=STYLES, sizes=SIZES) -> pd.DataFrame:
    """One row per market-day, side, way of quoting, size, place in the line, mood and cell; leave(minutes) = when we are out;
    follow = also count sales into a best bid that rose within the hour, as a bot meets them that follows it every minute."""
    d = pd.concat([pd.read_parquet(f).assign(file=f.stem) for f in sorted((DATA / f"{name}-{'minutes' if step == 1 else 'hours'}").glob("*.parquet"))])
    looked_up, out = {(f, t): g for (f, t), g in d.groupby(["file", "ticker"])}, []
    where = {(t, f[:6]): f for f, t in looked_up}
    for u in sample.itertuples():
        g = looked_up.get((where.get((u.ticker, f"{u.start:%m%d%H}")), u.ticker))
        if g is None or u.ticker not in info.index:
            continue
        i, n = ((g.ts - int(u.start.timestamp())) // (60 * step)).to_numpy(), int((u.end - u.start).total_seconds() // (60 * step)) + 1
        g, i = g[(i >= 0) & (i < n)], i[(i >= 0) & (i < n)]
        full = {k: x.to_numpy() for k, x in g.set_index(i).drop(columns=["file", "ticker"]).reindex(range(n)).items()}
        bid, ask = (pd.Series(full[k]).ffill().fillna(blank).to_numpy() for k, blank in (("bid_close", 0.0), ("ask_close", 1.0)))
        about, minute, volume = info.loc[u.ticker], u.start + pd.to_timedelta(step * np.arange(n), unit="min"), np.nan_to_num(full["volume"])
        active, over = (minute > max(u.on, about.opens)) & (minute <= min(u.off, about.closes)), minute > about.closes
        active &= ~leave(minute) if leave else True
        low, high, mean = (np.where(volume > 0, full[k], np.nan) for k in ("px_low", "px_high", "px_mean"))
        ask_low, bid_high = np.where(np.isfinite(full["ask_low"]), full["ask_low"], ask), np.where(np.isfinite(full["bid_high"]), full["bid_high"], bid)
        yes = {"bid": bid, "ask": ask, "ask_low": ask_low, "low": low, "high": high, "mean": mean}
        no = {"bid": 1 - ask, "ask": 1 - bid, "ask_low": 1 - bid_high, "low": 1 - high, "high": 1 - low, "mean": 1 - mean}
        for side, m, value in (("y", yes, about.y if np.isfinite(about.y) else bid[-1]), ("n", no, about.n if np.isfinite(about.n) else 1 - ask[-1])):
            m = {k: np.nan_to_num(v, nan=9.0) for k, v in m.items()} | {"volume": volume}  # 9 dollars: nothing traded
            rows = one_side(m, active, over, bool(about.fine), value, lambda style, q, k=about.kind: queue_share(k, style, q), step, follow, styles, sizes) if active.any() else []
            out += [{"day": u.day, "ticker": u.ticker, "side": side, **x} for x in rows]
    return pd.DataFrame(out)


def ratio(x: pd.DataFrame, top: str, bottom: str) -> tuple[float, float]:
    """Weighted ratio and its 95% margin: events, days or series count as one observation, whichever gives the widest."""
    a, b = (x.w * x[top]).sum(), (x.w * x[bottom]).sum()
    rest = x.w * (x[top] - a / b * x[bottom])
    units = [rest.groupby(x[key]).sum() for key in ("event", "day", "series")]
    return a / b, 1.96 / b * max(np.sqrt((t**2).sum() * len(t) / max(len(t) - 1, 1)) for t in units)


def losses(name: str, late: bool | None, step: int, info: pd.DataFrame, books: pd.DataFrame, tag: str = "", **options) -> pd.DataFrame:
    """Simulated fills of one list of market-days (late: only that part) with what is known about each; kept on disk."""
    path, s = DATA / f"fills-{name}-{ {None: 'all', False: 'choosing', True: 'untouched'}[late]}{tag}.parquet", pd.read_parquet(DATA / f"{name}.parquet")[lambda x: x.w > 0 if late is None else x.untouched == late]
    if not path.exists():
        queue = {(k, style, q): float((q / (q + g[f"{style} queue"])).mean()) for k, g in books[books.deep].groupby("kind") for style in STYLES for q in SIZES}
        simulate(name, s, info, lambda kind, style, q: queue[kind, style, q], step, **options).to_parquet(path)
    x = pd.read_parquet(path).merge(s[["day", "ticker", "event", "series", "rate", "w"]], on=["day", "ticker"])
    x = x.assign(kind=x.ticker.map(info.kind), left=(x.ticker.map(info.planned) - x.day) / DAY, money=x.paid * x.q * step / 1440, days=x.minutes * step / 1440)
    return grouped(x)


def grouped(x: pd.DataFrame) -> pd.DataFrame:
    """Names for the groups of the plan: price, gap, size of the pool, days left to the planned close."""
    price, gap = (pd.Categorical.from_codes(k, names) for k, names in ((x.cell // len(GAP_NAMES), PRICE_NAMES), (x.cell % len(GAP_NAMES), GAP_NAMES)))
    return x.assign(price_group=price, band=pd.cut(price.codes, [-1, 2, 5, 6], labels=["up to 10c", "10-90c", "above 90c"]), gap_group=gap, layer=layer_of(x.rate), time=pd.cut(x.left, LEFT, labels=LEFT_NAMES, right=False))


def table(x: pd.DataFrame, by: list[str]) -> str:
    """Per cent of the waiting money a day: rewards under each reaction, and losses by three values of a fill with 95% margins."""
    rows = {}
    for key, g in x.groupby(by, observed=True):
        rows[key] = {"sides": len(g), "events": g.event.nunique(), "days": g.day.nunique(), "$ a side": (g.w * g.money).sum() / (g.w * g.days).sum(), "fills a day": (g.w * g.end_filled / g.q).sum() / (g.w * g.days).sum()}
        for k in ("hour", "exit", "end"):
            loss, margin = ratio(g, f"{k}_loss", "money")
            rows[key] |= {k: 100 * loss, f"{k} +-": 100 * margin}
        rows[key] |= {k: 100 * (g.w * g[k]).sum() / (g.w * g.money).sum() for k in REACTIONS if k in g}
    return pd.DataFrame(rows).T.round(3).to_string()


def rewarded(x: pd.DataFrame, books: pd.DataFrame, step: int = 1) -> pd.DataFrame:
    """Adds what the orders would have earned: the average share in the recorded books of the same kind, pool, price and gap."""
    out, columns = [], list(REACTIONS)
    for (style, q), g in x.groupby(["style", "q"]):
        b, part = books.assign(**{k: books[f"{style} {q} {k}"] * books.deep_other for k in REACTIONS}), pd.DataFrame(np.nan, g.index, columns)
        for keys, least in ((["kind", "layer", "cell"], 20), (["layer", "cell"], 20), (["cell"], 1)):
            t = b.groupby(keys)
            mean = t[columns].mean()[t.ticker.nunique() >= least].reset_index()
            part = part.fillna(g[keys].merge(mean, on=keys, how="left")[columns].set_index(g.index))
        out.append(g.join(part.fillna(0).mul(g.rate / 2 * (g.minutes - g.hour_off) * step / 1440, axis=0)))
    return pd.concat(out)


def report_books(_: pd.DataFrame, d: pd.DataFrame) -> None:
    n, on = d["at"].nunique(), d.deep_other
    rows = {(s, q): {"$ needed": q * d[f"{s} pays"][on].sum() / n, **{k: (d[f"{s} {q} {k}"] * d.rate / 2)[on].sum() / n for k in REACTIONS}} for s in (*STYLES, "reference") for q in SIZES}
    print(n, "books,", len(d) // n // 2, "markets; $ a day if we waited on every side\n", pd.DataFrame(rows).T.round(0).to_string())
    print("both sides deep", (d.deep & d.deep_other).mean().round(3), "| ticks from the best bid to the reference price", d.below.value_counts(normalize=True).head(4).round(3).to_dict())
    print("the others' score", d[d.deep].groupby("price_group", observed=True).others.quantile([0.1, 0.5, 0.9]).unstack().round(0).to_string(), sep="\n")


def report_weeks(late: bool, info: pd.DataFrame, books: pd.DataFrame) -> None:
    x = rewarded(losses("sample", late, 1, info, books), books)
    x = x[x.place == np.where(x["style"] == "better", "first", "fair")]
    usual, h = x[(x["style"] == "best") & (x.q == 300)], rewarded(losses("windows", late, 60, info, books, styles=("best", "one under"), sizes=(1000,)), books, 60)
    h = h[(h["style"] == "best") & (h.place == "first")]
    parts = [("every way of quoting", x, ["style", "q"]), *[("300 contracts at the best bid", usual, [by]) for by in ("kind", "layer", "price_group")]]
    for title, what, by in [*parts, ("hourly quotes, 1,000 contracts", h, ["price_group"]), ("the frozen rule", h[(h.left >= 90) & (h.mood == "quiet")], ["band"]), ("the corner", corner(h), ["price_group"])]:
        print(f"\n{title}\n{table(what, by)}")


def corner(x: pd.DataFrame) -> pd.DataFrame:
    """Cheap, far, quiet, wide: found after the frozen rule had failed and with all weeks open, so only new data can confirm it."""
    return x[(x["style"] == "best") & (x.place == "first") & (x.band == "up to 10c") & (x.left >= 90) & (x.mood == "quiet") & (x.gap_group == "4+")]


def chosen(books: pd.DataFrame, k: int = 0, money: float = 1e9) -> pd.DataFrame:
    """Sides of the corner (quiet or not) that promise 1% of their cost a day in book k even with a copycat, best payers first
    until the money is used, and what they pay in every later book while they stay in the corner."""
    b = books[(books.band == "up to 10c") & (books.left >= 90) & (books.gap_group == "4+")]
    b = b.assign(book=b["at"].rank(method="dense").astype(int) - 1, cost=1000 * b["best pays"], **{r: b[f"best 1000 {r}"] * b.rate / 2 * b.deep_other for r in REACTIONS}).assign(promise=lambda x: x["copy"] / x.cost)
    first = b[(b.book == k) & (b.promise >= 0.01)].sort_values("promise", ascending=False)
    return b[b.book > k].merge(first[first.cost.cumsum() <= money][["ticker", "side"]], on=["ticker", "side"])


def report_corner(info: pd.DataFrame, books: pd.DataFrame) -> None:
    """The corner for a bot that follows the best bid: where it was found, on far markets never looked at, and on the sides that pay now."""
    rule = {"follow": True, "styles": ("best",), "sizes": (1000,)}
    lists = {"to 10 December": ("windows", False), "14 to 25 December": ("windows", True), "never looked at": ("fresh", None)}
    x = pd.concat([corner(rewarded(losses(*which, 60, info, books, "-follow", **rule), books, 60)).assign(sample=title) for title, which in lists.items()], ignore_index=True)
    print(table(x, ["sample"]), "\n", table(x, ["band"]), "\n", table(x, ["price_group"]))
    pay, amounts = chosen(books).groupby(["ticker", "side", "event", "series"])[list(REACTIONS)].mean().reset_index(), ["cost", *REACTIONS]
    own = corner(losses("paying", None, 60, info, books, "-follow", **rule)).merge(pay, on=["ticker", "side", "event", "series"])
    own = own.assign(**{k: own[k] * own.days for k in REACTIONS}, half=np.where(own.day < "2026-12-08", "to 7 Dec", "8 to 27 Dec"), cost=own.money, gone=own.paid / own.minutes * own.exit_filled)
    print("sides that pay now, their own past\n", table(own, ["band"]), "\n", table(own, ["half"]), "\n", table(own, ["price_group"]))
    day = own.groupby("day")[["exit_loss", "gone", *amounts]].sum()
    for k in ("x1", "copy", "x5"):
        net, worst = day[k] - day.exit_loss, day[k] - day.gone
        print(f"{k}: ${day.cost.mean():.0f} waiting; reward {day[k].mean():.1f}, loss {day.exit_loss.mean():.1f}, left {net.mean():.1f} +- {1.96 * net.sem():.1f} a day; worst 7 days {net.rolling(7).sum().min():.0f}; if nobody buys back {worst.mean():.1f}, worst 7 days {worst.rolling(7).sum().min():.0f}")
    for account in (1000, 5000, 25000):  # chosen again every hour; 70% of the money waits, the rest is for filled orders
        hours = [x[x.book <= k + 12].groupby("book")[amounts].sum() for k in range(0, books["at"].nunique() - 1, 12) if len(x := chosen(books, k, 0.7 * account))]
        print(f"an account of ${account} on the night of the recording, $ a day:", pd.concat(hours).mean().round(1).to_dict())


def report_bitcoin(info: pd.DataFrame, books: pd.DataFrame) -> None:
    """Out of the book in every minute in which Bitcoin moves by a given step: the best that leaving within a second can do."""
    step, out = pd.read_parquet(c.DATA / "spot/bitstamp_btcusd_1m.parquet").set_index("ts").close.pct_change().abs(), []
    for move in (9.0, 0.002, 0.001, 0.0005):  # 9.0: never leaves
        for late in (False, True):
            x = losses("bitcoin", late, 1, info, books, f"-{move}", leave=lambda t, m=move: (step >= m).reindex(t - pd.Timedelta(minutes=1)).fillna(False).to_numpy(bool), styles=("best", "one under"), sizes=(300,))
            out.append(rewarded(x[x.place == "fair"].assign(leaves_at=move, part="untouched" if late else "choosing"), books))
    print(table(pd.concat(out, ignore_index=True), ["part", "style", "leaves_at"]))


def write_lists(info: pd.DataFrame, books: pd.DataFrame) -> None:
    """Far-dated markets that no list contained before (the report's list, drawn once, also left out 1,461 markets that had
    been looked at by hand), and the sides that pay now, with their quotes since 17 November."""
    sample, windows, f = (pd.read_parquet(DATA / f"{name}.parquet") for name in ("sample", "windows", "frame"))
    if not (DATA / "fresh.parquet").exists():
        f = f[(f.ticker.map(info.planned) - f.day >= 94 * DAY) & ~f.ticker.isin(sample.ticker)].assign(known=1.0)
        draw_windows(f, 200, 17, set(zip(windows.ticker, windows.start))).to_parquet(DATA / "fresh.parquet")
    first, last = pd.Timestamp("2026-11-17T03:00Z"), pd.Timestamp("2026-12-28T03:00Z")
    days = pd.DataFrame({"day": pd.date_range(first, last - DAY, freq="D")}).assign(on=lambda x: x.day, off=lambda x: x.day + DAY, start=first, end=last, rate=0.0, w=1.0)
    chosen(books).drop_duplicates("ticker")[["ticker", "event", "series"]].merge(days, how="cross").to_parquet(DATA / "paying.parquet")


def main(what: str) -> None:
    if what == "draw":
        frame = market_days(pd.read_parquet(DATA / "programmes.parquet"))
        sample, layer = draw(frame), layer_of(frame.rate)
        chance = np.clip(frame.hours * [LAYERS[a][int(b)] for a, b in zip(layer, frame.untouched)] / frame.groupby(["day", layer]).hours.transform("sum"), 0, 1 - 1e-9)
        known = 1 - np.exp(np.log(1 - chance).groupby(frame.event).sum())  # that one of the event's market-days was drawn
        seen_events = frame[frame.event.isin(set(sample.event))].assign(known=lambda x: x.event.map(known))
        for name, x in {"frame": frame, "sample": sample, "bitcoin": draw_bitcoin(frame), "windows": draw_windows(seen_events, 1200, SEED)}.items():
            x.to_parquet(DATA / f"{name}.parquet")
        return
    info, path = markets(), DATA / "shares.parquet"
    if what == "books" or not path.exists():
        snapshots(info).to_parquet(path)
    books = pd.read_parquet(path)
    if what in ("choosing", "untouched"):
        return report_weeks(what == "untouched", info, books)
    {"books": report_books, "lists": write_lists, "corner": report_corner, "bitcoin": report_bitcoin}[what](info, books)


if __name__ == "__main__":
    main(sys.argv[1])
