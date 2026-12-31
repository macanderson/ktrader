"""KXBTCD, the hourly price ladder: is it priced right, and does any simple rule beat its costs?

Samples, all inside the development period
  quotes   one-minute bid and ask of the strikes near the money, 452 one-hour events, 27 Nov to 16 Dec 2026
  prints   KXBTCD trades at about 1,480 random instants of the exchange, 1 Aug to 15 Nov 2026 (what takers paid)
  pairs    the 15-minute window that closes on the hour next to the ladder with the same settlement value:
           minute quotes 27 Nov to 5 Dec, and seconds inside the random instants of August to November
  Table 1f also looks at the minute quotes of all 15-minute windows of the development period (panel_15m.py).

How to read the numbers
  * Boundary ``t`` knows the last quote and the last spot price before ``t`` and nothing later.  "At once"
    buys at the quotes of ``t`` itself, which nobody can do; "one minute later" buys at the quotes of ``t + 1``.
  * ``luck`` is the gain of a bitcoin position that mirrors the contract to the close, rebalanced each minute,
    after taking out the tiny predictable part of the one-minute return (fitted on data before August 2026).
    Its expected value is zero, so *result minus luck* has the same expected value as the result with a
    fraction of the noise.  It is a measuring device, not something anybody could earn.  "raw" columns are the
    plain results.
  * Spot is one exchange (``common.load_spot``), and it runs a little behind the settlement index: for about
    three minutes Kalshi's own prices know where it goes next (table 0b).  So luck is only counted from one
    minute after a decision based on Kalshi's prices (``luck1``), and from four minutes after a decision that
    uses our spot or depends on being filled (``luck4``).
  * The candle archive holds only the strikes within $1,500 of the *settlement value*, which nobody knows in
    advance.  Strikes that dropped out are put back with an imputed quote where that matters (``have`` False).
  * Margins are 95% and use the larger of two clusterings: by day and by hour (all strikes of one hour share
    one outcome).  Few days, so Student-t quantiles.
  * Every rule or cell whose profit is looked at goes through ``TRIED``.

Caches live in data/study/hourly and are rebuilt when a source file changes.

Usage: uv run --with pandas --with pyarrow --with scipy --with httpx python research/study/hourly.py
"""

from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd
from scipy import stats as sps

import common as c

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "fetch"))
import exchange_sample  # noqa: E402

VERSION = 9  # bump when a cached table changes its meaning
CACHE = c.STUDY / "hourly"
KALSHI = c.DATA / "kalshi"
MIN = pd.Timedelta(minutes=1)
LIFE = 60
NUS = (4.0, 5.0, 8.0)
LEFT = np.arange(59, 0, -1)  # minutes left at each decision boundary
TEN = (55, 45, 30, 20, 15, 10, 5, 3, 2, 1)
NUDGE_END = pd.Timestamp("2026-08-01T00:00:00Z")  # the predictable part of returns is fitted before this
SPLIT_QUOTES = pd.Timestamp("2026-12-07T00:00:00Z")  # 27 Nov - 6 Dec against 7 - 16 Dec
SPLIT_PRINTS = pd.Timestamp("2026-09-01T00:00:00Z")  # August against September - 15 November
PAID_BANDS = (0.0, 0.05, 0.10, 0.20, 0.35, 0.50, 0.65, 0.80, 0.90, 0.95, 1.0)
FEW = 20  # below this many different hours no margin is quoted
TRIED: dict[str, int] = {}


def index_of(ts: pd.Timestamp) -> int:
    return int(c.minute_index(pd.DatetimeIndex([ts]))[0])


# --------------------------------------------------------------------------- #
# Student-t helpers
# --------------------------------------------------------------------------- #


def unit_t_pdf(z: np.ndarray, nu: float) -> np.ndarray:
    k = np.sqrt(nu / (nu - 2.0))
    return sps.t.pdf(np.asarray(z) * k, nu) * k


def unit_t_inv(p: np.ndarray, nu: float) -> np.ndarray:
    return sps.t.ppf(p, nu) / np.sqrt(nu / (nu - 2.0))


# --------------------------------------------------------------------------- #
# Market state shared by all samples
# --------------------------------------------------------------------------- #


