"""Parlays on Kalshi (series KXMVE...): what customers overpay, and what is left for a quoter.

A parlay has no open order book.  A customer asks for a price on a set of legs, makers answer in
private, and the best price wins.  A customer who takes YES buys a parlay: the maker receives the
price and locks 1 - price.  A customer who takes NO is nearly always selling back a parlay bought
earlier: the maker pays the price and locks only that.

Sample   ``research/fetch/exchange_sample.py``: every print in 1,500 random moments of a few
         seconds; 753 parlays drawn by print, 2,500 draws in proportion to dollars.  Weights undo
         both (1 / seconds covered, 1 / chance of being drawn) and then scale the drawn orders to
         the money in all 187,504 orders, by side, price and size: weighted sums are totals a day.
Fair     product of the legs' mid prices, from prints at least a second older than the parlay; a leg
         that had settled by then counts as 0 or 1.  Same-game parlays are shown apart.  Prices
         are stored to 0.1c, so nothing is said about parlays under 1c.  Leg prices were collected
         for parlays of up to 6 legs only.
Errors   95% margins.  Orders of one day, one moment or one game (the parlay's busiest one) count
         as one observation, whichever makes the margin widest.  "units" is their number.
Groups   fixed before looking: legs, price, money paid, half of the period, fee; two sides.  Made
         after the first results: before or during the games, money locked, 5-6 legs up to $500, leg age.

Usage: uv run --with pandas --with pyarrow --with scipy --with httpx python research/study/parlays.py
       (add --fetch-legs once to download how the legs themselves settled, about 25 requests)
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import sys
import threading

import httpx
import numpy as np
import pandas as pd
from scipy import stats as sps

import common as c

sys.path.insert(0, str(c.ROOT / "research/fetch"))
import exchange_sample as ex  # noqa: E402
import tapes  # noqa: E402

INSTANTS = 1500
FEE_START = pd.Timestamp("2026-08-20T09:01:00Z")  # no parlay paid a maker fee before this
HALF = pd.Timestamp("2026-09-23T00:00:00Z")
MAX_AGE = 300  # seconds since the slowest leg last traded, for the main tables
DELAYS = (0, 5, 15, 60)
PRICES = [0, 0.05, 0.1, 0.2, 0.35, 0.5, 1]
CAP = 0.05  # "capped" columns: a gap between price and fair value counts for at most 5 cents
LEG_RESULTS = ex.OUT / "leg_results/main.jsonl"
# Team sports, where Kalshi's expected end is three hours after the start (491 of 497 baseball legs).
TEAM = "MLB|NFL|NCAA|NBA|NHL|MLS|LIGA|EPL|UCL|UEL|UECL|UEFA|SERIEA|BUNDES|LIGUE|NPB|KBO|EFL|J2LEAGUE|CONCACAF|INTLFRIENDLY|CLUBF|DIMAYOR|ARGPREM|BELGIAN|SAUDI|EREDIVISIE"
CRYPTO = ("KXBTC", "KXETH", "KXSOL", "KXXRP", "KXDOGE", "KXBNB", "KXHYPE")
# InGame, 3 November 2026, since launch, as a share of stakes: lost before fees; lost on cash-outs after fees.
# Daily customer results "typically" between -5% and -25% of stakes, one winning day in 40: a spread of about 6%.
PUBLIC_LOSS, PUBLIC_CASH_OUTS, DAY_SD = 608.9 / 7100, 141.8 / 7100, 0.06


def lines(path) -> list[dict]:
    return [json.loads(x) for x in path.read_text().splitlines()] if path.exists() else []


def pays_maker_fee(ticker: pd.Series, time: pd.Series) -> pd.Series:
    """Whether the maker of a parlay print paid a fee.  The football-only series never had one."""
    return (time >= FEE_START) & ~ticker.str.startswith("KXMVECROSSCATEGORY0")


def load_orders() -> tuple[pd.DataFrame, pd.Series]:
    """One row per order (same market, instant and side), and the chance each market was drawn."""
    f = ex.load_slices()
    f = f[f["series"] == "KXMVE (parlays)"].reset_index(drop=True)
    f["value"] = f["yes_mills"] / 1000 * f["count"]
    paid = np.where(f["taker_yes"], f["value"], f["count"] - f["value"])
    shuffled = pd.Series(f["ticker"].to_numpy()[np.random.default_rng(ex.SEED + 1).permutation(len(f))]).drop_duplicates()
    draws = shuffled.index[len(lines(ex.OUT / "results/parlays.jsonl")) - 1] + 1
    t = pd.DataFrame({"ticker": f["ticker"], "prints": 1, "paid": paid}).groupby("ticker").sum()
    drawn = 1 - (1 - t["prints"] / len(f)) ** draws * (1 - t["paid"] / paid.sum()) ** 2500
    o = f.groupby(["ticker", "time", "taker_yes", "at"], as_index=False).agg(n=("count", "sum"), value=("value", "sum"))
    span = {e["at"]: e["seconds"] for e in lines(ex.OUT / "slices/ledger.jsonl")}
    o["w"] = 86400 / (INSTANTS * o["at"].map(span))
    o["price"], o["day"] = (o["value"] / o["n"]).round(6), o["time"].dt.floor("D")
    o["lock"] = np.where(o["taker_yes"], o["n"] - o["value"], o["value"])
    return o, drawn


def leg_price(prints: list, delay: float) -> tuple[float, float]:
    """(mid, age) of a leg from prints at least ``delay`` seconds old: (age, price, taker bought), newest first."""
    seen = [p for p in prints if p[0] >= delay]
    if not seen:
        return np.nan, np.nan
    ask, bid = next((p for p in seen if p[2]), None), next((p for p in seen if not p[2]), None)
    age, last, bought = seen[0]
    if ask and bid and abs(ask[0] - bid[0]) < 60:
        return (ask[1] + bid[1]) / 2, age
    return last + (-0.005 if bought else 0.005), age  # one side only: undo half a cent of spread


def load_legs(picks: dict) -> pd.DataFrame:
    """One row per leg: price of the *picked* side just before the parlay traded, in several versions."""
    rows, ended = [], {m["ticker"]: (pd.Timestamp(m["close"]).timestamp(), float(m["result"] == "yes")) for m in lines(LEG_RESULTS) if m.get("close") and m["result"] in ("yes", "no")}
    for x in lines(ex.OUT / "legs/legs.jsonl"):
        side, game = picks[x["parlay"], x["leg"]]
        p = [(x["at"] - dt.datetime.fromisoformat(t).timestamp(), mills / 1000, bought) for t, mills, _, bought in x["prints"]]
        r = {"parlay": x["parlay"], "leg": x["leg"], "at": x["at"], "side": side, "game": game, "age": leg_price(p, 0)[1]}
        last, undo = (p[0][1], -0.005 if p[0][2] else 0.005) if p else (np.nan, 0)
        quotes = {f"q{d}": leg_price(p, d)[0] for d in DELAYS} | {"last": last, "bounce": last + undo}
        closed, paid = ended.get(x["leg"], (np.inf, np.nan))
        for k, v in quotes.items():
            v = min(max(v, 0.0005), 0.9995) if v == v else v
            v = paid if v == v and closed <= x["at"] - (int(k[1:]) if k[0] == "q" else 0) else v  # this leg had already settled
            r[k] = v if side == "yes" else 1 - v
        rows.append(r)
    return pd.DataFrame(rows)


def load() -> tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame]:
    """All orders; the sampled orders with fair value, fee, locked money and result; the legs."""
    o, drawn = load_orders()
    r = pd.DataFrame([x for t in ("parlays", "parlays_dollars") for x in lines(ex.OUT / f"results/{t}.jsonl")]).drop_duplicates("ticker")
    # a game is its date and teams, whatever the series; only some series add "-1" (first set) or "G2" (second game of the day)
    r["mve_selected_legs"] = r["mve_selected_legs"].map(lambda m: [x | {"game": re.sub(r"(-\d+|G\d)$", "", x["event_ticker"].split("-", 1)[-1])} for x in m or []])
    legs = load_legs({(t, x["market_ticker"]): (x["side"], x["game"]) for t, m in zip(r["ticker"], r["mve_selected_legs"]) for x in m})
    r["legs"], r["games"] = r["mve_selected_legs"].map(len), r["mve_selected_legs"].map(lambda m: len({x["game"] for x in m}))
    r["type"] = np.where(r["legs"] > 6, "7 or more legs", np.where(r["games"] < r["legs"], "same game, 2-6 legs", "different games, 2-6 legs"))
    r["crypto"] = r["mve_selected_legs"].map(lambda m: bool(m) and all(x["market_ticker"].startswith(CRYPTO) for x in m))
    g = legs.groupby("parlay")
    fair = pd.DataFrame({f"f_{k}": g[k].prod(min_count=1).where(g[k].count() == g.size()) for k in [f"q{d}" for d in DELAYS] + ["last", "bounce"]})
    fair["age"] = g["age"].max()
    ends = pd.DataFrame(lines(LEG_RESULTS), columns=["ticker", "occ"]).drop_duplicates("ticker").set_index("ticker")["occ"]
    ends = pd.to_datetime(ends[ends.index.str.contains(TEAM)], utc=True, format="ISO8601").map(lambda t: t.timestamp())
    since = (legs["at"] - legs["leg"].map(ends) + 3 * 3600).groupby(legs["parlay"])
    fair["phase"] = np.where(since.max() >= 0, "a game in play", np.where(since.count() == since.size(), "no game started", "not known (tennis and others)"))
    busy = legs["game"].map(legs.drop_duplicates(["parlay", "game"])["game"].value_counts())
    fair["game"] = legs.assign(busy=busy).sort_values("busy").drop_duplicates("parlay", keep="last").set_index("parlay")["game"]
    r = r.merge(fair, left_on="ticker", right_index=True, how="left").drop(columns="mve_selected_legs")
    d = o[o["at"] == o.groupby("ticker")["at"].transform("min")].merge(r, on="ticker")  # leg prices are timed to the first moment
    d["w"] /= d["ticker"].map(drawn)
    d["game"], d["won"] = d["game"].fillna(d["ticker"]), np.where(d["result"] == "yes", 1.0, np.where(d["result"] == "no", 0.0, np.nan))
    d["hours"] = (pd.to_datetime(d["close_time"], utc=True, format="ISO8601") - d["time"]).dt.total_seconds() / 3600
    d["pays"] = pays_maker_fee(d["ticker"], d["time"])
    d["fee"], d["lock1"] = np.where(d["pays"], 0.035 * d["price"] * (1 - d["price"]), 0.0), np.where(d["taker_yes"], 1 - d["price"], d["price"])
    cells = [t["taker_yes"].astype(str) + pd.cut(t["price"], PRICES).astype(str) + pd.cut(t["lock"], [0, 50, 500, np.inf]).astype(str) for t in (o, d)]
    full, seen = ((t["w"] * t["value"]).groupby(cell).sum() for t, cell in zip((o, d), cells))
    d["drawn_w"], d["w"] = d["w"], d["w"] * cells[1].map(full / seen)  # by chance the drawn orders held too few large sell-backs above 80c
    return o, value(d, "f_q0"), legs


def value(d: pd.DataFrame, fair: str) -> pd.DataFrame:
    """The maker's gain in dollars per contract against a fair value, before and after his fee."""
    gross = np.where(d["taker_yes"], d["price"] - d[fair], d[fair] - d["price"])
    return d.assign(fair=d[fair], gross=gross, net=gross - d["fee"])


