import { WHOLE_CENTS } from "@ktrader/core/ticks"
import { expect, it } from "vitest"

import { marketFacts, minuteBar } from "./market-facts"

const spec = {
  ticker: "KXETH15M-30JAN021215-15",
  kind: "updown",
  openTs: 1_000,
  closeTs: 901_000,
  floorStrike: 3_000,
  capStrike: null,
  floorInclusive: true,
  bands: WHOLE_CENTS,
  fees: { kind: "quadratic", multiplier: 1 },
} as const

it("names the official index and how the contract settles on it", () => {
  expect(marketFacts(spec)).toEqual({
    kind: "updown",
    openTs: 1_000,
    closeTs: 901_000,
    floorStrike: 3_000,
    capStrike: null,
    floorInclusive: true,
    bands: WHOLE_CENTS,
    fees: { kind: "quadratic", multiplier: 1 },
    decimals: 2,
    index: "ETHUSD_RTI",
    averageSeconds: 60,
    listedTs: null,
    seriesSinceTs: null,
    eventStrikes: null,
    before: null,
  })
  expect(marketFacts({ ...spec, decimals: 4 }).decimals).toBe(4)
})

it("says of a market that settles on no official index that it has none", () => {
  for (const ticker of ["KXNOBODY-30JAN02-T1", "KXWTI-30JAN02-T70"])
    expect(marketFacts({ ...spec, ticker }).index).toBeNull()
})

it("keeps the strikes of the event in order, and the cap of a contract without a floor", () => {
  const event = [
    { floorStrike: 3_100, capStrike: 3_200 },
    { floorStrike: null, capStrike: 2_999 },
    { floorStrike: 3_000, capStrike: 3_099 },
    { floorStrike: null, capStrike: null },
  ]
  expect(
    marketFacts(spec, { event, before: "no", listedTs: 5, seriesSinceTs: 4 })
  ).toMatchObject({
    ...{ eventStrikes: [2_999, 3_000, 3_100], before: "no" },
    ...{ listedTs: 5, seriesSinceTs: 4 },
  })
})

it("makes a bar of a candle, with nobody where a side is empty", () => {
  const flat = (price: number) => ({
    ...{ open: price, high: price + 100, low: price - 100, close: price },
  })
  const candle = {
    ...{ endTs: 60_000, bid: flat(4_500), ask: flat(4_700) },
    ...{ price: flat(4_600), qty: 300 },
  }
  expect(minuteBar(candle, 900)).toEqual({
    ...{ endTs: 60_000, bid: 4_500, ask: 4_700 },
    price: { high: 4_700, low: 4_500, close: 4_600 },
    ...{ qty: 300, openInterest: 900 },
  })
  expect(
    minuteBar({ ...candle, bid: flat(0), ask: flat(10_000), price: null })
  ).toMatchObject({ bid: null, ask: null, price: null, openInterest: null })
})
