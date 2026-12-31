"""Which Kalshi markets pay?  Money, taker and maker results for every market family.

Input: the random sample of the exchange's order flow (research/fetch/exchange_sample.py) and the settlement of a
random part of its markets.  ``--fetch`` looks up more results, hundreds per request.

  * A moment always holds 1,000 prints, so a busy one covers fewer seconds: each print is weighted by 1 / seconds covered.
  * Prints with the same market, side and instant are one order.
  * A market whose result was looked up with probability q stands for 1 / q sampled markets.
  * Margins are 95 %: all orders on one event, or of one day, count as one observation, whichever is wider.
  * Results are in cents per contract (one contract pays $1) and in percent of the dollars paid.

Usage: uv run --with httpx --with pandas --with pyarrow --with scipy python research/study/markets.py [--fetch 30]
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import time

import httpx
import numpy as np
import pandas as pd
from scipy import stats as sps

import common as c
from parlays import pays_maker_fee

sys.path.insert(0, str(c.ROOT / "research/fetch"))
import exchange_sample as ex  # noqa: E402

OUT, API = c.STUDY / "markets", "https://api.elections.kalshi.com/trade-api/v2"
SEED, PARLAY_DRAWS = 20261230, 2500  # orders drawn in proportion to dollars for results/parlays_dollars.jsonl
BASEBALL_SALE = pd.Timestamp("2026-08-07T05:00Z")  # half price from then on

# ---------- Families: fixed from names and categories before any result was looked at; first match wins
HOOPS = r"NBA|WNBA|NCAAMB|NCAAWB|W?FIBA|LNBP|LNBELITE|BBL|BBSERIEA|EUROLEAGUE|EUROCUP|KBL|NBL|CBA|JBLEAGUE|BSL|PBA|ACB|NBB|W?EUROBASKET"
BIG_SOCCER = r"EPL|LALIGA|BUNDESLIGA|SERIEA|LIGUE1|UCL|UEL|UEFANL|MLS|LIGAMX"
GOODS = r"GOLD|SILVER|WTI|BRENT|NATGAS|COPPER|PALLADIUM|PLATINUM"
PART = r"([1-4][HQP])?(HA|TEAM|H?TEAM)?(SPREAD|TOTAL|WINNER)?"
FUTURES = r"WINS|PLAYOFF|AFC|NFC|MVP|COTY|\w?ROTY|CPOTY|NEXT|LAST|DRAFT|TRADE|DIV|MOST|RECORD|LONG|FFLEADER"
INDEXES, POLITICS, OTHER_COINS = "Stock index, FX, rates; commodities by the hour or day", "Elections and politics", "Other crypto, hourly and longer"
RULES = [
    ("Parlays", r"MVE"), ("Bitcoin 15-minute", r"BTC15M$"), ("Gold, oil and metals 15-minute", rf"({GOODS})15M$"), (INDEXES, rf"(USD|EURUSD|GBPUSD|AUDUSD|INX|NASDAQ|DJI|UST\d|\d+YRRATE|SP500|({GOODS})([HDW]|MON|MAX|MIN|DIR\w*)?$)"),
    ("Other crypto 15-minute", r"\w+15M$"), ("Bitcoin hourly", r"(BTCD|BTC)$"), (OTHER_COINS, r"((BTC|ETH|SOL|XRP|DOGE|HYPE|BNB|ZEC|NEAR)(D|E|Y|M|\d|$)|CRYPTORETURN|SATOSHI)"), ("Mentions", r"\w*(MENTION|TRUMPSAY)"), ("NFL winner", r"NFLGAME$"),
    ("NFL spread and total", rf"NFL({PART}|OT|TIE|WINMARGIN|1HFT|1QBTTS|RACE)$"), ("NFL player props", rf"NFL(?!{FUTURES})\w*(TDS?|YDS|REC|FG|SACK|ATT|COMP|INT|PROT|FFPTS|TEAM)$"),
    ("College football winner", r"NCAAFGAME$"), ("College football spread and total", rf"NCAAF(?!$)({PART}|OT|FIRSTTDTEAM|TEAMRECTD)$"),
    ("Baseball winner", r"MLBGAME$"), ("Baseball spread, total, innings", r"MLB(SPREAD|TOTAL|TEAMTOTAL|RFI|F[357]\w*|INNING\w*|EXTRAS)$"), ("Baseball player props", r"MLB(HR|HRR|HIT|KS|SB|TB|OUTS|RBI|HA)$"), ("Basketball winner", rf"({HOOPS})GAME$"),
    ("Basketball spread and total", rf"({HOOPS})(?!$){PART}(WINMARGIN|OT)?$"), ("Basketball player props", r"W?NBA(PTS|REB|AST|3PT|PRA|STL|BLK|2D|3D)(PROT)?$"), ("Hockey", r"(NHL|AHL|KHL|LIIGA|SHL|DEL)(?!$)\w*(GAME|SPREAD|TOTAL|PTS|GOAL|AST|\dP)$"),
    ("Tennis winner, ATP and WTA", r"(ATP|WTA)MATCH$"), ("Tennis winner, Challenger and ITF", r"((ATP|WTA)CHALLENGER|ITFW?)MATCH$"), ("Tennis sets, games, doubles, cups", r"(ATP|WTA|ITF|DAVISCUP|LAVERCUP)"),
    ("Esports", r"(LOL|CS2|VALORANT|DOTA2|COD(GAME|MAP|$)|R6|OWGAME|RLGAME|ESOCCER|EBASKETBALL)"), ("Fighting (UFC, boxing)", r"(UFC|MMA|BOXING)"), ("Cricket", r"(W?T20|W?ODI|W?TEST|W?HUNDRED|CPL|LPL)MATCH$"),
    ("Golf, racing, other sports", r"(PGA|DPWORLD|LPGA|KFTOUR|CHAMPTOUR|PRESCUP|NASCAR|F1|INDYCAR|MOTOGP|TTELITE|TTSTAR|LIGAPROMATCH|DARTS|RUGBY|CYCLING|NPB|KBO|LMB|CFL|AFLGAME|NRL|LIV|NCAAWV|NCAAMSOCCER|AUTBSL)"),
    ("Season-long sports bets", r"(SB|MLB\w*|NBA\w*|WNBA|NCAAF\w*|NFL\w*|UCL|EPL|LALIGA|LIGAMX|SUPERLIG|PREMIERLEAGUE|HEISMAN|TEAMSINWS|NEXTTEAM\w*|JOINCLUB|BALLONDOR\w*|STARTINGQB\w*|UCLLEADER)$"),
    ("Soccer winner, ten biggest leagues", rf"({BIG_SOCCER})GAME$"), ("Soccer winner, other leagues", r"\w+GAME$"), ("Soccer totals, spreads, other", r"\w+(SPREAD|TOTAL|BTTS|SCORE|[12]H|GOAL|ADVANCE|CORNERS|FTTS|FGW|SOA|[12]HFT)$"),
    ("Weather", r"(HIGH|LOWT|TEMP|RAIN|SNOW|HURR|TORNADO|ARCTIC|VHGCB)"), ("Economics and gas prices", r"(AAAGAS|DIESEL|FED|RATE(CUT|HIKE)|CPI|PAYROLLS|U3|GDP|JOBLESS|EMPLOYMENT)"),
    (POLITICS, r"(D?SENATE|RSENATE|GOV|[DR]?HOUSE|CONTROL|PRES|MIDTERM|MAYOR|BALANCE|SCRSENS|ISRAEL|PRIMARY|VOTE|BRPRES|CAWEALTH|TRUMP|HORMUZ|SAVEACT|NOBEL|TRUTHSOCIAL|APRPOTUS|IMPEACH|FEDERALCHARGE|RETIRE|NEXTAG|NEXTPRESS|FLPRIMARY|MOV|TALARICO|HEGSETH|BLUEWAVE|BLUETSU|SPAINPARL|LOSEREEL|REDISTRICT)"),
]
FIXED = {"Climate and Weather": "Weather", "Elections": POLITICS, "Politics": POLITICS, "Economics": "Economics and gas prices", "Entertainment": "Entertainment", "Science and Technology": "Everything else"}
LEFT = {"Crypto": OTHER_COINS, "Commodities": INDEXES, "Financials": INDEXES, "Mentions": "Mentions", "Sports": "Soccer totals, spreads, other"}
NOT_SPORT = {"Weather", "Economics and gas prices", POLITICS}
TWO_SIDED = ["Tennis winner, Challenger and ITF", "Tennis winner, ATP and WTA", "NFL winner", "College football winner", "Baseball winner", "Basketball winner"]
# Result look-ups wanted per family.  Units: contests for the two-sided families (one side settles the other), markets for the rest.
WANTED = {"Tennis winner, Challenger and ITF": 600, "Tennis winner, ATP and WTA": 260, "NFL winner": 120, "College football winner": 200, "Baseball winner": 240, "Basketball winner": 180, "Other crypto 15-minute": 450, "Gold, oil and metals 15-minute": 420, "Soccer winner, ten biggest leagues": 260,
    "Soccer winner, other leagues": 420, "Soccer totals, spreads, other": 400, "College football spread and total": 260, "NFL spread and total": 200, "Baseball spread, total, innings": 320, "Basketball spread and total": 200, "NFL player props": 220, "Basketball player props": 120,
    "Baseball player props": 220, "Esports": 420, POLITICS: 80, "Tennis sets, games, doubles, cups": 240, "Cricket": 120, "Golf, racing, other sports": 160, "Fighting (UFC, boxing)": 100, INDEXES: 220, "Season-long sports bets": 80, "Hockey": 150, "Everything else": 100, "Weather": 320,
    "Economics and gas prices": 80, OTHER_COINS: 150, "Entertainment": 80, "Mentions": 120}
# Minutes from the start of a game to its close, and the earliest start on the date in the ticker (New York hour; fight tickers can carry the next day)
GAME = {"Soccer winner, other leagues": 130, "Soccer winner, ten biggest leagues": 130, "Soccer totals, spreads, other": 130, "Fighting (UFC, boxing)": 45, "Tennis winner, Challenger and ITF": 120, "NFL player props": 200}
EARLIEST = {"Soccer winner, ten biggest leagues": 6.4, "NFL winner": 9.4, "NFL spread and total": 9.4, "NFL player props": 9.4, "College football winner": 11.9, "College football spread and total": 11.9, "Hockey": 12, "Fighting (UFC, boxing)": -15}


def family(series: str, category: str | None) -> str:
    hits = (name for name, pattern in RULES if re.match(pattern, series.removeprefix("KX")) and not (category == "Sports" and name in NOT_SPORT))
    return FIXED.get(category) or next(hits, LEFT.get(category, "Everything else"))


# ---------- Orders
def read(path) -> pd.DataFrame:
    return pd.DataFrame([json.loads(x) for x in path.read_text().splitlines()]) if path.exists() else pd.DataFrame()


def load_prints() -> pd.DataFrame:
    """Every sampled print with its family, dollars paid, both fees and the weight that makes it a daily flow."""
    f, meta = ex.load_slices(), read(ex.OUT / "series/main.jsonl").set_index("ticker")
    seconds = f["at"].map(pd.to_datetime(pd.Series(f["at"].unique(), f["at"].unique()), unit="s", utc=True).sub(f.groupby("at")["time"].min()).dt.total_seconds())
    p = np.where(f["taker_yes"], f["yes_mills"], 1000 - f["yes_mills"]) / 1000
    parlay = f["series"].str.startswith("KXMVE").to_numpy()
    share = np.select([parlay & pays_maker_fee(f["ticker"], f["time"]), parlay, f["series"].map(meta["fee_type"]) == "quadratic_with_maker_fees"], [0.5, 0.0, 0.25], 0.0)
    half = f["series"].str.fullmatch(r"KXMLB(GAME|TOTAL|SPREAD|RFI|F[357]\w*|TEAMTOTAL|EXTRAS|HR|KS|HIT|HRR|TB|OUTS|RBI|SB)") & (f["time"] >= BASEBALL_SALE)
    fee = 0.07 * np.where(half, 0.5, f["series"].map(meta["fee_multiplier"]).fillna(1.0).astype(float)) * p * (1 - p) * f["count"]
    names = {s: family("KXMVE" if s.startswith("KXMVE") else s, meta["category"].get(s)) for s in f["series"].unique()}
    return f.assign(weight=86400 / len(read(ex.OUT / "slices/ledger.jsonl")) / seconds, usd=p * f["count"], fee=fee, maker_fee=fee * share, family=f["series"].map(names))


def load_orders(f: pd.DataFrame) -> pd.DataFrame:
    """One row per order: the prints with the same market, side and instant."""
    o = f.groupby(["at", "ticker", "time", "taker_yes"], sort=False).agg(series=("series", "first"), n=("count", "sum"), usd=("usd", "sum"), fee=("fee", "sum"), maker_fee=("maker_fee", "sum"), weight=("weight", "first"), prints=("usd", "size"), family=("family", "first")).reset_index()
    event = o["ticker"].str.rsplit("-", n=1).str[0]
    return o.assign(event=event, unit=np.where(o["family"].isin(TWO_SIDED), event, o["ticker"]), price=(o["usd"] / o["n"]).round(6))


# ---------- Results: which markets were looked up, and with what probability
def solve(chance, size: float) -> float:
    """k with sum(chance(k)) = size, for chances that grow with k."""
    low, high = 0.0, 1e12
    for _ in range(100):
        low, high = (k, high) if chance(k := (low + high) / 2).sum() < size else (low, k)
    return high


def plan(o: pd.DataFrame) -> pd.DataFrame:
    """The random draw: a unit's chance of a look-up follows its average share of the family's orders and dollars."""
    rows = []
    for name, size in WANTED.items():
        g = o[o["family"] == name]
        g = pd.DataFrame({"unit": g["unit"], "ticker": g["ticker"], "a": g["weight"], "b": g["weight"] * g["usd"]})
        best = g.groupby(["unit", "ticker"])["b"].sum().reset_index().sort_values("b").drop_duplicates("unit", keep="last").set_index("unit")["ticker"]
        s = g.groupby("unit")[["a", "b"]].sum()
        share = (s / s.sum()).mean(axis=1).to_numpy()
        q = np.minimum(1, solve(lambda k, share=share: np.minimum(1, k * share), size) * share) if size < len(share) else 1.0
        rows.append(pd.DataFrame({"family": name, "ticker": best, "q": q}, index=s.index).reset_index())
    u = pd.concat(rows, ignore_index=True)
    rng = np.random.default_rng(SEED)
    return u.assign(drawn=rng.random(len(u)) < u["q"], turn=rng.permutation(len(u)))


def batches(u: pd.DataFrame, length: int = 7950) -> list[list[str]]:
    """Drawn tickers in random order, cut into request URLs that stay under the 8 KB limit."""
    start = len(API) + 39  # the fixed part of the URL
    out, size = [[]], start
    for t in u[u["drawn"]].sort_values("turn")["ticker"]:
        if size + len(t) + 1 > length:
            out, size = [*out, []], start
        out[-1].append(t)
        size += len(t) + 1
    return out


def fetch(o: pd.DataFrame, attempts: int) -> int:
    """Look up the drawn markets in Kalshi's public archive.  Batches are random parts of the draw, so stopping early is fine."""
    OUT.mkdir(parents=True, exist_ok=True)
    done = {x["batch"] for x in read(OUT / "batches.jsonl").to_dict("records") if x["status"] == 200}
    queue = [x for x in enumerate(batches(plan(o))) if x[0] not in done]
    while queue and attempts > 0:
        attempts, (index, tickers) = attempts - 1, queue[0]
        r = httpx.get(f"{API}/historical/markets?limit=1000&tickers={','.join(tickers)}", timeout=60, headers={"User-Agent": "research-fetch/1.0 (python-httpx)", "Accept": "application/json"})
        found = r.json()["markets"] if r.status_code == 200 else []
        print(note := {"batch": index, "asked": len(tickers), "status": r.status_code, "found": len(found), "at": int(time.time())}, flush=True)
        for name, rows in (("results.jsonl", [{x: m.get(x) for x in ("ticker", "result", "settlement_value_dollars", "close_time")} for m in found]), ("batches.jsonl", [note])):
            with (OUT / name).open("a") as h:
                h.write("".join(json.dumps(x) + "\n" for x in rows))
        assert r.status_code in (200, 429), r.text[:300]
        queue = queue[1:] if r.status_code == 200 else queue
        time.sleep(25)  # a request of this size uses a sixth of the public limit, which other downloads share
    return 0