def ratio(num: pd.Series, den: pd.Series, x: pd.DataFrame) -> tuple[float, float, int]:
    """sum(num) / sum(den), the widest cluster-robust standard error, and its number of clusters."""
    r, best = num.sum() / den.sum(), (0.0, 0)
    e = num - r * den
    for unit in ("day", "at", "game"):
        s = e.groupby(x[unit].to_numpy()).sum().to_numpy()
        best = max(best, (np.sqrt((s**2).sum() * len(s) / max(len(s) - 1, 1)) / abs(den.sum()), len(s)))
    return r, *best


def est(x: pd.DataFrame, gain: str, per: str, cap: float = 1.0) -> tuple[float, float, int]:
    """Average gain per contract of the average order, or per dollar of premium or of locked money."""
    g, size = x[gain].clip(-cap, cap), x["w"] if per == "order" else x["w"] * x["n"]
    return ratio(size * g, size * {"order": 1.0, "premium": x["price"], "locked": x["lock1"]}[per], x)


def show(r: tuple, digits: int = 2) -> str:
    return f"{100 * r[0]:+.{digits}f} ±{196 * r[1]:.{digits}f}"


def margin_row(name: str, x: pd.DataFrame) -> dict:
    a = est(x, "gross", "premium")
    return {
        "group": name, "orders": len(x), "units": a[2], "gross c, avg order": show(est(x, "gross", "order")), "net c, avg order": show(est(x, "net", "order")),
        "gross % of premium": show(a), "capped": show(est(x, "gross", "premium", CAP)), "median": f"{100 * np.median(x['gross'] / x['price']):+.1f}", "worse than fair": f"{100 * (x['gross'] > 0).mean():.0f}%",
        "net % of premium": show(est(x, "net", "premium")), "capped ": show(est(x, "net", "premium", CAP)), "net % of locked": show(est(x, "net", "locked")),
    }  # fmt: skip


