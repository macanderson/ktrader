/** Invented contracts for tests, named and spaced like Kalshi's. */
import type { MarketSpec } from "@ktrader/core"

import { BITCOIN, BITCOIN_15M } from "../coins"
import type { UpDownSeries } from "../coins"
import { formatEvent, formatMarket, windowMs } from "../tickers"

/** Early January, New York time, far from maintenance and clock changes. */
export const NOON = Date.parse("2027-01-05T17:00:00Z")

/** The up-or-down contract that opens at `openTs`: Bitcoin's 15-minute one unless another series is named. */
export function windowSpec(
  openTs: number,
  change: Partial<MarketSpec> = {},
  of: UpDownSeries = BITCOIN_15M
): MarketSpec {
  const { series, coin, minutes } = of
  const closeTs = openTs + windowMs(of)
  return {
    ticker: formatMarket({ series, closeTs, strike: { kind: "updown" } }),
    eventTicker: formatEvent(series, closeTs),
    seriesTicker: series,
    kind: "updown",
    title: `${coin.id} price up in next ${minutes} mins?`,
    label: "Up",
    openTs,
    closeTs,
    floorStrike: 60_000,
    capStrike: null,
    floorInclusive: true,
    bands: [
      { from: 10, to: 1_000, step: 10 },
      { from: 1_000, to: 9_000, step: 100 },
      { from: 9_000, to: 9_990, step: 10 },
    ],
    fees: { kind: "quadratic", multiplier: 1 },
    shard: 2,
    status: "open",
    result: null,
    settledAt: null,
    // As `specFrom` reads a market: both are left out for Bitcoin.
    ...(coin.decimals !== 2 && { decimals: coin.decimals }),
    ...(coin !== BITCOIN && { coin: coin.id }),
    ...change,
  }
}

/** A running clock that starts where a test wants it and can be moved ahead. */
export function testClock(start = NOON) {
  let offset = start - performance.now()
  return {
    now: (): number => Math.floor(performance.now() + offset),
    jump: (ms: number): void => {
      offset += ms
    },
  }
}