def bitcoin(o: pd.DataFrame) -> pd.DataFrame:
    """Every Bitcoin result is on disk: the 15-minute list and the official closing value of each hour."""
    q = pd.read_parquet(c.DATA / "kalshi/kxbtc15m_markets.parquet", columns=["ticker", "result", "close_time"]).set_axis(["ticker", "value", "close"], axis=1)
    e = pd.read_parquet(c.DATA / "kalshi/kxbtcd_events.parquet").set_index("event_ticker")
    h = o[o["family"] == "Bitcoin hourly"].drop_duplicates("ticker")
    event, code = h["event"].str.replace("KXBTC-", "KXBTCD-"), h["ticker"].str.rsplit("-", n=1).str[1]
    final, half, level = event.map(e["expiration_value"]), event.map(e["strike_spacing"]) / 2, code.str[1:].astype(float)
    above = np.where((h["series"] == "KXBTCD") | code.str.endswith(".99"), final > level, final < level)
    won = np.where(code.str[0] == "B", (final >= level - half) & (final < level + half), above)
    return pd.concat([q.assign(value=q["value"].map({"yes": 1.0, "no": 0.0})), pd.DataFrame({"ticker": h["ticker"], "value": np.where(final.isna(), np.nan, won), "close": event.map(e["close_time"])})]).dropna()