def holm(z: list[tuple[float, float, int]]) -> np.ndarray:
    p = np.array([2 * sps.t.sf(abs(r) / max(se, 1e-12), max(k - 1, 1)) for r, se, k in z])
    order = np.argsort(p)
    adjusted = np.maximum.accumulate(p[order] * (len(p) - np.arange(len(p))))
    return np.minimum(adjusted, 1.0)[np.argsort(order)]


def table(rows: list[dict]) -> None:
    print(pd.DataFrame(rows).to_string(index=False), "\n")


def flow(o: pd.DataFrame, d: pd.DataFrame) -> None:
    print("== Money per day, whole flow ==")
    for yes, label in ((True, "customers buy"), (False, "customers sell back")):
        x = o[o["taker_yes"] == yes].assign(game=lambda y: y["ticker"])
        everything = o.assign(game=o["ticker"], v=np.where(o["taker_yes"] == yes, o["w"] * o["value"], 0.0))
        _, se, days = ratio(everything["v"], pd.Series(1.0, everything.index), everything)
        print(f"{label}: ${(x['w'] * x['value']).sum() / 1e6:.1f}M ±{1.96 * se * len(everything) / 1e6:.1f} ({days} units), {x['w'].sum():,.0f} orders, quoters lock ${(x['w'] * x['lock']).sum() / 1e6:,.0f}M")
        month, days_in = o["time"].dt.month, o.groupby(o["time"].dt.month)["day"].nunique()
        by_month = everything["v"].groupby(month).sum() / days_in * o["day"].nunique()
        print("   by month (8 = August), $M a day:", {k: round(v / 1e6, 1) for k, v in by_month.items()})
    rows = []
    for (yes, kind), x in d.groupby(["taker_yes", "type"]):
        y = x[x["won"].notna()].assign(gain=lambda z: np.where(z["taker_yes"], z["price"] - z["won"], z["won"] - z["price"]))
        h = x[x["hours"] > 0].sort_values("hours")
        wait = h["hours"].to_numpy()[np.searchsorted((h["w"] * h["lock"]).cumsum() / (h["w"] * h["lock"]).sum(), [0.5, 0.9])]
        rows.append({"side": "buy" if yes else "sell back", "type": kind, "parlays": x["ticker"].nunique(), "premium $M/day": round((x["w"] * x["value"]).sum() / 1e6, 1), "locked $M/day": round((x["w"] * x["lock"]).sum() / 1e6, 1), "hours locked, median / 90%": f"{wait[0]:.1f} / {wait[1]:.0f}", "maker's result at settlement, % of premium": show(est(y, "gain", "premium"), 0), "units": est(y, "gain", "premium")[2]})  # fmt: skip
    table(rows)


