import { UPDOWN_SERIES } from "@ktrader/kalshi/coins"
import { describe, expect, it } from "vitest"

import { blobLike } from "../jobs/testing/market"
import {
  datasetProblem,
  marketsIn,
  missingDay,
  RESERVED,
  SEARCH_SHUT_FROM,
  shutFrom,
} from "./days"

const HOUR = 3_600_000
const DAY = 24 * HOUR

describe("the days that a search may read", () => {
  it("end before the locked days for every series", () => {
    for (const { series } of UPDOWN_SERIES)
      expect(shutFrom(series), series).toBeLessThanOrEqual(SEARCH_SHUT_FROM)
  })

  it("leave out what an experiment keeps for itself, for every pair of currencies", () => {
    const evenings = RESERVED.find(
      ({ experiment }) => experiment === "currencies-on-new-evenings"
    )
    for (const series of ["KXEURUSD15M", "KXGBPUSD15M", "KXUSDJPY15M"])
      expect(evenings?.series.test(series), series).toBe(true)
    for (const series of ["KXBTC15M", "KXGOLD15M", "KXETH15M"])
      expect(evenings?.series.test(series), series).toBe(false)
  })

  it("cannot be opened by asking for them", async () => {
    const ask = marketsIn(
      blobLike(),
      "btc-15m",
      { from: Date.UTC(2026, 10, 1), to: Date.UTC(2026, 11, 7) },
      new AbortController().signal
    )
    await expect(ask).rejects.toThrow(/shut/)
  })

  it("are all there, or were empty, or the plan does not run", () => {
    const day = (at: number, more = 0) => ({
      ...{ name: at.toString(), markets: 96, bytes: 1 },
      from: at * DAY,
      to: (at + 1) * DAY - more,
    })
    const span = { from: 10 * DAY, to: 14 * DAY }
    const shards = [day(10), day(11, HOUR), day(13)]
    expect(missingDay({ shards }, span)).toBe(12 * DAY)
    const emptyDays = [{ from: 12 * DAY, to: 13 * DAY, missingEvents: 96 }]
    expect(missingDay({ shards, emptyDays }, span)).toBeNull()
    expect(missingDay({ shards }, { from: 13 * DAY, to: 15 * DAY })).toBe(
      14 * DAY
    )
  })

  it("are of datasets whose contracts settle one by one", () => {
    expect(datasetProblem("btc-15m")).toBeNull()
    expect(datasetProblem("btc-hourly")).toMatch(/no form/)
    expect(datasetProblem("nothing")).toMatch(/no dataset/)
  })
})