def with_results(o: pd.DataFrame) -> pd.DataFrame:
    """Orders whose market has settled, with the value of YES, the closing time and the look-up chance ``q``."""
    singles, parlays, dollars = (read(ex.OUT / f"results/{x}.jsonl") for x in ("singles", "parlays", "parlays_dollars"))
    r, log = pd.concat([singles, parlays, dollars, read(OUT / "results.jsonl")]), read(OUT / "batches.jsonl")
    r = r[r["result"].isin(["yes", "no", "scalar"])].assign(value=lambda x: x["settlement_value_dollars"].astype(float), close=lambda x: pd.to_datetime(x["close_time"], utc=True, format="ISO8601"))
    r = pd.concat([bitcoin(o), r[["ticker", "value", "close"]]]).drop_duplicates("ticker").set_index("ticker")
    # Chance of a look-up: by prints within a series (singles, parlays), by share of the family (added), by dollars (parlays)
    size = ex.series_of(pd.concat([singles["ticker"], parlays["ticker"]])).value_counts()
    prints = {name: n.to_numpy(float) for name, n in o.groupby(["series", "ticker"])["prints"].sum().groupby("series")}
    rate = {name: solve(lambda t, n=n: -np.expm1(-n * t), size.get(name, 0)) if size.get(name, 0) < len(n) else np.inf for name, n in prints.items()}
    u, drawn = o.groupby("unit").agg(prints=("prints", "sum"), usd=("usd", "sum"), series=("series", "first"), family=("family", "first")), plan(o).set_index("unit")
    first = -np.expm1(-u["prints"] * u["series"].map(rate))
    second = (drawn["q"] * log.loc[log["status"] == 200, "asked"].sum() / drawn["drawn"].sum()).reindex(u.index).fillna(0.0)
    mve = u["family"] == "Parlays"
    second[mve] = 1 - (1 - u.loc[mve, "usd"] / u.loc[mve, "usd"].sum()) ** PARLAY_DRAWS
    q = (1 - (1 - first) * (1 - second)).where(~u["family"].isin(["Bitcoin 15-minute", "Bitcoin hourly"]), 1.0)
    o = o.assign(value=o["ticker"].map(r["value"]), close=o["ticker"].map(r["close"]), q=o["unit"].map(q))
    fill = (two := o["family"].isin(TWO_SIDED)) & o["value"].isna()
    other = o[two & ~fill].drop_duplicates("event").set_index("event")  # one side of a contest settles the other
    o.loc[fill, "value"], o.loc[fill, "close"] = 1 - o.loc[fill, "event"].map(other["value"]), o.loc[fill, "event"].map(other["close"])
    k = o[o["value"].notna() & (o["q"] > 0)].copy()
    k["W"], k["won"] = k["weight"] / k["q"], np.where(k["taker_yes"], k["value"], 1 - k["value"])
    k["day"], k["left"] = k["close"].dt.floor("D"), (k["close"] - k["time"]).dt.total_seconds() / 60
    return k