def choices(z: pd.DataFrame) -> None:
    print("== Different games, 2-6 legs: does the margin hang on how fair value is measured? ==")
    versions = (("mid, any age", 1e9, "f_q0", "w"), ("mid, every leg traded within an hour", 3600, "f_q0", "w"), ("mid, within 5 minutes  <- main", MAX_AGE, "f_q0", "w"), ("the same, sample as drawn", MAX_AGE, "f_q0", "drawn_w"), ("mid, within 1 minute", 60, "f_q0", "w"), ("last print less half a cent, 5 min", MAX_AGE, "f_bounce", "w"), ("last print as it is, 5 min", MAX_AGE, "f_last", "w"))
    table([margin_row(("buy: " if yes else "sell back: ") + name, value(z[(z["taker_yes"] == yes) & (z["age"] <= limit)].assign(w=lambda t: t[w]), fair)) for yes in (True, False) for name, limit, fair, w in versions])
    for yes, y in z[z["age"] <= MAX_AGE].groupby("taker_yes"):
        print("buy" if yes else "sell back", {f"{k}, {name}": show(ratio(w * y[k], v, y)) for k in ("gross", "net") for name, w, v in (("cents per average contract", y["w"] * y["n"], y["w"] * y["n"]), ("% of price, average order", y["w"] / y["price"], y["w"]))}, "\n")
    print("== The same by what one order locks (a small account cannot take the large ones) ==")
    sizes = [(yes, k, a, b, w) for yes in (True, False) for k, a, b, w in ((50, 0, 300, "w"), (500, 0, 300, "w"), (500, 0, 300, "drawn_w"), (500, 0, 3600, "w"), (500, 0, 15, "w"), (500, 15, 300, "w"), (2500, 0, 300, "w"))]
    table([margin_row(f"{'buy' if yes else 'sell back'}: up to ${k:,}, slowest leg {a} to {b} s old{', sample as drawn' if w == 'drawn_w' else ''}", z[(z["taker_yes"] == yes) & (z["lock"] <= k) & z["age"].between(a, b)].assign(w=lambda t: t[w])) for yes, k, a, b, w in sizes])
    print("== Only 5 and 6 legs, up to $500 (cut after the group table: this group survives there) ==")
    few = z[(z["legs"] > 4) & (z["lock"] <= 500) & (z["age"] <= MAX_AGE)]
    table([margin_row(f"{'buy' if yes else 'sell back'}: {when}", few[(few["taker_yes"] == yes) & k]) for yes in (True, False) for when, k in (("whole period", few["lock"] > 0), ("1 Aug to 22 Sep", few["time"] < HALF), ("23 Sep to 15 Nov", few["time"] >= HALF))])


