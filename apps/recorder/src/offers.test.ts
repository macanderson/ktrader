import { CENT } from "@ktrader/core/units"
import { afterEach, describe, expect, it } from "vitest"

import { DAY, HOUR, hourStart } from "./format"
import type { Line } from "./format"
import { recordedOffers } from "./offers"
import { cleanFolders } from "./testing/files"
import { recording } from "./testing/stored"

afterEach(cleanFolders)

const HOUR_15 = "2027-01-05T15"
const HOUR_16 = "2027-01-05T16"
const T = hourStart(HOUR_15)
const SERIES = "KXETH15M"
const TICKER = `${SERIES}-27JAN051515-15`
const OPEN_AT = T + HOUR + 28 * DAY

/** The recorder has both sides in YES prices. */
const snapshot = (seenTs: number, bid: string, ask: string): Line => ({
  ...{ t: "snapshot", ts: seenTs - 2, seenTs, sentTs: seenTs - 1, seq: 1 },
  msg: {
    market_ticker: TICKER,
    yes_dollars_fp: [[bid, "10.00"]],
    no_dollars_fp: [[ask, "10.00"]],
  },
  src: "kalshi",
})

async function offers(now: number) {
  const test = await recording([SERIES], HOUR_15)
  await test.record(
    [
      [SERIES, snapshot(T + 1_000, "0.4000", "0.4200")],
      [SERIES, snapshot(T + 5_000, "0.4500", "0.4700")],
    ],
    HOUR_16
  )
  return recordedOffers(test.primary, now)
}

describe("recordedOffers", () => {
  it("gives the best offer for either side at that moment", async () => {
    const at = await offers(OPEN_AT)
    // Whoever bids 40 cents for YES sells NO at 60.
    expect(await at(TICKER, "yes", T + 2_000)).toBe(42 * CENT)
    expect(await at(TICKER, "no", T + 2_000)).toBe(60 * CENT)
    expect(await at(TICKER, "yes", T + 6_000)).toBe(47 * CENT)
  })

  it("knows nothing before the first book, of another market and of an hour that nobody recorded", async () => {
    const at = await offers(OPEN_AT)
    for (const [ticker, ts] of [
      [TICKER, T],
      [`${SERIES}-27JAN051530-30`, T + 2_000],
      [TICKER, T - HOUR],
      ["KXSOL15M-27JAN051515-15", T + 2_000],
    ] as const)
      expect(await at(ticker, "yes", ts)).toBeUndefined()
  })

  it("leaves a sealed hour sealed, and leaves no reason for opening it", async () => {
    const test = await recording([SERIES], HOUR_15)
    await test.record(
      [[SERIES, snapshot(T + 1_000, "0.4000", "0.4200")]],
      HOUR_16
    )
    const before = await test.primary.list("")
    const at = recordedOffers(test.primary, OPEN_AT - 1)
    expect(await at(TICKER, "yes", T + 2_000)).toBeUndefined()
    expect(await test.primary.list("")).toEqual(before)
  })
})