# ---------- Averages with honest margins
def ratio(y, x, *clusters) -> dict:
    """sum(y) / sum(x), its 95 % margin (the widest over the clusterings) and the independent units behind it."""
    y, x = np.asarray(y, float), np.asarray(x, float)
    out = {"mean": y.sum() / x.sum() if x.sum() else np.nan, "margin": np.nan, "units": 0, "p": 1.0}
    for g in clusters:
        s = pd.DataFrame({"e": y - out["mean"] * x, "w": np.abs(x)}).groupby(np.asarray(g)).sum()
        if len(s) < 3:
            return {**out, "units": len(s)}
        df = max(s["w"].sum() ** 2 / (s["w"] ** 2).sum() - 1, 1.0)  # a few huge events count as few events
        se = np.sqrt((s["e"] ** 2).sum() * len(s) / (len(s) - 1)) / abs(x.sum())
        if not sps.t.ppf(0.975, df) * se <= out["margin"]:
            out |= {"margin": sps.t.ppf(0.975, df) * se, "units": len(s), "p": 2 * sps.t.sf(abs(out["mean"]) / se, df) if se > 0 else 1.0}
    return out


def show(r: dict, digits: int = 2) -> str:
    return f"{r['mean']:+.{digits}f} ±{r['margin']:.{digits}f}"