def groups(z: pd.DataFrame) -> None:
    print("== The same margin by group (40 groups; * = differs from zero after Holm's correction) ==")
    z = z.assign(
        legs_=z["legs"].map({2: "2 legs", 3: "3 legs", 4: "4 legs", 5: "5-6 legs", 6: "5-6 legs"}),
        price_=pd.cut(z["price"], PRICES, labels=["1-5c", "5-10c", "10-20c", "20-35c", "35-50c", "50c and up"]),
        size_=pd.cut(z["value"], [0, 5, 25, 100, 500, 1e9], labels=["under $5", "$5-25", "$25-100", "$100-500", "over $500"]),
        half_=np.where(z["time"] < HALF, "1 Aug to 22 Sep", "23 Sep to 15 Nov"),
        fee_=np.where(z["pays"], "pays the maker fee", np.where(z["time"] < FEE_START, "before 20 Aug, no fee", "football only, no fee")),
    )
    rows, gross, net = [], [], []
    for yes in (True, False):
        for by in ("legs_", "price_", "size_", "half_", "fee_"):
            for name, x in z[z["taker_yes"] == yes].groupby(by, observed=True):
                rows.append(margin_row(("buy: " if yes else "sell back: ") + name, x))
                gross.append(est(x, "gross", "premium"))
                net.append(est(x, "net", "premium"))
    for r, a, b in zip(rows, holm(gross), holm(net)):
        r["gross % of premium"] += "*" if a < 0.05 else ""
        r["net % of premium"] += "*" if b < 0.05 else ""
    table(rows)


def settled(d: pd.DataFrame, legs: pd.DataFrame) -> None:
    print("== Fair value against what happened (different games, 2-6 legs, one row per parlay) ==")
    one, rows = d[(d["type"] == "different games, 2-6 legs") & d["fair"].notna() & d["won"].notna()].sort_values("time").drop_duplicates("ticker"), []
    for name, x in [("all", one), ("buy", one[one["taker_yes"]]), ("sell back", one[~one["taker_yes"]])] + [(f"{k} legs", g) for k, g in one.groupby("legs")] + [(f"fair {k}", g) for k, g in one.groupby(pd.cut(one["fair"], [0, 0.1, 0.2, 0.35, 0.5, 1]))]:
        r, se, k = ratio(x["won"] - x["fair"], pd.Series(1.0, x.index), x)
        b = c.logistic(np.column_stack([np.ones(len(x)), c.logit(x["fair"], 1e-6)]), x["won"].to_numpy(), x["day"].to_numpy())
        rows.append({"parlays": name, "n": len(x), "units": k, "won": int(x["won"].sum()), "expected at fair": round(x["fair"].sum(), 1), "expected at price": round(x["price"].sum(), 1), "won - fair, pp": show((r, se)), "slope (1 = right)": f"{b['beta'][1]:.2f} ±{1.96 * b['se'][1]:.2f}" if name in ("all", "buy", "sell back") else ""})  # fmt: skip
    table(rows)
    x = d[d["won"].notna() & d["taker_yes"]].sort_values("time").drop_duplicates("ticker")
    for kind, g in x.groupby("type"):
        r = ratio(g["won"], g["price"], g)
        print(f"customers buying, {kind}: {len(g)} parlays, {g['won'].sum():.0f} won, {g['price'].sum():.1f} expected at the price paid, won / expected {r[0]:.2f} ±{1.96 * r[1]:.2f} ({r[2]} units)")
    res = pd.DataFrame(lines(LEG_RESULTS))
    if len(res):
        m = legs.drop(columns="at").merge(res[res["result"].isin(["yes", "no"])].drop_duplicates("ticker"), left_on="leg", right_on="ticker").merge(d.drop_duplicates("ticker")[["ticker", "day", "at"]], left_on="parlay", right_on="ticker")
        m = m[(m["q0"] > 0) & (m["q0"] < 1)].drop_duplicates(["leg", "side"])
        m["win"] = (m["result"] == m["side"]).astype(float)
        r, se, k = ratio(m["win"] - m["q0"], pd.Series(1.0, m.index), m)
        fit = max((c.logistic(c.logit(m["q0"])[:, None], m["win"].to_numpy(), m[u].to_numpy()) for u in ("day", "game")), key=lambda b: b["se"][0])
        print(f"\nLegs on their own: {len(m):,} legs in {m['game'].nunique():,} games, priced {100 * m['q0'].mean():.1f}%, won {100 * m['win'].mean():.1f}%, gap {show((r, se))} pp, slope {fit['beta'][0]:.3f} ±{1.96 * fit['se'][0]:.3f}")
    print("If favourites win more often than priced (slope above 1), the seller's margin shrinks and the buyer-back's grows:")
    z = d[(d["type"] == "different games, 2-6 legs") & d["fair"].notna() & (d["price"] >= 0.01) & (d["age"] <= MAX_AGE)]
    for slope in (0.95, 1.0, 1.03, 1.04, 1.064):
        tilted = pd.Series(1 / (1 + np.exp(-slope * c.logit(legs["q0"])))).groupby(legs["parlay"]).prod()
        y = value(z.assign(tilted=z["ticker"].map(tilted)), "tilted")
        small, few = (y[(y["legs"] > k) & (y["lock"] <= 500)] for k in (0, 4))
        print(f"   slope {slope}: buy {show(est(y[y['taker_yes']], 'gross', 'premium'))}, sell back {show(est(y[~y['taker_yes']], 'gross', 'premium'))} % of premium; up to $500, after the fee: buy {show(est(small[small['taker_yes']], 'net', 'premium'))}, sell back {show(est(small[~small['taker_yes']], 'net', 'premium'))}; 5-6 legs of these: buy {show(est(few[few['taker_yes']], 'net', 'premium'))}, sell back {show(est(few[~few['taker_yes']], 'net', 'premium'))}")
    print()


