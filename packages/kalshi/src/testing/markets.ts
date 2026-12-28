/** Invented contracts for tests, named and spaced like Kalshi's. */
import type { MarketSpec } from "@ktrader/core"

import { formatEvent, formatMarket } from "../tickers"

const MINUTE = 60_000

/** Early January, New York time, far from maintenance and clock changes. */
export const NOON = Date.parse("2027-01-05T17:00:00Z")

/** The 15-minute contract that opens at `openTs`. */
export function windowSpec(
  openTs: number,
  change: Partial<MarketSpec> = {}
): MarketSpec {
  const series = "KXBTC15M"
  const closeTs = openTs + 15 * MINUTE
  return {
    ticker: formatMarket({ series, closeTs, strike: { kind: "updown" } }),
    eventTicker: formatEvent(series, closeTs),
    seriesTicker: series,
    kind: "updown",
    title: "BTC price up in next 15 mins?",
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