def player(k: pd.DataFrame, who: str, gap: float = 0.01) -> tuple[np.ndarray, np.ndarray]:
    """Cents earned and dollars put down per contract by one player.  "opposite" buys the other side as a taker, one spread worse."""
    p, won, fee, maker_fee = k["price"], k["won"], k["fee"] / k["n"], k["maker_fee"] / k["n"]
    other, rate = (1 - p + gap).clip(upper=0.999), (fee / (p * (1 - p))).fillna(0.07)  # some parlays trade at 0 or 100 cents
    y, cost = {"taker": (won - p - fee, p), "maker before fee": (p - won, 1 - p), "maker": (p - won - maker_fee, 1 - p), "opposite": (1 - won - other - rate * other * (1 - other), other)}[who]
    return (100 * y).to_numpy(), cost.to_numpy()


# ---------- What the price did next: the part of a maker's result that luck does not hide
def aftermath(f: pd.DataFrame, horizons: tuple) -> pd.DataFrame:
    """Per order: the spread, and the cents a resting order kept against the middle (of the next prices paid for YES and for NO) seconds later."""
    f = f.sort_values(["group", "time"], kind="stable").assign(paid=f["yes_mills"] * f["count"])
    o = f.groupby(["group", "time", "taker_yes"], sort=False).agg(ticker=("ticker", "first"), family=("family", "first"), weight=("weight", "first"), n=("count", "sum"), paid=("paid", "sum"), low=("yes_mills", "min"), high=("yes_mills", "max")).reset_index()
    group, yes = pd.factorize(o["group"])[0].astype(np.int64), o["taker_yes"].to_numpy()
    seconds = (o["time"] - o.groupby(group)["time"].transform("first")).dt.total_seconds()
    key, sign, best = group * 10**12 + (seconds * 1e6).astype(np.int64).to_numpy(), np.where(yes, 1, -1), np.where(yes, o["low"], o["high"]).astype(float)
    ask, bid, ask_at, bid_at = (pd.Series(np.where(yes == side, x, np.nan)).groupby(group) for x in (best, seconds) for side in (True, False))
    next_ask, next_bid = ask.bfill().to_numpy(), bid.bfill().to_numpy()
    o["usd"] = np.where(yes, o["paid"], 1000 * o["n"] - o["paid"]) / 1000
    o["spread"] = ((ask.ffill() - bid.ffill()) / 10).where((ask_at.ffill() - bid_at.ffill()).abs() <= 2)
    for h in (0, *horizons):
        j = np.minimum(i := np.searchsorted(key, key + int(h * 1e6), side="right"), len(o) - 1)
        a, b = (np.where((i < len(o)) & (group[j] == group), x[j], np.nan) for x in (next_ask, next_bid))
        if h == 0:
            o["emptied"] = (sign * (np.where(yes, a, b) - best) > 0) | (o["low"] != o["high"])
        o[f"middle {h}s"] = (a + b) / 20
        o[f"all {h}s"] = sign * (o["paid"] / o["n"] / 10 - o[f"middle {h}s"])
    return o.assign(event=o["ticker"].str.rsplit("-", n=1).str[0], day=o["time"].dt.floor("D"))