class State:
    """Spot, volatility and basis, cut at the hourly holdout so nothing later can leak in."""

    def __init__(self) -> None:
        cut = index_of(c.HOLDOUT_HOURLY)
        spot = c.load_spot()
        self.close, self.avg, stale = spot.close[:cut], spot.avg[:cut], spot.stale[:cut]
        self.vol = c.fit_volatility(self.close, stale)
        ev = pd.read_parquet(KALSHI / "kxbtcd_events.parquet", filters=[("close_time", "<", c.HOLDOUT_HOURLY)])
        ev = ev[(ev["open_lead_minutes"] == LIFE) & ev["expiration_value"].notna()].copy()
        ev["x"] = c.minute_index(ev["close_time"])
        self.events = ev[(ev["x"] > 2 * c.DAY) & (ev["x"] < cut)].sort_values("x").reset_index(drop=True)
        x = self.events["x"].to_numpy()
        raw = pd.Series(np.log(self.events["expiration_value"].to_numpy() / self.avg[x])).clip(-0.003, 0.003)
        known = np.full(cut, np.nan)
        known[x] = raw.ewm(halflife=16).mean().to_numpy()
        self.basis = pd.Series(known).ffill().fillna(0.0).to_numpy()
        self._fit_nudge()

    def _fit_nudge(self) -> None:
        """Expected return over the next minute given the last fifteen, fitted before August 2026.

        About 2% of the last minute's move carries on.  Left in, it would make every favourite look
        half a cent too cheap, because a favourite's hedge is always slightly behind the move.
        """
        lc, la = np.log(self.close), np.log(self.avg)
        n = len(lc)
        r = np.zeros(n)
        r[1:] = np.diff(lc)
        size = np.sqrt(np.nan_to_num(c._rolling_mean(r * r, c.DAY), nan=np.inf))
        z = np.zeros((n, 4))
        for j, (a, b) in enumerate(((0, 1), (1, 2), (2, 5), (5, 15))):
            i = np.arange(b, n)
            z[i, j] = np.clip((lc[i - a] - lc[i - b]) / size[i], -15, 15)
        rows = np.arange(2 * c.DAY, index_of(NUDGE_END) - 1)
        self.nudge_beta = {}
        for name, target in (("close", lc), ("avg", la)):
            y = np.clip((target[rows + 1] - lc[rows]) / size[rows], -15, 15)
            beta = np.linalg.lstsq(z[rows], y, rcond=None)[0]
            self.nudge_beta[name] = beta
            setattr(self, f"nudge_{name}", np.where(np.isfinite(size), z @ beta * np.where(np.isfinite(size), size, 0), 0))

    def move(self, t: np.ndarray, w: int) -> np.ndarray:
        """Move over the last w minutes in units of what the forecast made before it had expected."""
        level = self.vol.level[5 if w <= 5 else 15][t - w]
        season = self.vol.cum_season[t + 1] - self.vol.cum_season[t - w + 1]
        return np.log(self.close[t] / self.close[t - w]) / np.sqrt(level * season)

    def index_at(self, t: np.ndarray, x: np.ndarray) -> np.ndarray:
        """Best estimate of the settlement index at boundary t, basis known since the hour opened."""
        return self.close[t] * np.exp(self.basis[x - LIFE])

    def surprises(self, x: int, life: int) -> np.ndarray:
        """Unpredictable simple return of each of the last ``life`` minutes; the last one runs to the
        settlement average."""
        t = np.arange(x - life, x)
        nxt = np.append(self.close[t[1:]], self.avg[x])
        expected = np.append(self.nudge_close[t[:-1]], self.nudge_avg[t[-1]])
        return nxt / self.close[t] - 1.0 - expected

    def curve(self, x: int, life: int, strikes: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
        """Spot, variance, standardised distance and luck for every strike at boundaries x-life .. x-1."""
        t = np.arange(x - life, x)
        spot = self.index_at(t, np.full(life, x))
        var = self.vol.settlement_variance(t, np.full(life, x))
        z = (np.log(spot)[None, :] - np.log(strikes)[:, None]) / np.sqrt(var)[None, :]
        gain = unit_t_pdf(z, 5.0) / np.sqrt(var)[None, :] * self.surprises(x, life)[None, :]
        return spot, var, z, np.cumsum(gain[:, ::-1], axis=1)[:, ::-1]


def ladder_fit(strike: np.ndarray, mid: np.ndarray, spread: np.ndarray, nu: float) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Weighted straight line through T^-1(mid) against ln K, one fit per column (minute).

    Returns ln(centre), total standard deviation and the number of strikes used.
    """
    ok = (mid >= 0.03) & (mid <= 0.97) & (spread <= 0.05)
    z = unit_t_inv(np.where(ok, mid, 0.5), nu)
    w = np.where(ok, unit_t_pdf(z, nu) ** 2, 0.0)
    k = np.log(strike)[:, None]
    ref = k.mean()
    k = k - ref
    sw, sk, sz = w.sum(0), (w * k).sum(0), (w * z).sum(0)
    skk, skz = (w * k * k).sum(0), (w * k * z).sum(0)
    n = ok.sum(0)
    with np.errstate(all="ignore"):
        slope = (sw * skz - sk * sz) / (sw * skk - sk**2)
        icept = (sz - slope * sk) / sw
        sd = np.where((n >= 3) & (slope < 0), -1.0 / slope, np.nan)
    return ref + icept * sd, sd, n


# --------------------------------------------------------------------------- #
# Caches
# --------------------------------------------------------------------------- #


def cached(name: str, sources: list[Path], build) -> dict[str, pd.DataFrame]:
    """Named tables of ``build()``, reused until a source file or VERSION changes."""
    stamp = {"version": VERSION, "sources": {p.name: [p.stat().st_size, int(p.stat().st_mtime)] for p in sources}}
    ledger = CACHE / f"{name}.json"
    if ledger.exists():
        old = json.loads(ledger.read_text())
        if old["stamp"] == stamp and all((CACHE / f"{name}-{k}.parquet").exists() for k in old["tables"]):
            return {k: pd.read_parquet(CACHE / f"{name}-{k}.parquet") for k in old["tables"]}
    tables = build()
    for k, frame in tables.items():
        frame.to_parquet(CACHE / f"{name}-{k}.parquet", index=False)
    ledger.write_text(json.dumps({"stamp": stamp, "tables": list(tables)}))
    return tables


# --------------------------------------------------------------------------- #
# Sample 1: minute quotes
# --------------------------------------------------------------------------- #

QUOTE_SOURCES = [
    KALSHI / "kxbtcd_markets_recent.parquet",
    KALSHI / "kxbtcd_candles_1m_recent.parquet",
    KALSHI / "kxbtcd_events.parquet",
    c.DATA / "spot/bitstamp_btcusd_1m.parquet",
]
FIELDS = {
    "bid": "yes_bid_close",
    "ask": "yes_ask_close",
    "vol": "volume",
    "bid_hi": "yes_bid_high",
    "ask_lo": "yes_ask_low",
    "low": "price_low",
    "high": "price_high",
}


def build_quotes(state: State) -> dict[str, pd.DataFrame]:
    """``panel``: one row per event, tradable strike and minute left.  ``order``: worst inversion of the
    ladder per event and minute.  ``volume``: contracts per event, minute and distance from spot."""
    m = pd.read_parquet(KALSHI / "kxbtcd_markets_recent.parquet", filters=[("close_time", "<", c.HOLDOUT_HOURLY)])
    m = m[(m["close_time"] - m["open_time"]) == LIFE * MIN]
    m = m.assign(x=c.minute_index(m["close_time"]))
    q = pd.read_parquet(
        KALSHI / "kxbtcd_candles_1m_recent.parquet",
        filters=[("event_ticker", "in", m["event_ticker"].unique().tolist())],
        columns=["ticker", "event_ticker", "ts", *FIELDS.values()],
    )
    q["t"] = c.minute_index(q["ts"])
    q = q.merge(m[["ticker", "floor_strike", "x"]], on="ticker")
    q["col"] = LIFE - 1 - (q["x"] - q["t"])
    q = q[q["col"].between(0, 59)]
    by_event = dict(tuple(q.groupby("event_ticker")))
    panel, order, volume = [], [], []
    for number, (name, g) in enumerate(m.groupby("event_ticker")):
        x, value = int(g["x"].iloc[0]), float(g["expiration_value"].iloc[0])
        h = by_event[name]
        t = x - LEFT
        near = state.index_at(t, np.full(59, x))
        strikes = np.sort(g.loc[g["floor_strike"].between(near.min() * 0.93, near.max() * 1.07), "floor_strike"].to_numpy())
        have = np.isin(strikes, h["floor_strike"].unique())
        row, col = np.searchsorted(strikes, h["floor_strike"].to_numpy()), h["col"].to_numpy()
        inside = (row < len(strikes)) & np.isin(h["floor_strike"].to_numpy(), strikes)
        grid = {}
        for k, src in FIELDS.items():
            grid[k] = np.full((len(strikes), 60), np.nan)
            grid[k][row[inside], col[inside]] = h[src].to_numpy()[inside]
        for k in ("bid", "ask"):
            grid[k] = pd.DataFrame(grid[k]).ffill(axis=1).to_numpy()
        vol = np.nan_to_num(grid["vol"])
        spot, var, z, luck = state.curve(x, 59, strikes)

        # contradictions between strikes: a higher strike must never be dearer than a lower one
        b, a = grid["bid"][have][:, :59], np.where(grid["ask"][have][:, :59] > 0, grid["ask"][have][:, :59], np.nan)
        low_ask = np.fmin.accumulate(np.where(np.isnan(a), np.inf, a), axis=0)[:-1]
        low_cost = np.fmin.accumulate(np.where(np.isnan(a), np.inf, a + c.taker_fee(np.nan_to_num(a))), axis=0)[:-1]
        gross = np.nan_to_num(b[1:], nan=-1.0) - low_ask
        net = np.nan_to_num(b[1:] - c.taker_fee(np.nan_to_num(b[1:])), nan=-1.0) - low_cost
        order.append(pd.DataFrame({"event": number, "x": x, "left": LEFT, "gross": gross.max(0), "net": net.max(0)}))

        dist = np.abs(np.log(strikes)[:, None] - np.log(spot)[None, :]) / np.sqrt(var)[None, :]
        mid_now = (grid["bid"][:, :59] + grid["ask"][:, :59]) / 2
        cell = pd.DataFrame(
            {
                "left": np.tile(LEFT, len(strikes)),
                "steps": np.minimum(np.abs(strikes[:, None] - spot[None, :]) // 100, 20).ravel(),
                "sds": np.minimum(dist // 0.5 * 0.5, 4).ravel(),
                "price": np.where(np.isnan(mid_now), -1, np.maximum(mid_now, 1 - mid_now)).ravel(),
                "contracts": vol[:, 1:].ravel(),
            }
        )
        cell = cell[cell["contracts"] > 0]
        cell["price"] = np.digitize(cell["price"], (0.5, 0.65, 0.8, 0.9, 0.95, 0.99))
        volume.append(cell.groupby(["left", "steps", "sds", "price"], as_index=False)["contracts"].sum().assign(event=number, x=x))

        fits = {}
        mid, wide = (grid["bid"] + grid["ask"]) / 2, grid["ask"] - grid["bid"]
        for nu in NUS:
            fits[nu] = ladder_fit(strikes[have], mid[have], wide[have], nu)
        # put back the strikes the archive left out: ladder curve, scaled to meet the last quoted strike
        ln_c, sd, _ = fits[5.0]
        with np.errstate(all="ignore"):
            model = c.student_cdf((ln_c[None, :] - np.log(strikes)[:, None]) / sd[None, :], 5.0)
            first, last = np.flatnonzero(have)[[0, -1]]
            above, below = np.arange(len(strikes)) > last, np.arange(len(strikes)) < first
            est = np.where(above[:, None], model * mid[last] / model[last], 1 - (1 - model) * (1 - mid[first]) / (1 - model[first]))
            est = np.where(np.isnan(est) | (est <= 0), 0.0, est)
            est_ask = np.clip(np.floor(est * 100) / 100 + 0.01, 0.01, 1.0)
        gone = (above | below)[:, None]
        for k, v in (("ask", est_ask), ("bid", est_ask - 0.01)):
            grid[k] = np.where(gone, v, grid[k])

        bid, ask = grid["bid"], grid["ask"]
        keep = ((bid[:, :59] >= 0.01) & (ask[:, :59] <= 0.99)).ravel()
        n = len(strikes)
        f = {
            "bid": bid[:, :59],
            "ask": ask[:, :59],
            "bid1": bid[:, 1:],
            "ask1": ask[:, 1:],
            "bid_hi1": np.where(np.isnan(grid["bid_hi"][:, 1:]), bid[:, :59], grid["bid_hi"][:, 1:]),
            "ask_lo1": np.where(np.isnan(grid["ask_lo"][:, 1:]), ask[:, :59], grid["ask_lo"][:, 1:]),
            "low1": grid["low"][:, 1:],
            "high1": grid["high"][:, 1:],
            "vol1": vol[:, 1:],
            "luck": luck,
            "luck1": np.column_stack([luck[:, 1:], np.zeros(n)]),
            "luck4": np.column_stack([luck[:, 4:], np.zeros((n, 4))]),
            "strike": np.repeat(strikes[:, None], 59, 1),
            "have": np.repeat(have[:, None], 59, 1),
            "left": np.repeat(LEFT[None, :], n, 0),
            "spot": np.repeat(spot[None, :], n, 0),
            "var": np.repeat(var[None, :], n, 0),
        }
        for nu in NUS:
            f[f"ln_c{nu:.0f}"] = np.repeat(fits[nu][0][None, :59], n, 0)
            f[f"sd{nu:.0f}"] = np.repeat(fits[nu][1][None, :59], n, 0)
        frame = pd.DataFrame({k: v.ravel()[keep] for k, v in f.items()})
        frame["event"], frame["x"], frame["value"] = number, x, value
        panel.append(frame)
    p = pd.concat(panel, ignore_index=True)
    p["y"] = (p["value"] > p["strike"]).astype(float)
    p["left"] = p["left"].astype(int)
    p["have"] = p["have"].astype(bool)
    p["day"] = (p["x"] - LIFE) // c.DAY
    p["half"] = np.where(p["x"] <= index_of(SPLIT_QUOTES), "27 Nov-6 Dec", "7-16 Dec")
    return {"panel": p, "order": pd.concat(order, ignore_index=True), "volume": pd.concat(volume, ignore_index=True)}


# --------------------------------------------------------------------------- #
# Sample 2: random prints, and both products inside the same seconds
# --------------------------------------------------------------------------- #


def slice_sources() -> list[Path]:
    return sorted((KALSHI / "exchange/slices").glob("part-*.parquet")) + [KALSHI / "kxbtc15m_markets.parquet", *QUOTE_SOURCES[2:]]


def build_prints(state: State) -> dict[str, pd.DataFrame]:
    """``ladder``: every sampled print of a one-hour ladder event with its result.
    ``quarter``: prints of 15-minute windows closing on the hour in the same instants."""
    raw = exchange_sample.load_slices()
    raw["price"] = raw["yes_mills"] / 1000
    f = raw[raw["series"] == "KXBTCD"].copy()
    f["event_ticker"] = f["ticker"].str.rsplit("-", n=1).str[0]
    f["strike"] = f["ticker"].str.rsplit("-T", n=1).str[1].astype(float)
    f = f.merge(state.events[["event_ticker", "x", "close_time", "expiration_value"]], on="event_ticker")
    f = f[f["time"] < f["close_time"]].reset_index(drop=True)
    f["y"] = (f["expiration_value"] > f["strike"]).astype(float)
    f["left"] = (f["close_time"] - f["time"]).dt.total_seconds() / 60
    f["t0"] = c.minute_index(f["time"])  # boundary just before the print
    f["luck"], f["luck4"], f["model"] = _luck_after(state, f)
    f["day"] = (f["x"] - LIFE) // c.DAY
    f["half"] = np.where(f["time"] < SPLIT_PRINTS, "August", "Sep-15 Nov")
    keep = ["at", "time", "event_ticker", "x", "strike", "price", "count", "taker_yes", "y", "left", "luck", "luck4", "model", "day", "half"]

    m = pd.read_parquet(
        KALSHI / "kxbtc15m_markets.parquet",
        columns=["ticker", "strike", "close_time", "result", "expiration_value"],
        filters=[("close_time", "<=", c.HOLDOUT_15M)],
    )
    q = raw[raw["series"] == "KXBTC15M"].merge(m, on="ticker")
    q = q[(q["close_time"].dt.minute == 0) & (q["time"] < q["close_time"])].reset_index(drop=True)
    q["x"] = c.minute_index(q["close_time"])
    q["y"] = (q["expiration_value"] >= q["strike"]).astype(float)
    q["left"] = (q["close_time"] - q["time"]).dt.total_seconds() / 60
    q["t0"] = c.minute_index(q["time"])
    q["luck"], q["luck4"], q["model"] = _luck_after(state, q)
    q["day"] = (q["x"] - LIFE) // c.DAY
    q["half"] = np.where(q["time"] < SPLIT_PRINTS, "August", "Sep-15 Nov")
    cols = [k for k in keep if k != "event_ticker"]
    q = q[["ticker", *cols]]
    return {"ladder": f[keep], "quarter": q, "ticks": _ticks(f[keep], q)}


def _ticks(ladder: pd.DataFrame, quarter: pd.DataFrame, step: float = 0.25) -> pd.DataFrame:
    """Both products on a quarter-second clock inside each random instant.

    ``a_*`` is the price of the last taker buy (the ask as far as anybody can tell), ``b_*`` of the last
    taker sell, ``age*`` their age in seconds; q is the 15-minute contract, lo and hi the ladder strikes
    around its strike.  ``luck4`` starts three to four minutes after the instant ends."""
    near = dict(tuple(ladder[ladder["left"] <= 15].groupby("at")))
    out = []
    for at, q in quarter.groupby("at"):
        x, k15 = q["x"].iloc[0], q["strike"].iloc[0]
        lad = near.get(at)
        lad = lad[lad["x"] == x] if lad is not None else None
        if lad is None or lad.empty:
            continue
        below, above = lad["strike"][lad["strike"] + 0.01 <= k15], lad["strike"][lad["strike"] + 0.01 > k15]
        if below.empty or above.empty:
            continue
        zero = q["time"].min()
        clock = np.arange(0.0, (max(q["time"].max(), lad["time"].max()) - zero).total_seconds(), step)
        d = {"at": at, "x": x, "day": q["day"].iloc[0], "half": q["half"].iloc[0], "sec": clock}
        d |= {"left": q["left"].max() - clock / 60, "k15": k15, "k_lo": below.max(), "k_hi": above.min()}
        d |= {"y": q["y"].iloc[0], "luck4": q.sort_values("time")["luck4"].iloc[-1]}
        for tag, f in (("q", q), ("lo", lad[lad["strike"] == below.max()]), ("hi", lad[lad["strike"] == above.min()])):
            for side, flag in (("a", True), ("b", False)):
                g = f[f["taker_yes"] == flag].sort_values("time")
                sec = (g["time"] - zero).dt.total_seconds().to_numpy()
                i = np.searchsorted(sec, clock, side="right") - 1
                price, age = np.full(len(clock), np.nan), np.full(len(clock), np.inf)
                seen = i >= 0
                price[seen], age[seen] = g["price"].to_numpy()[i[seen]], clock[seen] - sec[i[seen]]
                d[f"{side}_{tag}"], d[f"age{side}_{tag}"] = price, age
        out.append(pd.DataFrame(d))
    t = pd.concat(out, ignore_index=True)
    t["share"] = (t["k15"] - t["k_lo"] - 0.01) / (t["k_hi"] - t["k_lo"])
    return t[(t["k_hi"] - t["k_lo"]) <= 101].reset_index(drop=True)


def _luck_after(state: State, f: pd.DataFrame) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Luck counted from one to two minutes after each print and from three to four minutes after it (four
    minutes after our spot was read), and our odds at the boundary before the print."""
    luck, luck4, model = np.zeros(len(f)), np.zeros(len(f)), np.full(len(f), np.nan)
    for x, g in f.groupby("x"):
        ks, inv = np.unique(g["strike"].to_numpy(), return_inverse=True)
        _, _, z, path = state.curve(int(x), LIFE, ks)
        path = np.column_stack([path, np.zeros((len(ks), 5))])
        j = (g["t0"].to_numpy() + 1 - (int(x) - LIFE)).clip(0, LIFE)
        luck[g.index], luck4[g.index] = path[inv, j + 1], path[inv, j + 3]
        model[g.index] = c.student_cdf(z[inv, (j - 1).clip(0, LIFE - 1)], 5.0)
    return luck, luck4, model


# --------------------------------------------------------------------------- #
# Sample 3: the 15-minute window that closes on the hour, minute quotes
# --------------------------------------------------------------------------- #

PAIR_SOURCES = [KALSHI / "kxbtc15m_markets.parquet", KALSHI / "kxbtc15m_candles_1m.parquet", *QUOTE_SOURCES]


def build_pairs(state: State) -> dict[str, pd.DataFrame]:
    """Quotes of the 15-minute contract and of the two ladder strikes around its strike, 14..1 minutes left."""
    lad = pd.read_parquet(KALSHI / "kxbtcd_markets_recent.parquet", filters=[("close_time", "<=", c.HOLDOUT_15M)])
    lad = lad[(lad["close_time"] - lad["open_time"]) == LIFE * MIN]
    lad = lad.assign(x=c.minute_index(lad["close_time"]))
    m = pd.read_parquet(
        KALSHI / "kxbtc15m_markets.parquet",
        columns=["ticker", "strike", "close_time", "expiration_value"],
        filters=[("close_time", "<=", c.HOLDOUT_15M), ("close_time", ">=", lad["close_time"].min())],
    )
    m["x"] = c.minute_index(m["close_time"])
    m = m[m["x"].isin(lad["x"].unique())]
    k = pd.read_parquet(KALSHI / "kxbtc15m_candles_1m.parquet", filters=[("ticker", "in", m["ticker"].tolist())])
    k["t"] = c.minute_index(k["end_period_ts"])
    k = k.merge(m[["ticker", "strike", "x", "expiration_value"]], on="ticker")
    k["left"] = k["x"] - k["t"]
    k = k.loc[k["left"].between(1, 14), ["ticker", "x", "left", "strike", "expiration_value", "yes_bid_close", "yes_ask_close"]]
    k.columns = ["ticker", "x", "left", "k15", "value", "bid", "ask"]
    lq = pd.read_parquet(
        KALSHI / "kxbtcd_candles_1m_recent.parquet",
        filters=[("event_ticker", "in", lad["event_ticker"].unique().tolist())],
        columns=["ticker", "ts", "yes_bid_close", "yes_ask_close"],
    )
    lq["t"] = c.minute_index(lq["ts"])
    lq = lq.merge(lad[["ticker", "floor_strike", "x"]], on="ticker")
    lq["left"] = lq["x"] - lq["t"]
    wide = lq[lq["left"].between(1, 59)].pivot_table(index=["x", "floor_strike"], columns="left", values=["yes_bid_close", "yes_ask_close"])
    rows = []
    for (ticker, x, k15, value), g in k.groupby(["ticker", "x", "k15", "value"]):
        g = g.sort_values("left", ascending=False)
        block = wide.loc[x]
        ks = block.index.to_numpy()
        up = int(np.searchsorted(ks + 0.01, k15, side="right"))  # first strike above the 15-minute strike
        if up in (0, len(ks)):
            continue
        full = {s: block[s].reindex(columns=range(59, 0, -1)).ffill(axis=1) for s in ("yes_bid_close", "yes_ask_close")}
        lf = g["left"].to_numpy()
        _, _, _, luck = state.curve(int(x), 14, np.array([k15, ks[up - 1], ks[up]]))
        out = {"ticker": ticker, "x": x, "left": lf, "k15": k15, "value": value, "bid": g["bid"].to_numpy(), "ask": g["ask"].to_numpy()}
        for tag, i in (("lo", up - 1), ("hi", up)):
            out[f"k_{tag}"] = ks[i]
            out[f"bid_{tag}"] = full["yes_bid_close"].iloc[i][lf].to_numpy()
            out[f"ask_{tag}"] = full["yes_ask_close"].iloc[i][lf].to_numpy()
        out["luck"], out["luck_lo"], out["luck_hi"] = np.column_stack([luck, np.zeros(3)])[:, 14 - lf + 1]
        rows.append(pd.DataFrame(out))
    p = pd.concat(rows, ignore_index=True)
    p["y"] = (p["value"] >= p["k15"]).astype(float)
    p["day"] = (p["x"] - LIFE) // c.DAY
    p["share"] = (p["k15"] - p["k_lo"] - 0.01) / (p["k_hi"] - p["k_lo"])
    same = p.groupby("ticker")
    p["bid1"], p["ask1"] = same["bid"].shift(-1), same["ask"].shift(-1)
    return {"pairs": p}


# --------------------------------------------------------------------------- #
# Printing and statistics
# --------------------------------------------------------------------------- #

OUT: list[str] = []


def say(text: str = "") -> None:
    print(text)
    OUT.append(text)


def show(title: str, frame: pd.DataFrame | list[dict]) -> None:
    f = pd.DataFrame(frame)
    say(f"\n### {title}\n")
    say("| " + " | ".join(map(str, f.columns)) + " |")
    say("|" + "---|" * len(f.columns))
    for r in f.itertuples(index=False):
        say("| " + " | ".join("" if v is None or v != v else str(v) for v in r) + " |")


def tried(what: str, n: int) -> None:
    TRIED[what] = TRIED.get(what, 0) + n


def stat(v: np.ndarray, g: pd.DataFrame, weight: np.ndarray | None = None) -> tuple[float, float, float]:
    """Mean, 95% margin and t, from the larger of day- and hour-clustered errors.

    With ``weight`` it is a ratio of sums (contract-weighted) with the matching ratio-estimator error."""
    v = np.asarray(v, dtype=float)
    if len(v) == 0:
        return np.nan, np.nan, np.nan
    if weight is None:
        fits = [c.clustered(v, g[k].to_numpy()) for k in ("day", "x")]
        mean, se, units = fits[0]["mean"], max(f["se"] for f in fits), min(f["days"] for f in fits)
    else:
        w = np.asarray(weight, dtype=float)
        mean = (v * w).sum() / w.sum()
        ses, units = [], len(v)
        for k in ("day", "x"):
            sums = pd.Series((v - mean) * w).groupby(g[k].to_numpy()).sum().to_numpy()
            ses.append(np.sqrt((sums**2).sum() * len(sums) / max(len(sums) - 1, 1)) / w.sum())
            units = min(units, len(sums))
        se = max(ses)
    margin = sps.t.ppf(0.975, max(units - 1, 1)) * se
    return mean, margin, mean / se if se > 0 else np.nan


def cents(v: np.ndarray, g: pd.DataFrame, weight: np.ndarray | None = None, t: bool = False) -> str:
    if len(g) == 0:
        return ""
    mean, margin, ratio = stat(v, g, weight)
    hours = g["x"].nunique()
    if hours < FEW:
        return f"{100 * mean:+.1f} (only {hours} h)"
    return f"{100 * mean:+.2f} ±{100 * margin:.2f}" + (f" (t {ratio:+.1f})" if t else "")


def ols(x: np.ndarray, y: np.ndarray, cluster: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Least squares with cluster-robust standard errors."""
    beta = np.linalg.lstsq(x, y, rcond=None)[0]
    score = pd.DataFrame(x * (y - x @ beta)[:, None]).groupby(cluster).sum().to_numpy()
    inv = np.linalg.inv(x.T @ x)
    return beta, np.sqrt(np.diag(inv @ (score.T @ score) @ inv) * len(score) / max(len(score) - 1, 1))


def fold(d: pd.DataFrame) -> pd.DataFrame:
    """Turn every strike so that the favourite is the reference side."""
    mid = (d["bid"] + d["ask"]) / 2
    fav = (mid >= 0.5).to_numpy()
    o = d.copy()
    o["pf"] = np.where(fav, mid, 1 - mid)  # favourite's mid
    o["af"] = np.where(fav, d["ask"], 1 - d["bid"])  # price of buying the favourite
    o["al"] = np.where(fav, 1 - d["bid"], d["ask"])  # price of buying the longshot
    won, luck = np.where(fav, d["y"], 1 - d["y"]), np.where(fav, d["luck1"], -d["luck1"])
    o["gap_raw"], o["gap"] = won - o["pf"], won - luck - o["pf"]
    o["fav_raw"] = won - o["af"] - c.taker_fee(o["af"])
    o["fav"] = o["fav_raw"] - luck
    o["long_raw"] = 1 - won - o["al"] - c.taker_fee(o["al"])
    o["long"] = o["long_raw"] + luck
    return o


def sides(d: pd.DataFrame) -> pd.DataFrame:
    """Both purchases a taker can make at every quote: YES at the ask, NO at one minus the bid."""
    yes = pd.DataFrame({"paid": d["ask"], "paid_later": d["ask1"], "won": d["y"], "luck": d["luck1"]})
    no = pd.DataFrame({"paid": 1 - d["bid"], "paid_later": 1 - d["bid1"], "won": 1 - d["y"], "luck": -d["luck1"]})
    keys = d[["x", "day", "half", "left", "have"]]
    o = pd.concat([pd.concat([yes, keys], axis=1), pd.concat([no, keys], axis=1)], ignore_index=True)
    o["fee"] = c.taker_fee(o["paid"])
    o["gross"] = o["won"] - o["luck"] - o["paid"]
    o["net"], o["net_raw"] = o["gross"] - o["fee"], o["won"] - o["paid"] - o["fee"]
    return o


def banded(v: pd.Series, edges: tuple[float, ...]) -> pd.Series:
    names = [f"{100 * a:g}-{100 * b:g}c" for a, b in zip(edges[:-1], edges[1:])]
    return pd.cut(v.round(4), edges, labels=names)


# --------------------------------------------------------------------------- #
# 0. Is the measuring device honest?
# --------------------------------------------------------------------------- #


def check_luck(state: State) -> None:
    """Average luck of made-up strikes in every hour since the volatility forecast exists: must be zero."""
    first = -(-(state.vol.first + 2 * c.DAY) // LIFE) * LIFE
    xs = np.arange(first, len(state.close) - 1, LIFE)
    t = xs[:, None] - LIFE + np.arange(LIFE)
    spot = state.close[t]
    var = np.stack([state.vol.settlement_variance(t[:, j], xs) for j in range(LIFE)], axis=1)
    move = np.column_stack([spot[:, 1:], state.avg[xs]]) / spot - 1
    expected = np.column_stack([state.nudge_close[t[:, :-1]], state.nudge_avg[t[:, -1]]])
    g = pd.DataFrame({"x": xs, "day": (xs - LIFE) // c.DAY})
    rows = []
    for z0 in (0.4, 0.7, 1.0, 1.4, 2.0):
        r = {"favourite's odds": f"{100 * c.student_cdf(np.array([z0]), 5.0)[0]:.0f}%", "hours": len(xs)}
        sums = {}
        for sign in (1, -1):  # spot above the strike (YES is the favourite), then below it
            strike = spot[:, 0] * np.exp(-sign * z0 * np.sqrt(var[:, 0]))
            delta = unit_t_pdf(np.log(spot / strike[:, None]) / np.sqrt(var), 5.0) / np.sqrt(var)
            won = (state.avg[xs] > strike) == (sign > 0)
            for name, step in (("used", move - expected), ("uncorrected", move)):
                sums[name] = sums.get(name, 0) + sign * (delta * step).sum(1) / 2
            sums["noise"] = sums.get("noise", 0) + np.var(won - sign * (delta * (move - expected)).sum(1)) / 2
            sums["raw noise"] = sums.get("raw noise", 0) + np.var(won.astype(float)) / 2
        r["average luck, as used here"] = cents(sums["used"], g, t=True)
        r["without removing the momentum of spot"] = cents(sums["uncorrected"], g, t=True)
        r["noise per contract, raw"] = f"{100 * np.sqrt(sums['raw noise']):.0f}c"
        r["noise with luck taken out"] = f"{100 * np.sqrt(sums['noise']):.0f}c"
        rows.append(r)
    show("0a. Check of the measuring device on every hour since November 2025 (average luck should be zero; cents)", rows)


def check_lag(p: pd.DataFrame, state: State) -> None:
    """Does the centre of Kalshi's ladder know where our spot goes next?  Decides from when luck is counted."""
    e = p.drop_duplicates(["event", "left"])
    e = e[e["ln_c5"].notna() & (e["left"] >= 8)]
    gap, t = (e["ln_c5"] - np.log(e["spot"])).to_numpy(), (e["x"] - e["left"]).to_numpy()
    x = np.column_stack([np.ones(len(e)), gap])
    row = {"distance between the two, one standard deviation": f"{1e4 * gap.std():.1f} bp"}
    for k in range(7):
        r = np.log(state.close[t + k + 1] / state.close[t + k]) - state.nudge_close[t + k]
        beta, se = ols(x, r, e["day"].to_numpy())
        row[f"minute {k + 1}"] = f"{beta[1]:.0%} (t {beta[1] / se[1]:.1f})"
    show("0b. Our spot runs behind Kalshi: share of the distance to the centre of Kalshi's ladder that our spot makes up in each following minute", [row])


# --------------------------------------------------------------------------- #
# 1. Is Kalshi's price right?
# --------------------------------------------------------------------------- #


def calibration_quotes(p: pd.DataFrame) -> None:
    f = fold(p[p["left"].isin(TEN)])
    seen = f[f["have"]]
    rows = []
    for key in (*TEN, "all ten"):
        g, gi = (seen, f) if key == "all ten" else (seen[seen["left"] == key], f[f["left"] == key])
        mid = (g["bid"] + g["ask"]) / 2
        rows.append(
            {
                "minutes left": key,
                "strikes": len(g),
                "spread": f"{100 * (g['ask'] - g['bid']).mean():.2f}",
                "YES mid too low by, raw": cents(g["y"] - mid, g),
                "YES mid too low by": cents(g["y"] - g["luck1"] - mid, g),
                "favourite mid too low by, raw": cents(g["gap_raw"], g),
                "favourite mid too low by": cents(g["gap"], g),
                "same, missing strikes put back": cents(gi["gap"], gi),
                "buy favourite, net": cents(g["fav"], g),
                "buy longshot, net": cents(g["long"], g),
            }
        )
    show("1a. Quotes: is the mid right? By minutes left (cents, luck taken out unless marked raw)", rows)
    rows = []
    f["band"] = banded(f["pf"], (0.5, 0.65, 0.8, 0.9, 0.95, 0.99))
    for b, gi in f.groupby("band", observed=True):
        g = gi[gi["have"]]
        rows.append(
            {
                "favourite's mid": b,
                "strikes": len(g),
                "mean mid": f"{100 * g['pf'].mean():.1f}",
                "won, raw %": f"{100 * (g['pf'] + g['gap_raw']).mean():.1f}",
                "fair %": f"{100 * (g['pf'] + g['gap']).mean():.1f}",
                "favourite mid too low by, raw": cents(g["gap_raw"], g),
                "favourite mid too low by": cents(g["gap"], g),
                "same, missing strikes put back": cents(gi["gap"], gi),
                "buy favourite, net raw": cents(g["fav_raw"], g),
                "buy favourite, net": cents(g["fav"], g, t=True),
                "buy longshot, net": cents(g["long"], g, t=True),
            }
        )
    show("1b. Quotes: by price of the favourite, the ten decision times together", rows)

    s = sides(p[p["left"].isin(TEN)])
    s["band"] = banded(s["paid"], PAID_BANDS)
    rows = []
    for b, gi in s.groupby("band", observed=True):
        g = gi[gi["have"]]
        half = {h: cents(u["net"], u) for h, u in g.groupby("half")}
        rows.append(
            {
                "price paid": b,
                "purchases": len(g),
                "mean paid": f"{100 * g['paid'].mean():.1f}",
                "worth, raw": f"{100 * g['won'].mean():.1f}",
                "worth": f"{100 * (g['won'] - g['luck']).mean():.1f}",
                "fee": f"{100 * g['fee'].mean():.2f}",
                "net raw": cents(g["net_raw"], g),
                "net": cents(g["net"], g, t=True),
                "net, missing strikes put back": cents(gi["net"], gi),
                **half,
            }
        )
    show("1c. Quotes: calibration of the price actually paid (YES at the ask, NO at 100 minus the bid)", rows)
    grid, best = [], []
    g0 = s[s["have"]]
    for b, u in g0.groupby("band", observed=True):
        r = {"price paid": b}
        for left in TEN:
            g = u[u["left"] == left]
            r[f"{left} min"] = cents(g["net"], g) if g["x"].nunique() >= 20 else ""
            if g["x"].nunique() >= 20:
                tried("1 price band x minutes left, quotes", 1)
                m, w, t = stat(g["net"], g)
                best.append({"price paid": b, "minutes left": left, "hours": g["x"].nunique(), "net": f"{100 * m:+.2f} ±{100 * w:.2f}", "t": round(t, 1), "net raw": cents(g["net_raw"], g), **{h: cents(k["net"], k) for h, k in g.groupby("half")}, "_": t})
        grid.append(r)
    show("1d. Quotes: net cents of every price band at every decision time", grid)
    top = pd.DataFrame(best).sort_values("_", ascending=False).head(6).drop(columns="_")
    show(f"1e. The six best of those {len(best)} cells", top)


def best_cell_elsewhere(p: pd.DataFrame) -> None:
    """The one cell of table 1d that looks like money: a minute later, next door, and in the sister market."""
    s = sides(p[p["have"]])
    s["net_later"] = s["won"] - s["luck"] - s["paid_later"] - c.taker_fee(s["paid_later"].clip(0, 1))
    s["raw_later"] = s["net_later"] + s["luck"]
    m = pd.read_parquet(c.STUDY / "m15_dev.parquet", columns=["x", "k", "y", "bid", "ask", "close_time"], filters=[("close_time", "<=", c.HOLDOUT_15M)])
    m = m[m["bid"].notna() & m["ask"].notna() & (m["k"] == 13)]
    keys = {"x": m["x"], "day": (m["x"] - 15) // c.DAY, "hour": m["close_time"].dt.minute == 0}
    both = [pd.DataFrame({"paid": m["ask"], "won": m["y"], **keys}), pd.DataFrame({"paid": 1 - m["bid"], "won": 1 - m["y"], **keys})]
    quarter = pd.concat(both, ignore_index=True)
    quarter["raw"] = quarter["won"] - quarter["paid"] - c.taker_fee(quarter["paid"])

    def cell(lo: float, hi: float, left: int) -> pd.DataFrame:
        return s[(s["left"] == left) & (s["paid"] > lo) & (s["paid"] <= hi)]

    rows = []
    for name, lo, hi, left in (("the cell itself", 0.8, 0.9, 2), ("one minute earlier", 0.8, 0.9, 3), ("one minute closer to the end", 0.8, 0.9, 1), ("5 cents cheaper", 0.75, 0.8, 2), ("5 cents dearer", 0.9, 0.95, 2)):
        g = cell(lo, hi, left)
        rows.append({"purchase": f"ladder, {100 * lo:.0f}-{100 * hi:.0f}c, {left} min left: {name}", "hours": g["x"].nunique(), "net raw": cents(g["net_raw"], g, t=True), "net": cents(g["net"], g, t=True)})
    g = cell(0.8, 0.9, 2)
    g = g[g["paid_later"].between(0.01, 0.99)]
    rows.insert(1, {"purchase": "ladder, the cell itself, bought one minute later", "hours": g["x"].nunique(), "net raw": cents(g["raw_later"], g, t=True), "net": cents(g["net_later"], g, t=True)})
    g = quarter[(quarter["paid"] > 0.8) & (quarter["paid"] <= 0.9)]
    for name, u in (("all windows since 3 September", g), ("windows that close on the hour", g[g["hour"]])):
        rows.append({"purchase": f"15-minute contract, 80-90c, 2 min left: {name}", "hours": u["x"].nunique(), "net raw": cents(u["raw"], u, t=True), "net": ""})
    tried("1 the best cell elsewhere", len(rows) - 1)
    show("1f. Is the best cell real? The same purchase a minute later, next door and in the 15-minute market", rows)


def calibration_prints(f: pd.DataFrame) -> pd.DataFrame:
    f = f.copy()
    side = f["taker_yes"].to_numpy()
    f["paid"] = np.where(side, f["price"], 1 - f["price"])
    f["fee"] = c.taker_fee(f["paid"])
    won, luck = np.where(side, f["y"], 1 - f["y"]), np.where(side, f["luck"], -f["luck"])
    f["gross_raw"], f["gross"] = won - f["paid"], won - luck - f["paid"]
    f["net_raw"], f["net"] = f["gross_raw"] - f["fee"], f["gross"] - f["fee"]
    f["net4"] = f["net_raw"] - np.where(side, f["luck4"], -f["luck4"])  # for rules that use our spot
    f["band"] = banded(f["paid"], PAID_BANDS)

    def line(name: str, g: pd.DataFrame) -> dict:
        w = g["count"].to_numpy()
        return {
            "taker bought": name,
            "prints": len(g),
            "hours": g["x"].nunique(),
            "contracts": f"{w.sum():,.0f}",
            "mean paid": f"{100 * g['paid'].mean():.1f}",
            "gross raw": cents(g["gross_raw"], g),
            "gross": cents(g["gross"], g),
            "fee": f"{100 * g['fee'].mean():.2f}",
            "net": cents(g["net"], g, t=True),
            "net, per contract": cents(g["net"], g, w),
            **{h: cents(u["net"], u) for h, u in g.groupby("half")},
        }

    rows = [line("everything", f)]
    rows += [line(f"at {b}", g) for b, g in f.groupby("band", observed=True)]
    fav = f["paid"] >= 0.5
    rows += [line("favourites (50c and up)", f[fav]), line("longshots (below 50c)", f[~fav])]
    rows += [line("YES", f[side]), line("NO", f[~side])]
    show("1g. Random prints, 1 August to 15 November: what takers paid against what it was worth", rows)
    tried("1 price band, prints", 14)
    rows = []
    f["when"] = pd.cut(f["left"], (0, 1, 3, 5, 10, 15, 20, 30, 45, 60))
    for w, g in f.groupby("when", observed=True):
        a, b = g[g["paid"] >= 0.5], g[g["paid"] < 0.5]
        rows.append(
            {
                "minutes left": f"{w.left:g}-{w.right:g}",
                "prints": len(g),
                "hours": g["x"].nunique(),
                "all takers, net": cents(g["net"], g),
                "favourites taken, net raw": cents(a["net_raw"], a),
                "favourites taken, net": cents(a["net"], a, t=True),
                "longshots taken, net": cents(b["net"], b, t=True),
            }
        )
    show("1h. Random prints by minutes left", rows)
    tried("1 minutes left x side, prints", 18)
    return f


def mids(taken: pd.DataFrame) -> pd.DataFrame:
    """The mid in August to November: strikes bought and sold by takers inside the same random instant."""
    k = ["at", "strike"]
    buys, sells = (taken[taken["taker_yes"] == f].sort_values("time").groupby(k, as_index=False).last() for f in (True, False))
    m = buys.merge(sells[[*k, "price"]], on=k, suffixes=("", "_sold"))
    m["mid"] = (m["price"] + m["price_sold"]) / 2
    return m[(m["price"] - m["price_sold"]).between(-0.03, 0.06) & m["mid"].between(0.01, 0.99)].copy()


def one_each(taken: pd.DataFrame) -> pd.DataFrame:
    """One purchase per random instant, strike and side, so that a busy second does not count a hundred times."""
    return taken.sort_values("time").groupby(["at", "strike", "taker_yes"], as_index=False).last()


def four_periods(p: pd.DataFrame, taken: pd.DataFrame) -> None:
    """The same cells in both samples; one purchase per instant, strike and side in the prints."""
    one = one_each(taken)
    s = sides(p[p["have"]])
    rows, passed = [], 0
    for lo, hi in ((1, 5), (5, 15), (15, 30), (30, 59)):
        for a, b in ((0.01, 0.10), (0.10, 0.35), (0.35, 0.5), (0.5, 0.65), (0.65, 0.9), (0.9, 0.99)):
            u = one[(one["left"] > lo) & (one["left"] <= hi) & (one["paid"] > a) & (one["paid"] <= b)]
            v = s[(s["left"] > lo) & (s["left"] <= hi) & (s["paid"] > a) & (s["paid"] <= b)]
            parts = [u[u["half"] == "August"], u[u["half"] == "Sep-15 Nov"], v[v["half"] == "27 Nov-6 Dec"], v[v["half"] == "7-16 Dec"]]
            good = all(len(k) and k["net"].mean() > 0 for k in parts)
            passed += good
            tried("1 price band x minutes left, four periods", 1)
            rows.append(
                {
                    "minutes left": f"{hi}-{lo}",
                    "price paid": f"{100 * a:.0f}-{100 * b:.0f}c",
                    "prints, all": cents(u["net"], u, t=True),
                    "August": cents(parts[0]["net"], parts[0]),
                    "Sep-15 Nov": cents(parts[1]["net"], parts[1]),
                    "quotes, all": cents(v["net"], v, t=True),
                    "27 Nov-6 Dec": cents(parts[2]["net"], parts[2]),
                    "7-16 Dec": cents(parts[3]["net"], parts[3]),
                    "positive in all four": "yes" if good else "no",
                }
            )
    show("1i. What a buyer nets after the fee, both samples side by side (prints: one purchase per instant, strike and side)", rows)
    say(f"\nCells positive in all four periods: {passed} of {len(rows)}")

    m = mids(taken)
    fav = (m["mid"] >= 0.5).to_numpy()
    m["pf"] = np.where(fav, m["mid"], 1 - m["mid"])
    m["gap_raw"] = np.where(fav, m["y"], 1 - m["y"]) - m["pf"]
    m["gap"] = m["gap_raw"] - np.where(fav, m["luck"], -m["luck"])
    rows = []
    cells = [("all", m)] + [(f"favourite at {b}", g) for b, g in m.groupby(banded(m["pf"], (0.5, 0.65, 0.8, 0.9, 0.95, 0.99)), observed=True)]
    cells += [(f"{w.right:g}-{w.left:g} minutes left", g) for w, g in m.groupby(pd.cut(m["left"], (0, 5, 15, 30, 60)), observed=True)]
    for name, g in cells:
        rows.append({"strikes": name, "number": len(g), "hours": g["x"].nunique(), "favourite mid too low by, raw": cents(g["gap_raw"], g), "favourite mid too low by": cents(g["gap"], g, t=True), **{h: cents(u["gap"], u) for h, u in g.groupby("half")}})
    show("1j. The mid in August to November (half way between the last taker buy and the last taker sell of an instant)", rows)


# --------------------------------------------------------------------------- #
# 2. Our own odds against Kalshi's
# --------------------------------------------------------------------------- #

MODELS = {
    "t4": "our volatility, t with 4 degrees of freedom",
    "t5": "our volatility, t5",
    "t8": "our volatility, t8",
    "ladder vol": "volatility backed out of the ladder, our spot, t5",
    "ladder curve": "ladder's own smooth curve (one strike against the others)",
    "our vol": "our volatility, t5, centred where the ladder is centred (no error in our spot)",
}


def with_models(p: pd.DataFrame) -> pd.DataFrame:
    q = p[p["have"] & p["sd5"].notna()].copy()
    ln_k, ln_s = np.log(q["strike"]), np.log(q["spot"])
    z = (ln_s - ln_k) / np.sqrt(q["var"])
    for nu in NUS:
        q[f"t{nu:.0f}"] = c.student_cdf(z, nu)
    q["ladder vol"] = c.student_cdf((ln_s - ln_k) / q["sd5"], 5.0)
    q["ladder curve"] = c.student_cdf((q["ln_c5"] - ln_k) / q["sd5"], 5.0)
    q["mid"] = (q["bid"] + q["ask"]) / 2
    q["our vol"] = c.student_cdf((q["ln_c5"] - ln_k) / np.sqrt(q["var"]), 5.0)
    q["fair"] = q["y"] - q["luck4"]
    return q


def loss_gap(p: np.ndarray, m: np.ndarray, y: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Brier and log-loss difference p minus m; both are linear in y, so y may be the fair estimate."""
    p, m = np.clip(p, 1e-4, 1 - 1e-4), np.clip(m, 1e-4, 1 - 1e-4)
    return (p - m) * (p + m - 2 * y), -(y * np.log(p / m) + (1 - y) * np.log((1 - p) / (1 - m)))


def odds(q: pd.DataFrame) -> None:
    rows = []
    for key in (*TEN, "all minutes"):
        g = q if key == "all minutes" else q[q["left"] == key]
        base = c.scores(g["mid"], g["y"])
        r = {"minutes left": key, "strikes": len(g), "mid: Brier": f"{base['brier']:.4f}", "mid: log loss": f"{base['logloss']:.4f}"}
        for m in MODELS:
            r[f"{m}: log loss"] = cents(loss_gap(g[m], g["mid"], g["fair"])[1], g)
        r["t4: log loss, raw"] = cents(loss_gap(g["t4"], g["mid"], g["y"])[1], g)
        rows.append(r)
    show("2a. Log loss of our odds minus log loss of the mid, x100 (plus = worse than Kalshi)", rows)
    rows = []
    for key in (*TEN, "all minutes"):
        g = q if key == "all minutes" else q[q["left"] == key]
        rows.append({"minutes left": key, **{f"{m}: Brier": cents(loss_gap(g[m], g["mid"], g["fair"])[0], g) for m in MODELS}})
    show("2b. Brier score of our odds minus that of the mid, x100 (plus = worse than Kalshi)", rows)

    rows = []
    for name, lo, hi in (("55-31", 31, 55), ("30-16", 16, 30), ("15-6", 6, 15), ("5-2", 2, 5), ("all", 1, 59)):
        g = q[q["left"].between(lo, hi)]
        off, r = c.logit(g["mid"], 1e-3), {"minutes left": name, "strikes": len(g)}
        for m in ("t4", "t5", "ladder vol", "ladder curve", "our vol"):
            x = np.column_stack([np.ones(len(g)), c.logit(g[m], 1e-3) - off])
            a = c.logistic(x, g["fair"].to_numpy(), g["day"].to_numpy(), offset=off)
            b = c.logistic(x, g["y"].to_numpy(), g["day"].to_numpy(), offset=off)
            r[f"weight on {m}"] = f"{a['beta'][1]:+.2f} (t {a['t'][1]:+.1f}; raw {b['beta'][1]:+.2f}, t {b['t'][1]:+.1f})"
        a = c.logistic(np.column_stack([np.ones(len(g)), off]), g["fair"].to_numpy(), g["day"].to_numpy())
        r["slope of the mid alone"] = f"{a['beta'][1]:.3f} ±{2.09 * a['se'][1]:.3f}"
        rows.append(r)
    show("2c. Logistic regression with the mid as offset: how much of our disagreement is right (0 = none, 1 = all)", rows)


def volatility_race(q: pd.DataFrame, state: State) -> None:
    e = q.drop_duplicates(["event", "left"])
    rows = []
    for left in (55, 45, 30, 20, 15, 10, 5):
        g = e[e["left"] == left]
        real = []
        for x in g["x"]:
            t = np.arange(x - left, x)
            real.append((np.log(np.append(state.close[t[1:]], state.avg[x]) / state.close[t]) ** 2).sum())
        real = np.maximum(np.array(real), 1e-10)
        ours, ladder = g["var"].to_numpy(), g["sd5"].to_numpy() ** 2
        beta, se = ols(np.column_stack([np.ones(len(g)), np.log(ladder), np.log(ours)]), np.log(real), g["day"].to_numpy())
        rows.append(
            {
                "minutes left": left,
                "hours": len(g),
                "realised / ladder variance": f"{real.sum() / ladder.sum():.2f}",
                "realised / our variance": f"{real.sum() / ours.sum():.2f}",
                "weight on ladder": f"{beta[1]:.2f} (t {beta[1] / se[1]:.1f})",
                "weight on ours": f"{beta[2]:.2f} (t {beta[2] / se[2]:.1f})",
            }
        )
    show("2d. Which volatility forecast is better? Regression of the realised variance on both", rows)


def buy_when(q: pd.DataFrame, odds_: np.ndarray, edge: float, later: bool) -> pd.DataFrame:
    """Every purchase of a rule 'buy when our odds beat the price plus fee by more than ``edge``'."""
    gain_yes = odds_ - q["ask"] - c.taker_fee(q["ask"])
    gain_no = q["bid"] - odds_ - c.taker_fee(q["bid"])
    hit = np.maximum(gain_yes, gain_no) > edge
    g = q[hit]
    yes = (gain_yes > gain_no)[hit].to_numpy()
    ask, bid = (g["ask1"], g["bid1"]) if later else (g["ask"], g["bid"])
    paid = np.where(yes, ask, 1 - bid)
    ok = (paid >= 0.01) & (paid <= 0.99)
    won = np.where(yes, g["y"], 1 - g["y"])
    raw = won - paid - c.taker_fee(np.clip(paid, 0, 1))
    o = g[["x", "day", "half", "left", "vol1", "strike"]].assign(paid=paid, raw=raw, net=raw - np.where(yes, g["luck4"], -g["luck4"]), yes=yes)
    o["gain"] = np.maximum(gain_yes, gain_no)[hit]
    return o[ok]


def money(q: pd.DataFrame) -> None:
    g0 = q[q["left"] >= 2]
    days = g0["day"].nunique()
    rows = []
    for m in MODELS:
        for edge in (0.01, 0.02, 0.03, 0.05, 0.08):
            for later in (False, True):
                b = buy_when(g0, g0[m].to_numpy(), edge, later)
                tried("2 our odds beat the price", 1)
                rows.append(rule_row(f"{m} > price by {100 * edge:.0f}c", "one minute later" if later else "at once", b, days))
    show("2e. Money: buy whenever our odds beat price plus fee, minutes 59 to 2, every strike and minute", rows)

    rows = []
    for m in ("t4", "t5", "ladder vol", "ladder curve", "our vol"):
        for edge in (0.02, 0.05):
            for later in (False, True):
                b = buy_when(g0, g0[m].to_numpy(), edge, later)
                b = b.sort_values(["x", "left", "gain"], ascending=[True, False, False]).groupby("x").head(1)
                tried("2 first signal of the hour only", 1)
                rows.append(rule_row(f"{m} > price by {100 * edge:.0f}c", "one minute later" if later else "at once", b, days))
    show("2f. The same rules, one purchase per hour: the first signal, best strike of that minute", rows)

    # the best mixture of both, learned on the first half only and used on the second half only
    first, second = g0[g0["half"] == "27 Nov-6 Dec"], g0[g0["half"] == "7-16 Dec"]
    rows = []
    for m in ("t4", "ladder vol"):
        x = lambda g: np.column_stack([np.ones(len(g)), c.logit(g["mid"], 1e-3), c.logit(g[m], 1e-3)])  # noqa: E731
        fit = c.logistic(x(first), first["fair"].to_numpy(), first["day"].to_numpy())
        mixed = 1 / (1 + np.exp(-(x(second) @ fit["beta"].to_numpy())))
        gap = loss_gap(mixed, second["mid"], second["fair"])[1]
        say(f"\nMixture of mid and {m}, fitted on 27 Nov-6 Dec: weights mid {fit['beta'][1]:.2f}, {m} {fit['beta'][2]:.2f}; log loss minus mid on 7-16 Dec, x100: {cents(gap, second, t=True)}")
        for edge in (0.0, 0.01, 0.02, 0.03):
            for later in (False, True):
                b = buy_when(second, mixed, edge, later)
                tried("2 mixture of mid and our odds", 1)
                r = rule_row(f"mid + {m} > price by {100 * edge:.0f}c", "one minute later" if later else "at once", b, second["day"].nunique())
                rows.append({k: v for k, v in r.items() if k not in ("27 Nov-6 Dec", "7-16 Dec")})
    show("2g. Money: mixture of the mid and our odds, tested on 7-16 Dec only", rows)


def odds_on_prints(taken: pd.DataFrame) -> None:
    """The contest of part 2 repeated in August to November with our t5 odds at the minute before each print."""
    m = mids(taken)
    m["fair"] = m["y"] - m["luck4"]
    rows = []
    cells = [("all", m), *m.groupby("half")] + [(f"{w.right:g}-{w.left:g} minutes left", g) for w, g in m.groupby(pd.cut(m["left"], (0, 5, 15, 30, 60)), observed=True)]
    for name, g in cells:
        off = c.logit(g["mid"], 1e-3)
        x = np.column_stack([np.ones(len(g)), c.logit(g["model"], 1e-3) - off])
        fit = c.logistic(x, g["fair"].to_numpy(), g["day"].to_numpy(), offset=off)
        rows.append({"strikes": name, "number": len(g), "hours": g["x"].nunique(), "t5: log loss minus the mid's, x100": cents(loss_gap(g["model"], g["mid"], g["fair"])[1], g, t=True), "same, raw": cents(loss_gap(g["model"], g["mid"], g["y"])[1], g), "weight on t5": f"{fit['beta'][1]:+.2f} (t {fit['t'][1]:+.1f})"})
    show("2h. Our t5 odds against the mid in the random instants, 1 Aug-15 Nov (plus = worse than Kalshi)", rows)
    rows = []
    for name, d in (("every print", taken), ("one per instant, strike and side", one_each(taken))):
        ours = np.where(d["taker_yes"], d["model"], 1 - d["model"])
        gain = ours - d["paid"] - d["fee"]
        for edge in (0.01, 0.02, 0.03, 0.05, 0.08):
            g = d[(gain > edge) & d["paid"].between(0.01, 0.99)]
            tried("2 our odds beat the price, prints", 1)
            rows.append({"rule": f"t5 > price by {100 * edge:.0f}c", "counted": name, "purchases": len(g), "hours": g["x"].nunique(), "mean paid": f"{100 * g['paid'].mean():.0f}", "net raw": cents(g["net_raw"], g), "net": cents(g["net4"], g, t=True), **{h: cents(u["net4"], u) for h, u in g.groupby("half")}})
    show("2i. Money: the same rule on the random prints, bought up to a minute after our odds were read, at the price takers paid", rows)


def rule_row(name: str, when: str, b: pd.DataFrame, days: int) -> dict:
    return {
        "rule": name,
        "bought": when,
        "purchases": len(b),
        "hours": b["x"].nunique(),
        "mean paid": f"{100 * b['paid'].mean():.0f}" if len(b) else "",
        "net raw": cents(b["raw"], b),
        "net": cents(b["net"], b, t=True),
        "27 Nov-6 Dec": cents(b.loc[b["half"] == "27 Nov-6 Dec", "net"], b[b["half"] == "27 Nov-6 Dec"]),
        "7-16 Dec": cents(b.loc[b["half"] == "7-16 Dec", "net"], b[b["half"] == "7-16 Dec"]),
        "contracts traded in the next minute, per day": f"{b['vol1'].sum() / days:,.0f}",
    }


# --------------------------------------------------------------------------- #
# 3. Longshots and favourites, by time, regime and recent move
# --------------------------------------------------------------------------- #

FAV_BANDS = (0.5, 0.65, 0.9, 0.99)


def cuts(d: pd.DataFrame, t: np.ndarray, state: State) -> dict[str, pd.Series]:
    """Everything known at decision time that the cells are cut by."""
    opened = d["x"].to_numpy() - LIFE
    hour = pd.Series((opened % c.DAY) // 60, index=d.index)
    weekend = pd.Series((d["day"].to_numpy() + c.GRID_START.dayofweek) % 7 >= 5, index=d.index)
    size = np.sqrt(state.vol.settlement_variance(opened, d["x"].to_numpy())) * 1e4
    out = {
        "opens (UTC)": pd.cut(hour, (-1, 3, 7, 11, 15, 19, 23), labels=["00-04", "04-08", "08-12", "12-16", "16-20", "20-24"]),
        "day": weekend.map({True: "weekend", False: "weekday"}),
        "expected move of the hour": pd.cut(pd.Series(size, index=d.index), (0, 35, 60, 1e9), labels=["below 0.35%", "0.35-0.6%", "above 0.6%"]),
    }
    for w in (5, 15):
        z = pd.Series(np.abs(state.move(t, w)), index=d.index)
        out[f"last {w} min moved"] = pd.cut(z, (-1, 1, 2, 3, 1e9), labels=["under 1 sd", "1-2 sd", "2-3 sd", "over 3 sd"])
    return out


def wings(p: pd.DataFrame, prints: pd.DataFrame, state: State) -> None:
    f = fold(p[p["have"] & p["left"].isin(range(50, 4, -5))])
    f["band"] = banded(f["pf"], FAV_BANDS)
    taken = prints[prints["left"] >= 1].copy()
    taken["band"] = banded(np.maximum(taken["paid"], 1 - taken["paid"]), FAV_BANDS)
    t_print = c.minute_index(taken["time"])
    keys_q, keys_p = cuts(f, (f["x"] - f["left"]).to_numpy(), state), cuts(taken, t_print, state)
    keys_q["half"], keys_p["half"] = f["half"], None
    rows, table = [], []
    for key, col in keys_q.items():
        for (value, band), g in f.groupby([col, f["band"]], observed=True):
            r = {"cut": f"{key}: {value}" if key != "half" else value, "favourite costs": band, "hours": g["x"].nunique(), "days": g["day"].nunique()}
            for side, name in (("fav", "buy favourite"), ("long", "buy longshot")):
                r[f"{name}, net"] = cents(g[side], g, t=True)
                if key == "half":
                    continue
                tried("3 favourites and longshots by hour, day, regime, move", 1)
                other = taken[(keys_p[key] == value) & (taken["band"] == band) & ((taken["paid"] >= 0.5) == (side == "fav"))]
                m, w, t = stat(g[side], g)
                rows.append(
                    {
                        "cell": f"{name} at {band} (favourite's price), {key}: {value}",
                        "hours": g["x"].nunique(),
                        "days": g["day"].nunique(),
                        "quotes net": f"{100 * m:+.2f} ±{100 * w:.2f}",
                        "t": round(t, 1),
                        "quotes net raw": cents(g[f"{side}_raw"], g),
                        "27 Nov-6 Dec": cents(g.loc[g["half"] == "27 Nov-6 Dec", side], g[g["half"] == "27 Nov-6 Dec"]),
                        "7-16 Dec": cents(g.loc[g["half"] == "7-16 Dec", side], g[g["half"] == "7-16 Dec"]),
                        "same cell, random prints Aug-Nov, net": cents(other["net"], other, t=True),
                        "_": t,
                    }
                )
            table.append(r)
    show("3a. Quotes: buying the favourite or the longshot, decision minutes 50, 45 .. 5", table)
    best = pd.DataFrame(rows).sort_values("_", ascending=False).drop(columns="_")
    show(f"3b. The eight best of those {len(rows)} cells, and what the same cell did in the other sample", best.head(8))
    positive = (best["t"] > 0).sum()
    say(f"\nCells with a positive average: {positive} of {len(rows)}; with t above 2: {(best['t'] > 2).sum()}; above 3: {(best['t'] > 3).sum()}; below -3: {(best['t'] < -3).sum()}")

    # the regime cells in more detail, both samples
    one, every = one_each(taken), sides(p[p["have"]])
    size_of = lambda x: np.sqrt(state.vol.settlement_variance(x - LIFE, x)) * 1e4  # noqa: E731
    s1, s2 = size_of(one["x"].to_numpy()), size_of(every["x"].to_numpy())
    rows = []
    for name, a, b in (("below 0.35%", 0, 35), ("0.35-0.6%", 35, 60), ("above 0.6%", 60, 1e9)):
        for lo, hi in ((0.5, 0.65), (0.65, 0.9), (0.9, 0.99)):
            for late, early in ((1, 15), (15, 59)):
                u = one[(s1 > a) & (s1 <= b) & (one["paid"] > lo) & (one["paid"] <= hi) & (one["left"] > late) & (one["left"] <= early)]
                v = every[(s2 > a) & (s2 <= b) & (every["paid"] > lo) & (every["paid"] <= hi) & (every["left"] > late) & (every["left"] <= early)]
                tried("3 favourites in calm and wild hours", 1)
                rows.append({"expected move of the hour": name, "favourite costs": f"{100 * lo:.0f}-{100 * hi:.0f}c", "minutes left": f"{early}-{late}", "prints: hours": u["x"].nunique(), "prints, net raw": cents(u["net_raw"], u), "prints, net": cents(u["net"], u, t=True), "quotes: hours": v["x"].nunique(), "quotes, net raw": cents(v["net_raw"], v), "quotes, net": cents(v["net"], v, t=True)})
    show("3c. Buying favourites in calm and in wild hours, both samples", rows)

    # with or against a large move
    d = p[p["have"] & p["left"].isin(range(50, 4, -5))].reset_index(drop=True)
    t = (d["x"] - d["left"]).to_numpy()
    rows = []
    for w in (5, 15):
        z = state.move(t, w)
        for size in (2, 3):
            for way in ("with", "against"):
                yes = (z > 0) == (way == "with")
                paid = np.where(yes, d["ask"], 1 - d["bid"])
                later = np.where(yes, d["ask1"], 1 - d["bid1"])
                won, luck = np.where(yes, d["y"], 1 - d["y"]), np.where(yes, d["luck4"], -d["luck4"])
                for lo, hi in ((0.05, 0.35), (0.35, 0.65), (0.65, 0.95)):
                    k = (np.abs(z) > size) & (paid > lo) & (paid <= hi) & (later > 0) & (later < 1)
                    g = d[k]
                    tried("3 with or against a large move", 1)
                    net1 = (won - later - c.taker_fee(np.clip(later, 0, 1)) - luck)[k]
                    rows.append(
                        {
                            "rule": f"after more than {size} sd in {w} min, buy {way} the move",
                            "price": f"{100 * lo:.0f}-{100 * hi:.0f}c",
                            "purchases": int(k.sum()),
                            "hours": g["x"].nunique(),
                            "net raw": cents((won - paid - c.taker_fee(paid))[k], g),
                            "net": cents((won - paid - c.taker_fee(paid) - luck)[k], g, t=True),
                            "bought one minute later, net": cents(net1, g, t=True),
                        }
                    )
    show("3d. Quotes: just after a large move, with it or against it", rows)


# --------------------------------------------------------------------------- #
# 4. Contradictions
# --------------------------------------------------------------------------- #


def between(lo: np.ndarray, hi: np.ndarray, share: np.ndarray, how: str = "t5") -> np.ndarray:
    """Ladder probability at a strike ``share`` of the way from one strike to the next."""
    lo, hi = np.clip(lo, 0.004, 0.996), np.clip(hi, 0.004, 0.996)
    if how == "straight line":
        return lo * (1 - share) + hi * share
    if how == "normal":
        return sps.norm.cdf(sps.norm.ppf(lo) * (1 - share) + sps.norm.ppf(hi) * share)
    return c.student_cdf(unit_t_inv(lo, 5.0) * (1 - share) + unit_t_inv(hi, 5.0) * share, 5.0)


def out_of_order(order: pd.DataFrame) -> None:
    o = order.sort_values(["event", "left"], ascending=[True, False])
    rows = []
    for name, col in (("before fees", "gross"), ("after two fees", "net")):
        hit = o[col] > 1e-9
        again = hit & (o.groupby("event")[col].shift(-1) > 1e-9)
        rows.append(
            {
                "higher strike bid above a lower strike's ask": name,
                "event-minutes": len(o),
                "with a contradiction": int(hit.sum()),
                "share": f"{hit.mean():.3%}",
                "largest": f"{100 * max(o[col].max(), 0):.1f}c",
                "still there one minute later": int(again.sum()),
            }
        )
    show("4a. Strikes out of order in the ladder, minute quotes", rows)


def discount_rows(name: str, d: pd.DataFrame) -> list[dict]:
    rows = []
    near = (d["share"] <= 0.15) | (d["share"] >= 0.85)
    for what, g in (("all", d), ("15-minute strike within $15 of a ladder strike", d[near])):
        r = {"sample": name, "windows": what, "hours": g["x"].nunique()}
        for how in ("t5", "normal", "straight line"):
            lad = between(g["lo"], g["hi"], g["share"], how)
            r[f"favourite costs less in the 15-minute market by ({how})"] = cents(np.where(lad >= 0.5, lad - g["m"], g["m"] - lad), g, t=True)
        rows.append(r)
    return rows


def two_markets(p: pd.DataFrame, ticks: pd.DataFrame) -> None:
    p = p.copy()
    p["m"], p["lo"], p["hi"] = (p["bid"] + p["ask"]) / 2, (p["bid_lo"] + p["ask_lo"]) / 2, (p["bid_hi"] + p["ask_hi"]) / 2
    p["lad"] = between(p["lo"], p["hi"], p["share"])
    p["gap"] = p["m"] - p["lad"]
    p["half"] = np.where(p["x"] <= index_of(pd.Timestamp("2026-12-01T12:00:00Z")), "27 Nov-1 Dec", "1-5 Dec")
    p = p.sort_values(["x", "left"], ascending=[True, False]).reset_index(drop=True)
    p["gap1"] = p.groupby("x")["gap"].shift(-1)
    live = (p["bid"] >= 0.02) & (p["ask"] <= 0.98) & (p["lo"] <= 0.985) & (p["hi"] >= 0.015)
    rows = []
    for name, lo, hi in (("14-11", 11, 14), ("10-7", 7, 10), ("6-4", 4, 6), ("3-1", 1, 3), ("all", 1, 14)):
        a = p[p["left"].between(lo, hi)]
        g = a[live.loc[a.index]]
        big = g[(g["gap"].abs() > 0.03) & g["gap1"].notna()]
        stay = (np.sign(big["gap1"]) == np.sign(big["gap"])) & (big["gap1"].abs() > 0.03)
        up, down = a["bid_hi"] - a["ask"], a["bid"] - a["ask_lo"]
        up_net = up - c.taker_fee(a["bid_hi"]) - c.taker_fee(a["ask"])
        down_net = down - c.taker_fee(a["bid"]) - c.taker_fee(a["ask_lo"])
        rows.append(
            {
                "minutes left": name,
                "hours": a["x"].nunique(),
                "minutes": len(a),
                "typical gap": f"{100 * g['gap'].abs().median():.1f}c",
                "one in ten above": f"{100 * g['gap'].abs().quantile(0.9):.1f}c",
                "gap over 3c": f"{(g['gap'].abs() > 0.03).mean():.0%}",
                "of those, still over 3c a minute later": f"{stay.mean():.0%}" if len(big) else "",
                "prices that lock in a profit before fees": f"{((up > 1e-9) | (down > 1e-9)).sum()}",
                "after two fees": f"{((up_net > 1e-9) | (down_net > 1e-9)).sum()}",
                "best after fees": f"{100 * max(np.maximum(up_net, down_net).max(), 0):.1f}c",
            }
        )
    show("4b. The 15-minute window that closes on the hour against the ladder at its strike, minute quotes 27 Nov-5 Dec", rows)

    fresh = lambda tag, age: np.where(  # noqa: E731
        (ticks[f"agea_{tag}"] <= age) & (ticks[f"ageb_{tag}"] <= age),
        (ticks[f"a_{tag}"] + ticks[f"b_{tag}"]) / 2,
        np.where(ticks[f"agea_{tag}"] <= age, ticks[f"a_{tag}"] - 0.005, np.where(ticks[f"ageb_{tag}"] <= age, ticks[f"b_{tag}"] + 0.005, np.nan)),
    )
    k = ticks.assign(m=fresh("q", 3.0), lo=fresh("lo", 3.0), hi=fresh("hi", 3.0))
    ok = k["m"].between(0.03, 0.97) & (k["lo"] <= 0.985) & (k["hi"] >= 0.015) & (k["left"] >= 3)
    one = k[ok].groupby("at").agg({"x": "first", "day": "first", "half": "first", "share": "first", "m": "mean", "lo": "mean", "hi": "mean"}).reset_index()
    rows = discount_rows("minute quotes, 27 Nov-5 Dec", p[live & (p["left"] >= 3)]) + discount_rows("same second, 1 Aug-15 Nov", one)
    for h, g in one.groupby("half"):
        rows += discount_rows(f"same second, {h}", g)[:1]
    show("4c. The favourite is cheaper in the 15-minute market. How much depends on how the ladder is read between strikes", rows)

    # the same at the prices a buyer pays, and which of the two is right
    whole = np.logical_and.reduce([(ticks[f"age{side}_{tag}"] <= 3) for side in "ab" for tag in ("q", "lo", "hi")])
    names = {f"{side}_{tag}": new for side, word in (("a", "ask"), ("b", "bid")) for tag, new in (("q", word), ("lo", f"{word}_lo"), ("hi", f"{word}_hi"))}
    t = ticks[whole & (ticks["left"] >= 1)].rename(columns=names | {"luck4": "luck"})
    t["m"] = (t["ask"] + t["bid"]) / 2
    t = t[t["m"].between(0.03, 0.97) & ((t["ask_lo"] + t["bid_lo"]) / 2 <= 0.985) & ((t["ask_hi"] + t["bid_hi"]) / 2 >= 0.015)]
    t = t.groupby("at").agg({k: "first" for k in ("x", "day", "share", "y", "luck")} | {k: "mean" for k in names.values()}).reset_index()
    rows = []
    for sample, d in (("minute quotes, 27 Nov-5 Dec", p[live & (p["left"] >= 3)]), ("same second, 1 Aug-15 Nov", t)):
        near = (d["share"] <= 0.15) | (d["share"] >= 0.85)
        for what, g in (("all", d), ("15-minute strike within $15 of a ladder strike", d[near])):
            for how in ("t5", "straight line"):
                ask, bid = between(g["ask_lo"], g["ask_hi"], g["share"], how), between(g["bid_lo"], g["bid_hi"], g["share"], how)
                fav = ask + bid >= 1
                won, luck = np.where(fav, g["y"], 1 - g["y"]), np.where(fav, g["luck"], -g["luck"])
                mid15, mid_l = (g["ask"] + g["bid"]) / 2, (ask + bid) / 2
                rows.append(
                    {
                        "sample": sample,
                        "windows": what,
                        "ladder read with": how,
                        "hours": g["x"].nunique(),
                        "favourite cheaper to buy in the 15-minute market by": cents(np.where(fav, ask - g["ask"], g["bid"] - bid), g, t=True),
                        "longshot cheaper to buy in the ladder by": cents(np.where(fav, bid - g["bid"], g["ask"] - ask), g, t=True),
                        "favourite mid too low by, 15-minute": cents(won - luck - np.where(fav, mid15, 1 - mid15), g),
                        "favourite mid too low by, ladder": cents(won - luck - np.where(fav, mid_l, 1 - mid_l), g),
                    }
                )
    show("4d. The same at the prices a buyer pays (before the fee, which is the same in both), and which market is right", rows)

    a = (ticks["agea_q"] <= 1) & (ticks["ageb_hi"] <= 1)
    b = (ticks["ageb_q"] <= 1) & (ticks["agea_lo"] <= 1)
    up, down = np.where(a, ticks["b_hi"] - ticks["a_q"], np.nan), np.where(b, ticks["b_q"] - ticks["a_lo"], np.nan)
    cost = lambda u, v: c.taker_fee(np.nan_to_num(u)) + c.taker_fee(np.nan_to_num(v))  # noqa: E731
    rows = []
    for name, u, v in (("before fees", up, down), ("after two fees", up - cost(ticks["b_hi"], ticks["a_q"]), down - cost(ticks["b_q"], ticks["a_lo"]))):
        best = np.fmax(np.nan_to_num(u, nan=-1), np.nan_to_num(v, nan=-1))
        hit = pd.Series(best > 1e-9)
        run = (hit != hit.groupby(ticks["at"]).shift()).cumsum()
        spells = hit[hit].groupby(run[hit]).size() * 0.25
        rows.append(
            {
                "prices that lock in a profit": name,
                "random instants": ticks["at"][a | b].nunique(),
                "seconds watched": f"{(a | b).sum() / 4:,.0f}",
                "share of the time": f"{hit.sum() / (a | b).sum():.2%}",
                "instants with one": ticks["at"][hit].nunique(),
                "average size": f"{100 * best[hit].mean():.1f}c",
                "median life": f"{spells.median():.2f} s",
                "one in ten lasts over": f"{spells.quantile(0.9):.2f} s",
            }
        )
    show("4e. Riskless combinations inside the random instants, last 15 minutes of the hour, 1 Aug-15 Nov (prices up to one second old, so this is an upper limit)", rows)

    # one leg: buy in the 15-minute market whenever the ladder says it is cheap
    rows = []
    g0 = p[live & (p["left"] >= 3)].reset_index(drop=True)
    for edge in (0.0, 0.01, 0.02, 0.03, 0.05):
        for later in (False, True):
            gain_yes, gain_no = g0["lad"] - g0["ask"] - c.taker_fee(g0["ask"]), g0["bid"] - g0["lad"] - c.taker_fee(g0["bid"])
            hit = np.maximum(gain_yes, gain_no) > edge
            g, yes = g0[hit], (gain_yes > gain_no)[hit].to_numpy()
            paid = np.where(yes, g["ask1"], 1 - g["bid1"]) if later else np.where(yes, g["ask"], 1 - g["bid"])
            luck = np.where(yes, 1, -1) * g["luck"]
            raw = np.where(yes, g["y"], 1 - g["y"]) - paid - c.taker_fee(np.clip(paid, 0, 1))
            tried("4 one leg, 15-minute market against the ladder", 1)
            rows.append({"ladder says cheap by": f"over {100 * edge:.0f}c after the fee", "bought": "one minute later" if later else "at once", "purchases": len(g), "hours": g["x"].nunique(), "mean paid": f"{100 * paid.mean():.0f}", "net raw": cents(raw, g), "net": cents(raw - luck, g, t=True), **{h: cents((raw - luck)[(g["half"] == h).to_numpy()], g[g["half"] == h]) for h in ("27 Nov-1 Dec", "1-5 Dec")}})
    show("4f. One leg: buy in the 15-minute market when the ladder says it is cheap, minute quotes 27 Nov-5 Dec, minutes 14 to 3", rows)

    # two legs: 15-minute side plus the other side at the next ladder strike; pays 1 or 2 dollars
    rows = []
    for edge in (0.0, 0.02, 0.03, 0.05):
        cheap = np.where(g0["gap"] < 0, -g0["gap"], g0["gap"]) > edge
        g = g0[cheap]
        buy_yes = (g["gap"] < 0).to_numpy()
        price15, price_l = np.where(buy_yes, g["ask"], 1 - g["bid"]), np.where(buy_yes, 1 - g["bid_hi"], g["ask_lo"])
        y_hi, y_lo = (g["value"] > g["k_hi"]).astype(float), (g["value"] > g["k_lo"]).astype(float)
        pay = np.where(buy_yes, g["y"] + 1 - y_hi, 1 - g["y"] + y_lo)
        luck = np.where(buy_yes, g["luck"] - g["luck_hi"], g["luck_lo"] - g["luck"])
        fees = c.taker_fee(price15) + c.taker_fee(price_l)
        raw = pay - price15 - price_l - fees
        tried("4 two legs", 1)
        rows.append({"gap over": f"{100 * edge:.0f}c", "pairs": len(g), "hours": g["x"].nunique(), "two spreads and fees cost": f"{100 * (fees + (g['ask'] - g['bid']) / 2 + np.where(buy_yes, g['ask_hi'] - g['bid_hi'], g['ask_lo'] - g['bid_lo']) / 2).mean():.1f}c", "net raw": cents(raw, g), "net": cents(raw - luck, g, t=True)})
    show("4g. Two legs: the cheap side of the 15-minute window plus the opposite side of the next ladder strike", rows)

    # the same one leg in seconds
    rows = []
    s = ticks.assign(lo=fresh("lo", 3.0), hi=fresh("hi", 3.0))
    s["lad"] = between(s["lo"], s["hi"], s["share"])
    usable = (s["agea_q"] <= 1) & (s["ageb_q"] <= 1) & s["lad"].notna() & (s["left"] >= 1) & (s["a_q"] <= 0.98) & (s["b_q"] >= 0.02)
    gain_yes, gain_no = s["lad"] - s["a_q"] - c.taker_fee(s["a_q"].fillna(0.5)), s["b_q"] - s["lad"] - c.taker_fee(s["b_q"].fillna(0.5))
    for edge in (0.0, 0.02):
        hit = usable & (np.maximum(gain_yes, gain_no) > edge)
        first = s[hit].groupby("at").head(1)
        yes = (gain_yes > gain_no).loc[first.index]
        for delay in (0.25, 1.0, 2.0, 3.0, 5.0):
            i = first.index.to_numpy() + round(delay / 0.25)
            inside = (i < len(s)) & (s["at"].to_numpy()[np.minimum(i, len(s) - 1)] == first["at"].to_numpy())
            g, side, fill = first[inside], yes.to_numpy()[inside], s.iloc[i[inside]]
            paid = np.where(side, fill["a_q"], 1 - fill["b_q"])
            raw = np.where(side, g["y"], 1 - g["y"]) - paid - c.taker_fee(paid)
            net = raw - np.where(side, g["luck4"], -g["luck4"])
            tried("4 one leg in seconds", 1)
            rows.append({"ladder says cheap by": f"over {100 * edge:.0f}c after the fee", "delay": f"{delay:g} s", "purchases (one per instant)": len(g), "price moved against the buyer": f"{100 * (paid - np.where(side, g['a_q'], 1 - g['b_q'])).mean():+.2f}c", "net raw": cents(raw, g), "net": cents(net, g, t=True)})
    show("4h. The same purchase in seconds, random instants 1 Aug-15 Nov", rows)


def who_moves_first(ticks: pd.DataFrame, prints: pd.DataFrame, quarter: pd.DataFrame) -> None:
    """Does the ladder follow the 15-minute contract within seconds, and did anybody profit from it?"""

    def last_mid(tag: str) -> np.ndarray:
        a = np.where(ticks[f"agea_{tag}"] <= 5, ticks[f"a_{tag}"], np.nan)
        b = np.where(ticks[f"ageb_{tag}"] <= 5, ticks[f"b_{tag}"], np.nan)
        return np.where(np.isnan(a), b + 0.005, np.where(np.isnan(b), a - 0.005, (a + b) / 2))

    t = ticks.assign(q=last_mid("q"))
    t["lad"] = between(last_mid("lo"), last_mid("hi"), t["share"])
    by = t.groupby("at")
    rows = []
    for lead, follow, name in (("q", "lad", "ladder after a move of the 15-minute price"), ("lad", "q", "15-minute price after a move of the ladder")):
        r = {"what follows": name}
        for ahead in (1, 2, 4, 8, 12):
            x1, x2 = t[lead] - by[lead].shift(4), t[follow] - by[follow].shift(4)
            y = by[follow].shift(-ahead) - t[follow]
            ok = x1.notna() & x2.notna() & y.notna() & (t["left"] >= 2)
            beta, se = ols(np.column_stack([np.ones(ok.sum()), x1[ok], x2[ok]]), y[ok].to_numpy(), t.loc[ok, "x"].to_numpy())
            r[f"within {ahead / 4:g} s"] = f"{beta[1]:.0%} (t {beta[1] / se[1]:.1f})"
        rows.append(r)
    show("4i. Who moves first? Share of a move of the last second that the other market still makes afterwards (last traded prices)", rows)

    near = dict(tuple(prints[prints["left"].between(1, 15)].groupby("at")))
    parts = []
    for at, q in quarter.groupby("at"):
        lad = near.get(at)
        lad = lad[(lad["x"] == q["x"].iloc[0]) & ((lad["strike"] - q["strike"].iloc[0]).abs() <= 150)] if lad is not None else None
        if lad is None or len(lad) < 2 or len(q) < 5:
            continue
        q, lad = q.sort_values("time"), lad.sort_values("time").copy()
        zero = min(q["time"].iloc[0], lad["time"].iloc[0])
        tq, tl = ((f["time"] - zero).dt.total_seconds().to_numpy() for f in (q, lad))
        side = q["taker_yes"].to_numpy()
        mid = (q["price"].where(side).ffill() + q["price"].where(~side).ffill()).to_numpy() / 2
        now = lambda sec: np.where((i := np.searchsorted(tq, sec, side="right") - 1) >= 0, mid[np.maximum(i, 0)], np.nan)  # noqa: E731, B023
        lad["jump"] = now(tl) - now(tl - 0.5)
        lad["later"] = np.nan
        for _, g in lad.groupby("strike"):
            tk = (g["time"] - zero).dt.total_seconds().to_numpy()
            m = ((g["price"].where(g["taker_yes"]).ffill() + g["price"].where(~g["taker_yes"]).ffill()) / 2).to_numpy()
            i = np.searchsorted(tk, tk + 3, side="right") - 1
            fresh = (i > np.arange(len(tk))) & (tk + 3 <= max(tq[-1], tl[-1]))
            lad.loc[g.index, "later"] = np.where(fresh, m[i], np.nan)
        parts.append(lad)
    d = pd.concat(parts, ignore_index=True)
    d = d[d["paid"].between(0.05, 0.95)]
    sign = np.where(d["taker_yes"], 1, -1)
    d["with"], d["mark"] = sign * d["jump"], sign * (d["later"] - d["price"])
    rows = []
    for lo, hi, name in ((-1, -0.02, "against it by over 2c"), (-0.02, -0.005, "against it by 0.5-2c"), (-0.005, 0.005, "no move"), (0.005, 0.02, "with it by 0.5-2c"), (0.02, 0.04, "with it by 2-4c"), (0.04, 1, "with it by over 4c")):
        g = d[(d["with"] > lo) & (d["with"] <= hi)]
        k = g[g["mark"].notna()]
        tried("4 ladder takers after a jump of the 15-minute price", 1)
        rows.append({"15-minute price in the half second before": name, "ladder purchases": len(g), "instants": g["at"].nunique(), "ladder mid 3 s later minus price paid": cents(k["mark"], k, t=True), "fee": f"{100 * g['fee'].mean():.2f}", "held to the close, net": cents(g["net4"], g, t=True)})
    show("4j. Ladder takers within half a second of a jump in the 15-minute price, random instants 1 Aug-15 Nov", rows)


def follow_the_jump(ladder: pd.DataFrame, quarter: pd.DataFrame) -> None:
    """A bot sees the 15-minute price jump while the ladder strike next to it has not moved, and takes the ladder.

    It fills at the first taker trade in that direction within two seconds after the delay."""
    near = dict(tuple(ladder[ladder["left"] <= 15].groupby("at")))
    spots = []
    for at, q in quarter.groupby("at"):
        lad = near.get(at)
        lad = lad[(lad["x"] == q["x"].iloc[0]) & ((lad["strike"] - q["strike"].iloc[0]).abs() <= 100)] if lad is not None else None
        if lad is None or lad.empty or len(q) < 5:
            continue
        q, lad = q.sort_values("time"), lad.sort_values("time")
        zero = min(q["time"].iloc[0], lad["time"].iloc[0])
        mid = ((q["price"].where(q["taker_yes"]).ffill() + q["price"].where(~q["taker_yes"]).ffill()) / 2).to_numpy()
        sec = (q["time"] - zero).dt.total_seconds().to_numpy()[~np.isnan(mid)]
        mid = mid[~np.isnan(mid)]
        if len(mid) < 3:
            continue
        j = np.searchsorted(sec, sec - 1.0, side="right") - 1
        jump = np.where(j >= 0, mid - mid[np.maximum(j, 0)], 0.0)
        for _, g in lad.groupby("strike"):
            tk, up = (g["time"] - zero).dt.total_seconds().to_numpy(), g["taker_yes"].to_numpy()
            a, b = g["price"].where(up).ffill(), g["price"].where(~up).ffill()
            m = np.where(a.isna(), b + 0.005, np.where(b.isna(), a - 0.005, (a + b) / 2))
            spots.append((at, g["x"].iloc[0], g["day"].iloc[0], sec, jump, tk, g["price"].to_numpy(), up, m, g["y"].iloc[0], g["luck4"].to_numpy(), max(sec[-1], tk[-1])))
    rows = []
    for size in (0.02, 0.03, 0.04):
        for delay in (0.1, 0.25, 0.5, 1.0, 2.0):
            got, signals = [], 0
            for at, x, day, sec, jump, tk, price, bought, m, y, luck, end in spots:
                last = -9.0
                for i in np.flatnonzero(np.abs(jump) >= size - 1e-9):
                    now, up = sec[i], jump[i] > 0
                    a, a0 = np.searchsorted(tk, now, side="right") - 1, np.searchsorted(tk, now - 1, side="right") - 1
                    if now - last < 3 or a0 < 0 or (m[a] - m[a0]) * (1 if up else -1) > abs(jump[i]) / 2:
                        continue
                    last, signals = now, signals + 1
                    f = np.flatnonzero((tk >= now + delay) & (tk <= now + delay + 2) & (bought == up))
                    if not len(f):
                        continue
                    f = f[0]
                    paid = price[f] if up else 1 - price[f]
                    z = np.searchsorted(tk, tk[f] + 3, side="right") - 1
                    mark = (m[z] if up else 1 - m[z]) - paid if z > f and tk[f] + 3 <= end else np.nan
                    raw = (y if up else 1 - y) - paid
                    got.append((at, x, day, paid, mark, raw, raw - (luck[f] if up else -luck[f])))
            g = pd.DataFrame(got, columns=["at", "x", "day", "paid", "mark", "raw", "net"])
            g = g[g["paid"].between(0.03, 0.97)]
            fee, k = c.taker_fee(g["paid"]), g["mark"].notna()
            tried("4 bot follows a jump of the 15-minute price", 1)
            rows.append({"jump within one second": f"{100 * size:.0f}c or more", "delay": f"{delay:g} s", "signals": signals, "filled": len(g), "ladder mid 3 s later minus price paid": cents(g.loc[k, "mark"], g[k], t=True), "same after the fee": cents(g.loc[k, "mark"] - fee[k.to_numpy()], g[k], t=True), "held to the close, net raw": cents(g["raw"] - fee, g), "held to the close, net": cents(g["net"] - fee, g, t=True)})
    show("4k. A bot that takes the ladder when the 15-minute price jumps first, random instants 1 Aug-15 Nov", rows)


# --------------------------------------------------------------------------- #
# 5. How much trades where
# --------------------------------------------------------------------------- #


def volumes(volume: pd.DataFrame, prints: pd.DataFrame) -> None:
    n = volume["event"].nunique()
    v = volume.copy()
    v["when"] = pd.cut(v["left"], (0, 1, 2, 3, 5, 10, 15, 20, 30, 45, 59), labels=["1", "2", "3", "5-4", "10-6", "15-11", "20-16", "30-21", "45-31", "59-46"])
    minutes = {"1": 1, "2": 1, "3": 1, "5-4": 2, "10-6": 5, "15-11": 5, "20-16": 5, "30-21": 10, "45-31": 15, "59-46": 14}
    v["away"] = pd.cut(v["steps"], (-1, 0, 1, 2, 4, 9, 20), labels=["under $100", "$100-200", "$200-300", "$300-500", "$500-1,000", "over $1,000"])
    a = v.pivot_table(index="when", columns="away", values="contracts", aggfunc="sum", observed=False).fillna(0)
    rows = [{"minutes left": w, **{k: f"{a.loc[w, k] / n / minutes[w]:,.0f}" for k in a.columns}, "all strikes": f"{a.loc[w].sum() / n / minutes[w]:,.0f}"} for w in a.index[::-1]]
    show("5a. Contracts traded per minute in one hour's ladder (both sides, average over 452 hours), by distance of the strike from spot", rows)
    names = {0: "", 1: "50-65c", 2: "65-80c", 3: "80-90c", 4: "90-95c", 5: "95-99c", 6: "over 99c"}
    v["cost"] = v["price"].map(names)
    b = v.pivot_table(index="when", columns="cost", values="contracts", aggfunc="sum", observed=False).fillna(0)
    order = [names[k] for k in range(1, 7) if names[k] in b.columns]
    rows = [{"minutes left": w, **{k: f"{b.loc[w, k] / n / minutes[w]:,.0f}" for k in order}} for w in b.index[::-1]]
    show("5b. The same by price of the favourite at that strike", rows)
    per_hour = v.groupby("event")["contracts"].sum()
    say(f"\nContracts per hourly ladder: median {per_hour.median():,.0f}, one hour in ten below {per_hour.quantile(0.1):,.0f}, one in ten above {per_hour.quantile(0.9):,.0f}.")
    paid = prints["paid"] * prints["count"]
    say(f"Random prints August-November: median trade {prints['count'].median():,.0f} contracts (${paid.median():,.2f}), one in ten above {prints['count'].quantile(0.9):,.0f} contracts (${paid.quantile(0.9):,.0f}).")


# --------------------------------------------------------------------------- #
# 6. Resting orders (no fee): the only cheaper way in
# --------------------------------------------------------------------------- #


def resting(p: pd.DataFrame) -> None:
    d = p[p["have"]]
    code, keys = pd.factorize(d["event"].to_numpy() * 1_000_000 + d["strike"].to_numpy())
    n = len(keys)
    a = {}
    for k in ("bid", "ask", "ask_lo1", "bid_hi1", "low1", "high1", "luck4", "vol1"):
        a[k] = np.full((n, 59), np.nan)
        a[k][code, 59 - d["left"].to_numpy()] = d[k].to_numpy()
    first = d.groupby(code)[["y", "x", "day", "half"]].first().reset_index(drop=True)
    y = first["y"].to_numpy()

    def rest(lefts: range, wait: int, rule: str, below: float, lo: float, hi: float, side: str) -> dict:
        parts, orders = [], 0
        for left in lefts:
            j = 59 - left
            bid, ask = a["bid"][:, j], a["ask"][:, j]
            mid = (bid + ask) / 2
            on_yes = (mid >= 0.5) == (side == "favourite")
            mine = np.where(on_yes, bid, 1 - ask) - below
            cost = np.where(on_yes, mid, 1 - mid)
            open_ = ~np.isnan(mid) & (cost >= lo) & (cost < hi) & (mine >= 0.01)
            orders += int(open_.sum())
            filled, luck = np.zeros(n, bool), np.zeros(n)
            with np.errstate(invalid="ignore"):
                for m in range(j, min(j + wait, 59)):
                    if rule == "through":  # the other side's quote comes down to our price
                        hit = np.where(on_yes, a["ask_lo1"][:, m] <= mine + 1e-9, a["bid_hi1"][:, m] >= 1 - mine - 1e-9)
                    else:  # anything trades at our price or worse
                        hit = np.where(on_yes, a["low1"][:, m] <= mine + 1e-9, a["high1"][:, m] >= 1 - mine - 1e-9)
                    new = open_ & ~filled & hit
                    luck[new] = np.where(on_yes, a["luck4"][:, m], -a["luck4"][:, m])[new]
                    filled |= new
            g = first[filled].assign(paid=mine[filled], raw=(np.where(on_yes, y, 1 - y) - mine)[filled])
            g["net"] = g["raw"] - luck[filled]
            parts.append(g)
        g = pd.concat(parts, ignore_index=True)
        tried("6 resting orders", 1)
        return {
            "orders": orders,
            "filled": f"{len(g) / max(orders, 1):.0%}",
            "mean price": f"{100 * g['paid'].mean():.0f}",
            "net raw": cents(g["raw"], g),
            "net": cents(g["net"], g, t=True),
            **{h: cents(u["net"], u) for h, u in g.groupby("half")},
        }

    rows = []
    for side, lo, hi in (("favourite", 0.6, 0.95), ("longshot", 0.05, 0.4)):
        for rule in ("through", "touch"):
            for wait in (1, 5, 60):
                for below in (0.0, 0.02):
                    rows.append({"bid for the": side, "counts as filled when": rule, "order lives": f"{wait} min" if wait < 60 else "to the close", "placed": "at the best bid" if below == 0 else "2c below it", **rest(range(50, 9, -5), wait, rule, below, lo, hi, side)})
    show("6a. Resting bids, no fee: favourite 60-95c or longshot 5-40c, placed at minutes 50, 45 .. 10", rows)
    rows = []
    for lo, hi in ((0.5, 0.65), (0.65, 0.8), (0.8, 0.9), (0.9, 0.95), (0.95, 0.99)):
        for lefts in (range(55, 29, -5), range(25, 9, -5)):
            for rule in ("through", "touch"):
                rows.append({"favourite's price": f"{100 * lo:.0f}-{100 * hi:.0f}c", "placed with minutes left": f"{max(lefts)}-{min(lefts)}", "counts as filled when": rule, **rest(lefts, 2, rule, 0.0, lo, hi, "favourite")})
    show("6b. Resting bids on the favourite for two minutes, by price and time", rows)


def resting_by_odds(q: pd.DataFrame) -> None:
    """Bid at the best bid for one minute wherever our odds say that bid is cheap."""
    g0, rows = q[q["left"] >= 2], []
    for m in ("ladder vol", "t4", "ladder curve"):
        for edge in (0.01, 0.02, 0.03):
            for rule in ("through", "touch"):
                gain_yes, gain_no = g0[m] - g0["bid"], g0["ask"] - g0[m]
                hit = np.maximum(gain_yes, gain_no) > edge + 0.005
                g, yes = g0[hit], (gain_yes > gain_no)[hit].to_numpy()
                mine = np.where(yes, g["bid"], 1 - g["ask"])
                if rule == "through":
                    filled = np.where(yes, g["ask_lo1"] <= mine + 1e-9, g["bid_hi1"] >= 1 - mine - 1e-9)
                else:
                    filled = np.where(yes, g["low1"] <= mine + 1e-9, g["high1"] >= 1 - mine - 1e-9)
                f, side, paid = g[filled], yes[filled], mine[filled]
                raw = np.where(side, f["y"], 1 - f["y"]) - paid
                net = raw - np.where(side, f["luck4"], -f["luck4"])
                tried("6 resting orders", 1)
                rows.append({"odds": m, "bid cheap by": f"over {100 * edge + 0.5:.1f}c", "counts as filled when": rule, "orders": len(g), "filled": f"{filled.mean():.0%}", "mean price": f"{100 * paid.mean():.0f}", "net raw": cents(raw, f), "net": cents(net, f, t=True), **{h: cents(net[(f["half"] == h).to_numpy()], f[f["half"] == h]) for h in ("27 Nov-6 Dec", "7-16 Dec")}})
    show("6c. Resting bids chosen by our odds, one minute at the best bid, minutes 59 to 2", rows)


def makers(taken: pd.DataFrame) -> None:
    """The other side of the random prints: what resting orders earned, and what joining their queue would have."""
    d = taken.sort_values(["at", "strike", "taker_yes", "time"]).reset_index(drop=True)
    side = d["taker_yes"].to_numpy()
    d["mine"] = np.where(side, 1 - d["price"], d["price"])
    d["won"], d["worth"] = np.where(side, 1 - d["y"], d["y"]), np.where(side, 1 - d["y"] + d["luck4"], d["y"] - d["luck4"])
    k = ["at", "strike", "taker_yes"]
    d["joined"] = d.groupby(k)["mine"].transform("first")
    waited = (d["time"] - d.groupby(k)["time"].transform("first")).dt.total_seconds() >= 0.25

    def line(name: str, g: pd.DataFrame, price: str) -> dict:
        net = g["worth"] - g[price]
        return {"resting order": name, "fills": len(g), "hours": g["x"].nunique(), "mean price": f"{100 * g[price].mean():.0f}", "net raw": cents(g["won"] - g[price], g), "net": cents(net, g, t=True), **{h: cents(net[g["half"] == h], g[g["half"] == h]) for h in ("August", "Sep-15 Nov")}}

    one = d.groupby(k, as_index=False).first()
    touch = d[waited & (d["mine"] <= d["joined"] + 1e-9)].groupby(k, as_index=False).first()
    through = d[waited & (d["mine"] < d["joined"] - 1e-9)].groupby(k, as_index=False).first()
    rows = []
    for name, f, price in (("orders that were really filled", one, "mine"), ("join the bid that was just hit, filled at the next hit", touch, "joined"), ("join it, filled only when the price trades through", through, "joined")):
        for who, g in (("favourite", f[f[price] >= 0.5]), ("longshot", f[f[price] < 0.5])):
            tried("6 resting orders", 1)
            rows.append(line(f"{name}: {who}", g, price))
    for name, f in (("next hit", touch), ("traded through", through)):
        for lo, hi in ((0.5, 0.65), (0.65, 0.8), (0.8, 0.9), (0.9, 0.95), (0.95, 1.0)):
            tried("6 resting orders", 1)
            rows.append(line(f"join, {name}: favourite at {100 * lo:.0f}-{100 * hi:.0f}c", f[(f["joined"] >= lo) & (f["joined"] < hi)], "joined"))
    show("6d. Resting orders inside the random instants, 1 Aug-15 Nov (one per instant, strike and side; instants last about nine seconds)", rows)


def improve_the_bid(p: pd.DataFrame) -> None:
    """First in the queue: bid one cent better than the best bid when the spread leaves room for it."""
    d = p[p["have"] & (p["left"] >= 2)]
    spread, mid = (d["ask"] - d["bid"]).round(4), (d["bid"] + d["ask"]) / 2
    rows = []
    for side in ("favourite", "longshot"):
        for lo, hi in ((0.5, 0.95), (0.5, 0.8), (0.8, 0.95)):
            for wide in (0.02, 0.03):
                price = np.maximum(mid, 1 - mid)
                k = (spread >= wide - 1e-9) & (price >= lo) & (price < hi)
                g, yes = d[k], ((mid >= 0.5) == (side == "favourite"))[k].to_numpy()
                mine = np.where(yes, g["bid"], 1 - g["ask"]) + 0.01
                hit = np.where(yes, g["low1"] <= mine + 1e-9, g["high1"] >= 1 - mine - 1e-9)
                f, on, paid = g[hit], yes[hit], mine[hit]
                raw = np.where(on, f["y"], 1 - f["y"]) - paid
                net = raw - np.where(on, f["luck4"], -f["luck4"])
                tried("6 resting orders", 1)
                rows.append({"bid for the": side, "favourite's price": f"{100 * lo:.0f}-{100 * hi:.0f}c", "spread at least": f"{100 * wide:.0f}c", "orders": len(g), "filled": f"{hit.mean():.0%}", "hours": f["x"].nunique(), "net raw": cents(raw, f), "net": cents(net, f, t=True), **{h: cents(net[(f["half"] == h).to_numpy()], f[f["half"] == h]) for h in ("27 Nov-6 Dec", "7-16 Dec")}})
    show(f"6e. One cent better than the best bid for one minute, only when the spread is wide ({(spread >= 0.02).mean():.0%} of quotes have 2c or more)", rows)


# --------------------------------------------------------------------------- #
# 7. The best-looking rule of every family in all four periods
# --------------------------------------------------------------------------- #


def shortlist(p: pd.DataFrame, q: pd.DataFrame, taken: pd.DataFrame, state: State) -> None:
    one, s = one_each(taken), sides(p[p["have"]])
    size = lambda x: np.sqrt(state.vol.settlement_variance(x - LIFE, x)) * 1e4  # noqa: E731
    weekend = lambda d: (d["day"] + c.GRID_START.dayofweek) % 7 >= 5  # noqa: E731
    takes = {
        "take the favourite at 65-90c, 15 to 5 minutes left": lambda d: d["left"].between(5, 15),
        "take the favourite at 65-90c when the hour is expected to move under 0.35%": lambda d: (size(d["x"].to_numpy()) < 35) & (d["left"] >= 1),
        "take the favourite at 65-90c at weekends": lambda d: weekend(d) & (d["left"] >= 1),
        "take the favourite at 65-90c, any time": lambda d: d["left"] >= 1,
    }
    cells = {}
    for name, rule in takes.items():
        u, v = one[one["paid"].between(0.65, 0.9) & rule(one)], s[s["paid"].between(0.65, 0.9) & rule(s)]
        cells[name] = (u.assign(v=u["net"], raw=u["net_raw"]), v.assign(v=v["net"], raw=v["net_raw"]))
    ours = np.where(one["taker_yes"], one["model"], 1 - one["model"])
    for edge in (0.05, 0.08):
        u = one[ours - one["paid"] - one["fee"] > edge]
        v = buy_when(q[q["left"] >= 2], q.loc[q["left"] >= 2, "t5"].to_numpy(), edge, False)
        cells[f"take what our t5 odds call cheap by over {100 * edge:.0f}c"] = (u.assign(v=u["net4"], raw=u["net_raw"]), v.assign(v=v["net"]))
    rows = []
    for name, (u, v) in cells.items():
        parts = [u[u["half"] == "August"], u[u["half"] == "Sep-15 Nov"], v[v["half"] == "27 Nov-6 Dec"], v[v["half"] == "7-16 Dec"]]
        rows.append({"rule": name, "Aug-Nov prints, raw": cents(u["raw"], u), "Aug-Nov prints, net": cents(u["v"], u, t=True), "Dec quotes, raw": cents(v["raw"], v), "Dec quotes, net": cents(v["v"], v, t=True), **{h: cents(k["v"], k) for h, k in zip(("August", "Sep-15 Nov", "27 Nov-6 Dec", "7-16 Dec"), parts)}})
    show("7. The best-looking taker rules in all four periods (net cents per contract after the fee)", rows)


def main() -> None:
    start = time.time()
    CACHE.mkdir(parents=True, exist_ok=True)
    state = State()
    quotes = cached("quotes", QUOTE_SOURCES, lambda: build_quotes(state))
    prints = cached("prints", slice_sources(), lambda: build_prints(state))
    pairs = cached("pairs", PAIR_SOURCES, lambda: build_pairs(state))
    print("tables ready", round(time.time() - start, 1), "s")
    panel = quotes["panel"]
    check_luck(state)
    check_lag(panel, state)
    calibration_quotes(panel)
    best_cell_elsewhere(panel)
    taken = calibration_prints(prints["ladder"])
    four_periods(panel, taken)
    q = with_models(panel)
    odds(q)
    volatility_race(q, state)
    money(q)
    odds_on_prints(taken)
    wings(panel, taken, state)
    out_of_order(quotes["order"])
    two_markets(pairs["pairs"], prints["ticks"])
    who_moves_first(prints["ticks"], taken, prints["quarter"])
    follow_the_jump(taken, prints["quarter"])
    volumes(quotes["volume"], taken)
    resting(panel)
    resting_by_odds(q)
    makers(taken)
    improve_the_bid(panel)
    shortlist(panel, q, taken, state)
    say(f"\nVariants looked at: {sum(TRIED.values())} {TRIED}")
    (CACHE / "tables.md").write_text("\n".join(OUT))
    print("done", round(time.time() - start, 1), "s")


if __name__ == "__main__":
    main()