def newcomer(z: pd.DataFrame) -> None:
    """He quotes fair +- (fee + wanted margin) from prices that are some seconds old, and wins when that beats the real price."""
    print("== Before or during the games ==")
    table([margin_row(("buy: " if yes else "sell back: ") + phase, x) for (yes, phase), x in z.groupby(["taker_yes", "phase"])])
    print("== A newcomer whose leg prices are some seconds old; nobody reacts to him; orders locking up to $500 ==")
    rows = []
    for yes in (True, False):
        for phase, want in (("all", 0.01), ("all", 0.04), ("no game started", 0.01), ("a game in play", 0.01)):
            for delay in DELAYS:
                f, sign = f"f_q{delay}", 1 if yes else -1
                x = z[(z["taker_yes"] == yes) & (z["lock"] <= 500) & z[f].notna() & ((phase == "all") | (z["phase"] == phase))]
                quote = x[f] + sign * (np.where(x["pays"], 0.035 * x[f] * (1 - x[f]), 0) + want * x[f])
                won = x.assign(real=x["price"], price=quote)[(sign * (x["price"] - quote) > 1e-9) & (quote > 0)]
                won = won.assign(lock1=np.where(yes, 1 - won["price"], won["price"]), fee=np.where(won["pays"], 0.035 * won["price"] * (1 - won["price"]), 0))
                won = value(won, "f_q0")
                if len(x) >= 30:
                    rows.append({"side": "buy" if yes else "sell back", "when": phase, "wants net": f"{100 * want:.0f}%", "prices older by": f"{delay} s", "fair value moved since": f"{100 * ((x['f_q0'] - x[f]).abs() / x['price']).mean():.1f}% of price", "orders": len(x), "wins": len(won), "units": est(won, "net", "premium")[2], "share of money won": f"{100 * (won['w'] * won['real'] * won['n']).sum() / (x['w'] * x['value']).sum():.0f}%", "keeps, % of premium": show(est(won, "net", "premium")), "keeps, % of locked": show(est(won, "net", "locked"))})  # fmt: skip
    table(rows)


