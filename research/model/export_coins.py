"""Fit the price model of every coin but Bitcoin and write it out for the app.

Bitcoin's numbers come from ``export_params.py`` and stay as they are.  Every other coin gets the same numbers,
fitted with the same formulas on its own official index over the same weeks, and three more that are sized by
Bitcoin's:

  ordinaryMove    one standard deviation over 15 minutes on an ordinary day, as a share of the price: Bitcoin's
                  0.18% times how much livelier the coin's ordinary day was than Bitcoin's in the fitted weeks
  twinGap         strikes closer than this many dollars are the same bet: Bitcoin's 15 dollars, scaled by the size
                  of an ordinary move in dollars
  estimateError   how far our own estimate of the index is from the official average: Bitcoin's, scaled by the
                  size of an ordinary move.  It is not measured: that needs Kraken's and Bitstamp's prices of the coin

It writes

  packages/core/src/pricing/volatility-coins.json          the numbers, keyed by the coin ("ETH", "SOL" and so on)
  packages/core/src/pricing/volatility-golden-coins.json   made-up prices of each coin and what the study's
                                                           formulas answer for them, so that a test can hold
                                                           the app to it

Both files go into a public repository.  They hold fitted numbers and made-up prices, and never a reading of the
index: the made-up prices start at the power of ten nearest to the coin's price.

A coin is fitted when its index covers the fitted weeks, and left out otherwise.  ``data/kalshi/index/<COIN>/`` holds it
(``fetch/official_index.py``), and the older ``data/kalshi/coins/<COIN>_average.parquet``.

The numbers are a picture of the fitted weeks.  The daily rhythm goes by the UTC hour, so it shifts when the United
States change their clocks, and how lively a coin is changes over months.  Run this again, and ``export_params.py``
for Bitcoin, when the fitted weeks are more than a few weeks old.

Usage: uv run --with httpx --with pandas --with pyarrow --with scipy python research/model/export_coins.py
Then:  pnpm exec prettier --write packages/core/src/pricing/volatility-*coins.json
"""

from __future__ import annotations

import argparse
import json
import zlib

import numpy as np
import pandas as pd

import export_params as bitcoin
from coin_index import DATA, index_of, minute_variance
from export_params import LEVEL_FLOOR, OUT, QUIET_FLOOR, c, official

BITCOIN_MOVE = 0.0018  # ``ordinaryMove`` of Bitcoin in the app
BITCOIN_GAP = 15.0  # ``twinGap`` of Bitcoin in the app, dollars
BITCOIN_ERROR = 0.7e-4  # ``estimateError`` of Bitcoin in the app
MOST_HOLES = 0.02  # with more of its minutes missing, a coin is not fitted
# Decimals Kalshi rounds a strike and a result to (``custom_strike.round_digits`` of a settled market).
# A coin that is not listed here gets those of its index.
STRIKE_DIGITS = {"ETH": 2, "BNB": 2, "SOL": 4, "XRP": 4, "HYPE": 4, "DOGE": 7}
MAX_BYTES = 400_000


def ordinary_day(variance: np.ndarray) -> float:
    """The size of a 15-minute move on the middle day of the fitted weeks."""
    days = variance[1:].reshape(-1, c.DAY)
    return float(np.median(np.sqrt(15 * days.mean(axis=1))))


def rounded(value: float, digits: int = 3) -> float:
    return float(f"{value:.{digits}g}")


def coins_in_hand() -> list[str]:
    folders = {p.name for p in (DATA / "index").glob("*") if p.is_dir()}
    files = {p.name.removesuffix("_average.parquet") for p in (DATA / "coins").glob("*_average.parquet")}
    return sorted((folders | files) - {"BTC"})


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--coins", nargs="*", help="the coins to fit; left out: every coin with an index in data/kalshi")
    asked = parser.parse_args().coins or coins_in_hand()

    until = c.HOLDOUT_15M
    start = until - pd.Timedelta(days=official.LEARN_DAYS)
    own = official.Official(str(start.date()), until)
    bitcoin_day, bitcoin_price = ordinary_day(own._minute_variance()), float(np.nanmedian(own.index))

    params, vectors = {}, []
    for coin in asked:
        try:
            index, digits = index_of(coin, start, until)
        except FileNotFoundError as error:
            print(f"{coin}: left out, {error}")
            continue
        variance, holes = minute_variance(index)
        if holes > MOST_HOLES:
            print(f"{coin}: left out, {holes:.1%} of the minutes from {start.date()} to {until.date()} have no index")
            continue
        tables, weights = bitcoin.fit_on(variance, start)
        livelier = ordinary_day(variance) / bitcoin_day
        price = float(np.nanmedian(index))
        params[coin] = {
            "fittedFrom": str((until - pd.Timedelta(days=c.FIT_DAYS)).date()),
            "fittedTo": str(until.date()),
            "prices": f"Official {coin} index, squared moves over 15 seconds",
            "hours": tables[0].tolist(),
            "minutes": tables[1].tolist(),
            "lags": list(c.LAGS),
            "quietFloor": QUIET_FLOOR,
            "levelFloor": LEVEL_FLOOR,
            "horizons": [{"minutes": h, "weights": weights[h].tolist()} for h in c.HORIZONS],
            "ordinaryMove": rounded(BITCOIN_MOVE * livelier),
            "twinGap": rounded(BITCOIN_GAP * livelier * price / bitcoin_price),
            "estimateError": rounded(BITCOIN_ERROR * livelier),
        }

        # A Friday night running into Saturday, in the steps of the coin's own index.  The prices are made up:
        # they start at the power of ten nearest to the coin's price, and nothing else of the index is in them.
        rng = np.random.default_rng(zlib.crc32(coin.encode()))
        made_up_price = 10.0 ** round(np.log10(price))
        minutes = bitcoin.made_up(rng, np.full(c.DAY + 31, 4e-4 * livelier), repeat=0.02, price=made_up_price, digits=digits)
        strikes = STRIKE_DIGITS.get(coin, digits)
        vector = bitcoin.golden(coin, "2026-12-03T23:30:00Z", minutes, (c.DAY, c.DAY + 1, c.DAY + 30), tables, weights, digits=strikes)
        vectors.append({"coin": vector.pop("name"), "decimals": strikes, **vector})

        print(f"{coin}: {holes:.2%} of the minutes filled, ordinary move {params[coin]['ordinaryMove']:.3%} of the price ({livelier:.2f} times Bitcoin's), twin gap ${params[coin]['twinGap']:g}")
        for h in c.HORIZONS:
            print(f"   {h:>3} min: " + " ".join(f"{w:+.3f}" for w in weights[h]))

    written = {"volatility-coins.json": params, "volatility-golden-coins.json": vectors}
    for name, content in written.items():
        (OUT / name).write_text(json.dumps(content) + "\n")
        print(f"{name}: {(OUT / name).stat().st_size:,} bytes")
    assert sum((OUT / name).stat().st_size for name in written) < MAX_BYTES
    print(f"fitted to {until.date()}: {', '.join(params)}")


if __name__ == "__main__":
    main()