def newcomer(o: pd.DataFrame, horizon: int, ahead: tuple = (0, 200, 1000, 5000, 20000)) -> pd.DataFrame:
    """A small order at the best price behind ``ahead`` contracts: filled when they are used up or the price trades through,
    else it follows the best price to the back of a new queue.  "kept": cents against the middle ``horizon`` seconds later."""
    o = o[o.groupby("group")["n"].transform("size") >= 10].reset_index(drop=True)
    yes, n, later, clock = o["taker_yes"].tolist(), o["n"].tolist(), o[f"middle {horizon}s"].tolist(), (o["time"] - o["time"].min()).dt.total_seconds().tolist()
    first, best = ((np.where(o["taker_yes"], o[a], o[b]) / 10).tolist() for a, b in (("low", "high"), ("high", "low")))
    rows, starts = [], np.flatnonzero(o["group"] != o["group"].shift()).tolist()
    for start, end in zip(starts, [*starts[1:], len(o)], strict=True):
        for side, sign in ((True, 1), (False, -1)):  # offers are filled by buyers of YES, bids by buyers of NO
            mine = [i for i in range(start, end) if yes[i] == side]
            for queue in ahead if len(mine) > 1 else ():
                level, done = best[mine[0]], 0.0
                for i in mine[1:]:
                    through, better = (best[i] - level) * sign > 0, (first[i] - level) * sign < 0
                    done += n[i]
                    if through or (done > queue and not better):
                        rows.append((start, (clock[end - 1] - clock[start]) / 3600, queue, through, level, sign * (level - later[i])))
                    if through or better or done > queue:
                        level, done = best[i], 0.0
    return pd.DataFrame(rows, columns=["row", "hours", "queue", "through", "level", "kept"]).join(o[["group", "ticker", "family", "event", "day", "weight"]], on="row")


def tapes(o: pd.DataFrame) -> pd.DataFrame:
    """Up to 60 prints of each parlay leg before the parlay was bought: sports, about half of them before the game."""
    f = pd.DataFrame([(i, x["leg"], *p) for i, x in enumerate(read(ex.OUT / "legs/legs.jsonl").to_dict("records")) for p in x["prints"]], columns=["group", "ticker", "time", "yes_mills", "count", "taker_yes"])
    f["time"], f["weight"], f["family"] = pd.to_datetime(f["time"], utc=True, format="ISO8601"), 1.0, ex.series_of(f["ticker"]).map(dict(zip(o["series"], o["family"], strict=True)))
    return f.dropna(subset=["family"]).drop_duplicates(["ticker", "time", "yes_mills", "count", "taker_yes"])


def early(o: pd.DataFrame) -> pd.Series:
    """True for tapes of games that end before the game can have started: the date is in the ticker, sometimes with hour and minute."""
    x = o["ticker"].str.extract(r"-(\d\d[A-Z]{3}\d\d)(\d{4})?")
    hour = (x[1].str[:2].astype(float) + x[1].str[2:].astype(float) / 60).fillna(o["family"].map(EARLIEST)).fillna(0)
    return ~o["family"].str.contains("15-minute|hour") & (o.groupby("group")["time"].transform("max") < pd.to_datetime(x[0], format="%y%b%d", errors="coerce").dt.tz_localize("America/New_York") + pd.to_timedelta(hour, unit="h"))


def waiting(o: pd.DataFrame) -> dict:
    """Queues before a game starts: one look (GET /milestones, then GET /markets/orderbooks) at 99 books on 28 December 2026, 2 to 44 hours ahead."""
    look, names = OUT / "before_books.json", dict(zip(o["series"], o["family"], strict=True))
    books = json.loads(look.read_text())["orderbooks"] if look.exists() else []
    best = [(x["ticker"], *(float((x["orderbook_fp"].get(side) or [[0, 0]])[-1][1]) for side in ("yes_dollars", "no_dollars"))) for x in books]
    q = pd.DataFrame(best, columns=["ticker", "yes", "no"]).query("yes > 0 and no > 0").melt("ticker", value_name="size")
    return {name: {"events": g["ticker"].str.rsplit("-", n=1).str[0].nunique(), "queues": len(g), **dict(zip(["1st quarter", "middle", "3rd quarter"], g["size"].quantile([0.25, 0.5, 0.75]), strict=True)),
        "% under 200": 100 * (g["size"] < 200).mean(), "% under 1,000": 100 * (g["size"] < 1000).mean()} for name, g in q.groupby(ex.series_of(q["ticker"]).map(names))}


# ---------- Tables
CUTS = {"price": ([0, 0.1, 0.3, 0.7, 0.9, 1.01], ["under 10c", "10-30c", "30-70c", "70-90c", "over 90c"]),
    "left": ([-1e9, 5, 60, 360, 1440, 1e9], ["under 5 min left", "5-60 min left", "1-6 h left", "6-24 h left", "over a day left"]),
    "usd": ([0, 10, 100, 1000, 10000, 1e12], ["under $10", "$10-100", "$100-1,000", "$1,000-10,000", "over $10,000"])}