def crypto(d: pd.DataFrame, legs: pd.DataFrame) -> None:
    """Coins only: all share one swing with correlation rho (official index averages: pairs at 0.60 to 0.87; pricing each pair so gives about the result of 0.8)."""
    y = d[d["taker_yes"]]
    r = ratio(y["w"] * y["value"] * y["crypto"], y["w"] * y["value"], y)
    x = y[y["crypto"] & y["f_q0"].notna() & (y["price"] >= 0.01)]
    print(f"== Crypto-only parlays: {show(r)}% of what buyers pay, {x['ticker'].nunique()} sampled; money in use at any moment ${(x['w'] * x['lock'] * x['hours']).sum() / 24:,.0f} ==")
    node, weight = np.polynomial.hermite_e.hermegauss(60)
    for rho in (0.7, 0.8, 0.9):
        fair = {}
        for t in x["ticker"].unique():
            p = np.ones_like(node)
            for q, side in legs.loc[legs["parlay"] == t, ["q0", "side"]].itertuples(index=False):
                sign = 1 if side == "yes" else -1  # a NO pick moves against the common swing
                p = p * sps.norm.cdf((sps.norm.ppf(q) + sign * np.sqrt(rho) * node) / np.sqrt(1 - rho))
            fair[t] = (p * weight).sum() / weight.sum()
        v = value(x.assign(joint=x["ticker"].map(fair)), "joint")
        one = v.drop_duplicates("ticker")
        print(f"   correlation {rho}: gross {show(est(v, 'gross', 'premium'))}% of premium ({est(v, 'gross', 'premium')[2]} units), net {show(est(v, 'net', 'premium'))}%, median {100 * np.median(v['gross'] / v['price']):+.0f}%; {one['won'].sum():.0f} of {len(one)} won, {one['joint'].sum():.1f} expected at fair, {one['price'].sum():.1f} at the price")
    s = d[(d["type"] == "same game, 2-6 legs") & (d["price"] >= 0.01) & (d["age"] <= 3600) & ~d["crypto"]].drop_duplicates(["ticker", "taker_yes"])
    print("Same-game sports parlays, median price / product of the legs:", {f"{k} legs": f"buy {g.loc[g['taker_yes'], 'price'].div(g['fair']).median():.2f}, sell back {g.loc[~g['taker_yes'], 'price'].div(g['fair']).median():.2f}" for k, g in s.groupby("legs")}, "\n")


def simulate(pool: pd.DataFrame, every: pd.DataFrame, capital: float, share: float, factor: float, most: float = 0.05, day_sd: float = DAY_SD, days: int = 30, paths: int = 2000) -> dict:
    """A month of a bot that wins ``share`` of the orders it can afford, at ``factor`` times the measured gross margin.

    One order may lock ``most`` of the starting capital, a day's orders the starting capital or what
    is left of it.  Money comes back the next day.  Orders are redrawn from ``pool``; ``every`` gives the
    number on offer.  A parlay wins with its price shifted by the margin (in log-odds: more in per cent
    for long shots, as measured), and all parlays of a day share one swing (favourites win together)
    that leaves each one's average chance unchanged.
    """
    rng, x = np.random.default_rng(7), pool[pool["lock"] <= most * capital]
    sign = 1 if x["taker_yes"].iloc[0] else -1
    price, n, lock, fee = (x[k].to_numpy(dtype=np.float32) for k in ("price", "n", "lock", "fee"))
    margin = est(pool[pool["lock"] <= max(500, most * capital)], "gross", "premium", CAP)[0]  # not from a handful of tiny orders
    contracts = x["w"].to_numpy() * n
    shift = factor * margin * (contracts * price).sum() / (contracts * price * (1 - price)).sum()
    z = sps.norm.ppf(1 / (1 + np.exp(sign * shift - c.logit(price)))).astype(np.float32)
    pull = day_sd * (contracts * price).sum() / (contracts * sps.norm.pdf(z)).sum()  # makes the money paid out swing by day_sd
    pick, offered = np.cumsum(x["w"] / x["w"].sum()).to_numpy(), share * every.loc[every["lock"] <= most * capital, "w"].sum()
    needed = 1.6 * capital / np.average(lock, weights=x["w"]) + 30  # more orders than this never fit
    size = int(min(offered + 4 * np.sqrt(offered) + 5, needed))
    equity, low, used, daily = np.full(paths, float(capital)), np.full(paths, float(capital)), [], []
    for _ in range(days):
        i = np.minimum(np.searchsorted(pick, rng.random((paths, size))), len(x) - 1)
        taken = (np.arange(size) < rng.poisson(offered, paths)[:, None]) & (np.cumsum(lock[i], axis=1) <= np.minimum(equity, capital)[:, None])
        wins = pull * rng.standard_normal((paths, 1)) + np.sqrt(1 - pull**2) * rng.standard_normal((paths, size)) < z[i]
        daily.append((taken * n[i] * (sign * (price[i] - wins) - fee[i])).sum(axis=1))
        equity = equity + daily[-1]
        low = np.minimum(low, equity)
        used.append((taken.sum(axis=1).mean(), (taken * lock[i]).sum(axis=1).mean()))
    gain, (orders, locked) = equity - capital, np.mean(used, axis=0)
    p5, p50, p95 = np.percentile(gain, [5, 50, 95])
    return {
        "capital": f"${capital:,.0f}", "share": f"{100 * share:g}%", "margin": "measured" if factor == 1 else f"x {factor:g}", "largest order": f"${most * capital:,.0f}", "orders/day": round(orders), "locked/day": f"${locked:,.0f}",
        "average month": f"${gain.mean():+,.0f}", "typical month": f"${p50:+,.0f}", "bad month (1 in 20)": f"${p5:+,.0f}", "good month (1 in 20)": f"${p95:+,.0f}", "bad day (1 in 20)": f"${np.percentile(daily, 5):+,.0f}", "loses half": f"{100 * (low <= capital / 2).mean():.0f}%",
    }  # fmt: skip


