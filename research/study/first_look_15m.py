"""First look at the pre-registered KXBTC15M questions, development period only.

Q1  Is the Kalshi price calibrated, net of fee and spread?
Q2  Does the 15-minute reversal after large moves clear costs at Kalshi's actual asks?
Q3  Does the volatility-based fair value add information beyond the Kalshi mid?
Q4  Does trading the gap between fair value and price pay?
Q5  Does the Kalshi mid lag fair value by a minute or more?

Usage: uv run --with pandas --with pyarrow --with scipy python research/study/first_look_15m.py
"""

from __future__ import annotations

import numpy as np
import pandas as pd

import common as c

pd.set_option("display.width", 200)


def show(title: str, frame: pd.DataFrame) -> None:
    print(f"\n== {title}")
    print(frame.to_string(index=False, float_format=lambda v: f"{v:.4f}"))


def line(label: str, pnl: np.ndarray, day: np.ndarray, **extra: float) -> dict[str, float | str]:
    s = c.clustered(pnl, day)
    return {"rule": label, "trades": s["n"], "cents": 100 * s["mean"], "se": 100 * s["se"], "t": s["t"], **extra}


def main() -> None:
    d = pd.read_parquet(c.STUDY / "m15_dev.parquet")
    q = d[d["bid"].notna() & (d["bid"] > 0) & (d["ask"] < 1) & ~d["stale"]].copy()
    y, day = q["y"].to_numpy(), q["day"].to_numpy()

    # Q1 ------------------------------------------------------------------ #
    lead_yes = q["mid"] >= 0.5
    q["lead_pnl"] = np.where(lead_yes, c.buy_yes(y, q["ask"]), c.buy_no(y, q["bid"]))
    q["trail_pnl"] = np.where(lead_yes, c.buy_no(y, q["bid"]), c.buy_yes(y, q["ask"]))
    q["lead_p"] = np.where(lead_yes, q["mid"], 1 - q["mid"])
    q["lead_win"] = np.where(lead_yes, y, 1 - y)
    out = []
    for k, g in q.groupby("k"):
        a, b, e = c.clustered(g.lead_pnl, g.day), c.clustered(g.trail_pnl, g.day), c.clustered(g.lead_win - g.lead_p, g.day)
        out.append({"minute": k, "n": len(g), "leader_wins": g.lead_win.mean(), "gap_c": 100 * e["mean"], "gap_t": e["t"],
                    "buy_leader_c": 100 * a["mean"], "t_lead": a["t"], "buy_trailer_c": 100 * b["mean"], "t_trail": b["t"]})
    show("Q1a price vs outcome by minute (gap = leader's win rate minus its mid, cents)", pd.DataFrame(out))
    q["band"] = pd.cut(q["lead_p"], [0.5, 0.55, 0.6, 0.7, 0.8, 0.9, 0.95, 0.98, 1.0])
    out = []
    for band, g in q[q.k > 0].groupby("band", observed=True):
        a, b, e = c.clustered(g.lead_pnl, g.day), c.clustered(g.trail_pnl, g.day), c.clustered(g.lead_win - g.lead_p, g.day)
        out.append({"leader_price": str(band), "n": len(g), "gap_c": 100 * e["mean"], "gap_t": e["t"],
                    "buy_leader_c": 100 * a["mean"], "t_lead": a["t"], "buy_trailer_c": 100 * b["mean"], "t_trail": b["t"]})
    show("Q1b by price band, minutes 1-14 pooled", pd.DataFrame(out))

    # Q2 ------------------------------------------------------------------ #
    w = d[(d["k"] == 0) & d["oos"] & d["r1"].notna()].copy()
    w["u1"] = w["r1"] / w["sd_window"]
    w["flip"] = np.where(w["r1"] > 0, 1 - w["y"], w["y"])
    out = []
    for lo in (0, 0.5, 1, 1.5, 2, 3):
        g = w[w["u1"].abs() >= lo]
        s = c.clustered(g.flip - 0.5, g.day)
        out.append({"previous_move_sd": f">={lo}", "windows": len(g), "reversal_rate": g.flip.mean(), "t_vs_50%": s["t"]})
    show("Q2a outcome only, all windows since Dec 2025: how often the next window reverses", pd.DataFrame(out))
    out = []
    j = q.merge(w[["ticker", "u1"]], on="ticker")
    for k in (0, 1, 2, 3):
        for lo in (0, 1, 1.5, 2, 3):
            g = j[(j["k"] == k) & (j["u1"].abs() >= lo)]
            fade_yes = g["u1"] < 0
            pnl = np.where(fade_yes, c.buy_yes(g.y, g.ask), c.buy_no(g.y, g.bid))
            price = np.where(fade_yes, g.ask, 1 - g.bid)
            win = np.where(fade_yes, g.y, 1 - g.y)
            out.append(line(f"minute {k}, move >= {lo} sd", pnl, g.day, win=win.mean(), paid=price.mean()))
    show("Q2b bet on the reversal at Kalshi's ask, after fees", pd.DataFrame(out))

    # Q3 ------------------------------------------------------------------ #
    out = []
    m = q[(q["k"] > 0) & q["oos"]]
    for k, g in list(m.groupby("k")) + [("all", m)]:
        x = np.column_stack([np.ones(len(g)), c.logit(g.mid, 1e-3), c.logit(g.p_model, 1e-3)])
        fit = c.logistic(x, g.y.to_numpy(), g.day.to_numpy())
        a, b = c.scores(g.mid, g.y), c.scores(g.p_model, g.y)
        out.append({"minute": k, "n": len(g), "ll_market": a["logloss"], "ll_model": b["logloss"], "brier_market": a["brier"],
                    "brier_model": b["brier"], "w_market": fit.beta[1], "t_mkt": fit.t[1], "w_model": fit.beta[2], "t_model": fit.t[2]})
    show("Q3 market vs volatility model (joint logistic weights)", pd.DataFrame(out))

    # Q4 ------------------------------------------------------------------ #
    out = []
    for edge in (0.0, 0.01, 0.02, 0.03, 0.05, 0.08):
        yes = m["p_model"] - m["ask"] - c.taker_fee(m["ask"]) > edge
        no = m["bid"] - m["p_model"] - c.taker_fee(m["bid"]) > edge
        g = m[yes | no]
        pnl = np.where(yes[yes | no], c.buy_yes(g.y, g.ask), c.buy_no(g.y, g.bid))
        claimed = np.where(yes[yes | no], g.p_model - g.ask, g.bid - g.p_model)
        out.append(line(f"model edge after fee > {100 * edge:.0f}c", pnl, g.day, claimed_c=100 * claimed.mean() if len(g) else np.nan))
    show("Q4 buy whatever the model calls underpriced, at the ask, after fees", pd.DataFrame(out))

    # Q5 ------------------------------------------------------------------ #
    s = m.sort_values(["ticker", "k"])
    grp = s.groupby("ticker")
    s["dmid_next"] = grp["mid"].shift(-1) - s["mid"]
    s["dmid"] = s["mid"] - grp["mid"].shift(1)
    s["dmod"] = s["p_model"] - grp["p_model"].shift(1)
    s["gap"] = s["p_model"] - s["mid"]
    s = s.dropna(subset=["dmid_next", "dmid", "dmod"])
    out = []
    for name in ("dmod", "gap", "dmid"):
        g = s[s["mid"].between(0.05, 0.95)]
        x, z = g[name].to_numpy(), g["dmid_next"].to_numpy()
        slope = (x * z).sum() / (x * x).sum()
        r = c.clustered(x * (z - slope * x), g.day)
        se = r["se"] * len(x) / (x * x).sum()
        out.append({"predictor": name, "n": len(g), "slope": slope, "t": slope / se, "corr": np.corrcoef(x, z)[0, 1]})
    show("Q5 does last minute's fair-value move, or the gap, predict the next minute of the Kalshi mid?", pd.DataFrame(out))


if __name__ == "__main__":
    main()