def middle(x: pd.Series, w: pd.Series) -> float:  # weighted median
    i = np.argsort(x.to_numpy())
    return x.to_numpy()[i][np.searchsorted(w.to_numpy()[i].cumsum(), w.sum() / 2)] if len(x) else np.nan


def flow(g: pd.DataFrame, t: pd.DataFrame, moments: np.ndarray) -> dict:
    """Money, contracts and orders per day, order size, and how long a dollar stays tied up."""
    w, usd = g["weight"], g["weight"] * g["usd"]
    paid = usd.groupby(g["at"]).sum().reindex(moments).fillna(0) * len(moments) / 1e6
    return {"$M a day": show(ratio(paid, np.ones(len(paid)), moments, moments // 86400), 1), "M contracts": (w * g["n"]).sum() / 1e6, "k orders": w.sum() / 1e3, "mean $": usd.sum() / w.sum(), "median $": middle(g["usd"], w), "maker fee c": 100 * (w * g["maker_fee"]).sum() / (w * g["n"]).sum(),
            "% over $1,000": 100 * usd[g["usd"] >= 1000].sum() / usd.sum(), "% at 95c+": 100 * usd[g["price"] >= 0.95].sum() / usd.sum(), "hours tied up": middle(t["left"], t["W"] * t["usd"]) / 60}


def outcome(k: pd.DataFrame) -> dict:
    """Taker and maker results of one group, for the average order (one contract each) and the average contract or dollar."""
    w, n, by = k["W"].to_numpy(), k["n"].to_numpy(), (k["event"], k["day"])
    out = {"markets": k["ticker"].nunique(), "events": k["event"].nunique(), "days": k["day"].nunique()}
    for who in ("taker", "maker before fee", "maker"):
        y, cost = player(k, who)
        out |= {f"{who} c/order": show(ratio(w * y, w, *by)), f"{who} c/contract": show(ratio(w * n * y, w * n, *by)), f"{who} %/order": show(ratio(w * y, w * cost, *by), 1), f"{who} %/dollar": show(ratio(w * n * y, w * n * cost, *by), 1)}
    return out


def hunt(k: pd.DataFrame, gap: dict) -> pd.DataFrame:
    """Every family by price, time left and size: did following the taker, or buying the other side, pay after fees?"""
    half, found = pd.Timestamp("2026-09-23T12:00Z"), []
    for name, g in k.groupby("family"):
        groups = {"all": g, "$1,000 and more": g[g["usd"] >= 1000], **{label: part for by in ("price", "left") for label, part in g.groupby(pd.cut(g[by], CUTS[by][0], labels=CUTS[by][1], right=False), observed=True)}}
        for label, h in groups.items():
            won = h.groupby("event")["won"].mean()
            if min((won > 0.5).sum(), (won < 0.5).sum()) < 10:
                continue  # fewer than ten events won, or lost: the margin itself would be a guess
            for who in ("taker", "opposite", "maker"):
                y, w, early = player(h, who, gap.get(name, 0.01))[0], h["W"].to_numpy(), (h["time"] < half).to_numpy()
                r, a, b = (ratio(w[i] * y[i], w[i], h["event"][i], h["day"][i]) for i in (np.ones(len(h), bool), early, ~early))
                found.append({"family": name, "group": label, "who": who, "units": r["units"], "c": r["mean"], "margin": r["margin"], "1st half": a["mean"], "2nd half": b["mean"], "p": r["p"] / 2 if r["mean"] > 0 else 1 - r["p"] / 2})
    t = pd.DataFrame(found).sort_values("p")  # one correction for all tries together, because the best of all of them gets picked
    t["Holm"] = np.minimum(1, (t["p"] * np.arange(len(t), 0, -1)).cummax())  # below 0.05: survives the number of tries
    t["false share"] = np.minimum(1, (t["p"] * len(t) / np.arange(1, len(t) + 1))[::-1].cummin()[::-1])
    return t


def cell(x: pd.DataFrame, column: str) -> str:
    """Average per order, average per contract if sizes are known, and the number of events."""
    x = x[x[column].notna()]
    r = [show(ratio(w * x[column], w, x["event"], x["day"])) for w in (x["weight"], *([x["weight"] * x["n"]] if "n" in x else []))]
    return f"{' | '.join(r)} ({x['event'].nunique()})" if len(x) >= 40 else "-"


def kept(q: pd.DataFrame, horizons: tuple) -> dict:
    """The usual spread, how often an order empties its price level, and what the average resting order kept ("hit": 5c or more under water)."""
    w, out = q["weight"], {"spread": q["spread"].median(), "pairs": q["spread"].notna().sum(), "% emptied": 100 * np.average(q["emptied"], weights=q["weight"])}
    return out | {k: v for h in horizons for k, v in ((f"all {h}s", cell(q, f"all {h}s")), (f"hit {h}s", 100 * w[q[f"all {h}s"] <= -5].sum() / max(w[q[f"all {h}s"].notna()].sum(), 1e-9)))}


def queued(x: pd.DataFrame) -> dict:
    """What a newcomer keeps by the length of the queue in front, and how many fills an hour one busy market gives him."""
    hours = x.drop_duplicates("group")["hours"].sum()
    return {f"{label} {queue:,} ahead": value for queue, g in x.groupby("queue") for label, value in (("kept", cell(g, "kept")), ("after fee", cell(g, "after fee")), ("% run over", 100 * g["through"].mean()), ("fills/h", len(g) / hours))}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--fetch", type=int, default=0, help="look up more results: number of requests")
    attempts = ap.parse_args().fetch
    pd.set_option("display.width", 400, "display.max_columns", 40, "display.max_rows", 600, "display.float_format", "{:,.2f}".format)
    o = load_orders(f := load_prints())
    if attempts:
        return fetch(o, attempts)
    k = with_results(o)
    print(f"{len(o):,} orders, {o['ticker'].nunique():,} markets; results known for {k['ticker'].nunique():,} markets, {k['event'].nunique():,} events, {len(k):,} orders")
    single, moments = k[k["family"] != "Parlays"], read(ex.OUT / "slices/ledger.jsonl")["at"].to_numpy()
    table = lambda title, groups: print(f"{title}\n{pd.DataFrame({name: row for name, row in groups}).T.to_string()}\n")  # noqa: E731
    table("Money per day", [*((name, flow(g, k[k["family"] == name], moments)) for name, g in o.groupby("family")), ("Everything", flow(o, k, moments)), ("All but parlays", flow(o[o["family"] != "Parlays"], single, moments))])
    table("Results: c = cents per contract, % = percent of dollars paid", [("Everything", outcome(k)), ("All but parlays", outcome(single)), ("All but parlays and Bitcoin", outcome(single[~single["family"].str.startswith("Bitcoin")])), *((name, outcome(g)) for name, g in k.groupby("family")), *(("Parlays bought" if yes else "Parlays sold back", outcome(g)) for yes, g in k[k["family"] == "Parlays"].groupby("taker_yes"))])
    parts = lambda x, by: x.groupby(pd.cut(x[by], CUTS[by][0], labels=CUTS[by][1], right=False), observed=True)  # noqa: E731
    table("The same without parlays, by price paid, time left and size of the order", ((label, outcome(g)) for by in CUTS for label, g in parts(single, by)))
    before = {name: k[(k["family"] == name) & (k["left"] > minutes)] for name, minutes in GAME.items()}
    table("Before the start of the game", ((name, {"% of its $": 100 * (g["W"] * g["usd"]).sum() / (k["W"] * k["usd"])[k["family"] == name].sum(), "hours tied up": middle(g["left"], g["W"] * g["usd"]) / 60, **outcome(g)}) for name, g in before.items()))
    pays = set(o.loc[o["maker_fee"] > 0, "series"])  # series that charge resting orders
    table("Contracts waiting at the best price before the start", waiting(o).items())
    quick, slow = aftermath(f.assign(group=f["at"].astype(str) + f["ticker"]), (1, 3, 10)), aftermath(tapes(o), (10, 60, 300, 1800))
    table("What the average resting order kept, all moments", ((name, {"s per move": (57.6 / g.drop_duplicates("group")["weight"]).sum() / max(g["emptied"].sum(), 1), **kept(g, (1, 3, 10))}) for name, g in quick.groupby("family")))
    table("What the average resting order kept, leg tapes", ((name, {"min per move": g.groupby("group")["time"].agg(np.ptp).sum().total_seconds() / 60 / max(g["emptied"].sum(), 1), **kept(g, (10, 60, 300, 1800))}) for name, g in slow.groupby("family")))
    for label, q, h in (("all moments", quick[quick["family"] != "Parlays"], 3), ("all leg tapes", slow, 60), *(("leg tapes that end before the game", slow[early(slow)], h) for h in (60, 300, 1800))):
        x = newcomer(q, h)
        x["after fee"] = x["kept"] - np.where(ex.series_of(x["ticker"]).isin(pays), 0.0175, 0) * x["level"] * (1 - x["level"] / 100)  # a quarter of the taker's fee
        kind = np.select([x["family"].str.contains("winner|Fighting"), x["family"].str.contains("props")], ["All winner markets", "All player props"], "All others")
        table(f"What a newcomer keeps {h} s after the fill, {label}", ((name, queued(g)) for by in (x["family"], kind) for name, g in x.groupby(by)))
    table("Bitcoin 15-minute by size of the order", ((size, kept(g, (1, 3))) for size, g in parts(quick[quick["family"] == "Bitcoin 15-minute"], "usd")))
    t = hunt(k, quick.groupby("family")["spread"].median().clip(lower=1).fillna(1).div(100).to_dict())
    t.to_csv(OUT / "tests.csv", index=False)
    for who, g in t.groupby(t["who"].where(t["who"] == "maker", "taker or opposite")):
        print(f"{who}: {len(g)} tries, {(g['c'] > 0).sum()} above zero, {(g['Holm'] < 0.05).sum()} survive the number of tries, {((g['Holm'] < 0.05) & (g[['1st half', '2nd half']].min(axis=1) > 0)).sum()} of them positive in both halves\n{g.head(12).to_string(index=False)}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