def fetch_leg_results() -> None:
    """How each leg settled and when its game was expected to end, 200 markets per request (documented ``tickers`` filter)."""
    have = {x["ticker"] for x in lines(LEG_RESULTS)}
    todo = [t for t in dict.fromkeys(x["leg"] for x in lines(ex.OUT / "legs/legs.jsonl")) if t not in have]
    LEG_RESULTS.parent.mkdir(parents=True, exist_ok=True)
    client, budget = httpx.Client(timeout=30, headers={"User-Agent": tapes.USER_AGENT, "Accept": "application/json"}), tapes.Budget(20)
    for k in range(0, len(todo), 200):
        batch = todo[k : k + 200]
        found = tapes.get(client, budget, threading.Event(), "/historical/markets", {"tickers": ",".join(batch), "limit": len(batch)}, 10).get("markets") or []
        with LEG_RESULTS.open("a") as h:
            h.write("".join(json.dumps({"ticker": m["ticker"], "event": m["event_ticker"], "result": m["result"], "close": m.get("close_time"), "occ": m.get("occurrence_datetime") or m.get("expected_expiration_time")}) + "\n" for m in found))


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--fetch-legs", action="store_true", help="download the settlement of every leg first")
    if ap.parse_args().fetch_legs:
        fetch_leg_results()
    o, d, legs = load()
    print(f"{len(o):,} parlay orders in {o['at'].nunique():,} moments and {o['day'].nunique()} days; {d['ticker'].nunique():,} parlays drawn, {len(d):,} orders; {len(legs):,} legs with prices\n")
    flow(o, d)
    z = d[(d["type"] == "different games, 2-6 legs") & d["fair"].notna() & (d["price"] >= 0.01)]
    choices(z)
    fresh = z[z["age"] <= MAX_AGE]
    groups(fresh)
    settled(d, legs)
    newcomer(fresh)
    crypto(d, legs)
    premium = (d["w"] * d["value"])[d["taker_yes"]].groupby(d["type"]).sum()
    mine, sold = est(fresh[fresh["taker_yes"]], "gross", "premium")[0] * premium["different games, 2-6 legs"], d[~d["taker_yes"]]
    cash = PUBLIC_CASH_OUTS * premium.sum() - 0.07 * (sold["w"] * sold["n"] * sold["price"] * (1 - sold["price"])).sum()  # before the customers' own fee
    rest = PUBLIC_LOSS * premium.sum() - mine - cash
    print(f"== All parlays: public totals say {100 * PUBLIC_LOSS:.1f}% of stakes before fees = ${PUBLIC_LOSS * premium.sum() / 1e6:.1f}M a day here; cash-outs are ${cash / 1e6:.1f}M of it, buying different games with 2-6 legs ${mine / 1e6:.1f}M, so buying the other types must cost {100 * rest / (premium.sum() - premium['different games, 2-6 legs']):.0f}% ==\n")
    print("== A month for a small quoter, different games with 2-6 legs ==")
    for yes in (True, False):
        pool, every = fresh[fresh["taker_yes"] == yes], d[(d["type"] == "different games, 2-6 legs") & (d["price"] >= 0.01) & (d["taker_yes"] == yes)]
        print("sells to customers who buy" if yes else "buys from customers who sell back")
        table([simulate(pool, every, k, s, m) for k in (1_000, 10_000, 50_000) for s in (0.001, 0.01, 0.05) for m in (1.0, 0.5)])
        table([simulate(pool, every, k, s, m, most=0.005) for k in (1_000, 10_000, 50_000) for s in (0.001, 0.01) for m in (1.0, 0.5)])
        table([simulate(pool, every, 10_000, 0.01, 1.0, day_sd=0.15) | {"margin": "measured, days swing 15%"}] + [simulate(pool[pool["legs"] > 4], every[every["legs"] > 4], 10_000, 0.001, m, most=k) | {"share": "0.1%, 5-6 legs only"} for k in (0.05, 0.005) for m in (1.0, 0.5)])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
