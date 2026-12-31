"""How big is the prize for a bot on KXBTC15M, and who collects it today?

Every fill has a taker, who pays the spread and the fee, and a maker, whose resting order was
hit and who pays no fee.  Their gross results are exact mirror images, so complete trade tapes
show what all makers earned together.  Two views:

  settled   hold every fill to settlement.  Unbiased, but one coin flip per window: noisy.
  drift     value the fill at the market price 1, 10 and 60 seconds later.  Far less noise;
            it shows how much of the quoted spread is left once the price has moved.

Development period only.  Usage:
  uv run --with pandas --with pyarrow --with scipy python research/study/opportunity.py
"""

from __future__ import annotations

import json

import numpy as np
import pandas as pd

import common as c

HORIZONS = (1, 10, 60)


def load_tapes() -> pd.DataFrame:
    """Complete development-period tapes from both downloaders, one row per print."""
    frames = []
    old = c.DATA / "kalshi/trades_sample/KXBTC15M"
    for line in (old / "_ledger.jsonl").read_text().splitlines():
        e = json.loads(line)
        if e["complete"] and pd.Timestamp(e["close_time"]) <= c.HOLDOUT_15M:
            f = pd.read_parquet(old / f"{e['ticker']}.parquet")
            frames.append(pd.DataFrame({"ticker": e["ticker"], "time": f["created_time"], "p": f["yes_price"].astype(float).round(4), "n": f["count"], "yes": f["taker_yes"]}))
    new = c.DATA / "kalshi/tapes/full"
    if (new / "ledger.jsonl").exists():
        good = {json.loads(x)["ticker"] for x in (new / "ledger.jsonl").read_text().splitlines() if json.loads(x).get("complete")}
        have = {f["ticker"].iloc[0] for f in frames}
        for part in sorted(new.glob("part-*.parquet")):
            f = pd.read_parquet(part)
            f["ticker"] = f["ticker"].astype(str)
            f = f[f["ticker"].isin(good - have)]
            frames.append(pd.DataFrame({"ticker": f["ticker"], "time": f["time"], "p": f["yes_mills"] / 1000, "n": f["count"], "yes": f["taker_yes"]}))
    tapes = pd.concat(frames, ignore_index=True)
    return tapes.astype({"yes": bool, "p": float, "n": float})


def add_drift(w: pd.DataFrame) -> pd.DataFrame:
    """Market price h seconds after each print: midpoint of the latest print on either side."""
    t = w["time"].dt.tz_localize(None).to_numpy(dtype="datetime64[us]").astype(np.int64)
    p = w["p"].to_numpy()
    ask = pd.Series(np.where(w["yes"], p, np.nan)).ffill().to_numpy()
    bid = pd.Series(np.where(w["yes"], np.nan, p)).ffill().to_numpy()
    mid = np.where(np.isnan(ask), bid, np.where(np.isnan(bid), ask, (ask + bid) / 2))
    for h in HORIZONS:
        j = np.searchsorted(t, t + h * 1_000_000, side="right") - 1
        later = mid[j]
        w[f"d{h}"] = np.where(w["yes"], p - later, later - p)  # maker's gain per contract
        w.loc[t + h * 1_000_000 > t[-1], f"d{h}"] = np.nan
    return w


def price_group(p: pd.Series) -> pd.Series:
    """By the price of the cheaper side: 2c and 98c are both "2-5c"."""
    cheap = np.minimum(p, 1 - p).round(4)  # 1 - 0.98 is a little more than 0.02
    return pd.cut(cheap, [0, 0.02, 0.05, 0.1, 0.2, 0.35, 0.5001], right=False, labels=["<2c", "2-5c", "5-10c", "10-20c", "20-35c", "35-50c"])


def main() -> None:
    m = pd.read_parquet(c.DATA / "kalshi/kxbtc15m_markets.parquet", columns=["ticker", "open_time", "close_time", "result", "volume"])
    tapes = load_tapes().merge(m, on="ticker").sort_values(["ticker", "time"], kind="stable")
    tapes = pd.concat([add_drift(g.copy()) for _, g in tapes.groupby("ticker", sort=False)], ignore_index=True)
    won = (tapes["result"].to_numpy(dtype=object) == "yes") == tapes["yes"].to_numpy()
    paid = np.where(tapes["yes"], tapes["p"], 1 - tapes["p"])
    tapes["maker"] = paid - won
    tapes["fee"] = c.taker_fee(paid)
    tapes["notional"] = paid
    for k in ["maker", "fee", "notional", *[f"d{h}" for h in HORIZONS]]:
        tapes[f"${k}"] = tapes[k] * tapes["n"]
    tapes["month"] = tapes["close_time"].dt.strftime("%Y-%m")
    w = tapes.groupby("ticker").agg(n=("n", "sum"), prints=("n", "size"), close=("close_time", "first"), **{k: (f"${k}", "sum") for k in ["maker", "fee", "notional", *[f"d{h}" for h in HORIZONS]]})
    day = w["close"].dt.floor("D")
    print(f"{len(w)} complete windows, {day.nunique()} days, {w.n.sum() / 1e6:.1f}M contracts, {w.prints.sum():,} prints\n")

    def ratio(frame: pd.DataFrame, k: str) -> str:
        """Contract-weighted cents per contract, with a window-clustered margin of error."""
        r = frame[k].sum() / frame["n"].sum()
        se = np.sqrt(((frame[k] - r * frame["n"]) ** 2).sum()) / frame["n"].sum()
        return f"{100 * r:+.2f} ±{196 * se:.2f}"

    print("cents per contract, weighted by size (± is a 95% margin)")
    rows = []
    for name, f in [("all", w), *[(k, w[w["close"].dt.strftime("%Y-%m") == k]) for k in sorted(w["close"].dt.strftime("%Y-%m").unique())]]:
        rows.append({"period": name, "windows": len(f), "contracts/window": f"{f.n.mean():,.0f}", "price paid c": f"{100 * f.notional.sum() / f.n.sum():.1f}", "fee c": f"{100 * f.fee.sum() / f.n.sum():.2f}", "maker settled": ratio(f, "maker"), **{f"maker after {h}s": ratio(f, f"d{h}") for h in HORIZONS}})
    print(pd.DataFrame(rows).to_string(index=False))

    left = (tapes["close_time"] - tapes["time"]).dt.total_seconds() / 60
    tapes["minutes left"] = pd.cut(left, [-1, 1, 2, 5, 10, 15.1], labels=["0-1", "1-2", "2-5", "5-10", "10-15"])
    tapes["price"] = price_group(tapes["p"])
    for by in ("minutes left", "price"):
        out = []
        for key, f in tapes.groupby(by, observed=True):
            g = f.groupby("ticker").agg(n=("n", "sum"), **{k: (f"${k}", "sum") for k in ["maker", *[f"d{h}" for h in HORIZONS]]})
            out.append({by: key, "share of volume": f"{f.n.sum() / tapes.n.sum():.0%}", "maker settled": ratio(g, "maker"), **{f"after {h}s": ratio(g, f"d{h}") for h in HORIZONS}})
        print("\nby", by)
        print(pd.DataFrame(out).to_string(index=False))

    recent = m[(m["close_time"] > c.HOLDOUT_15M - pd.Timedelta(days=28)) & (m["close_time"] <= c.HOLDOUT_15M)]
    print(f"\nmarket size, last 28 development days: {recent.volume.median():,.0f} contracts in the median window, {recent.volume.sum() / 28 / 1e6:,.0f}M contracts a day")


if __name__ == "__main__":
    main()
