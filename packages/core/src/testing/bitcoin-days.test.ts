import { describe, expect, it } from "vitest"

import { FINE_TAILS, isValidPrice, WHOLE_CENTS } from "../ticks"
import { bitcoinDays } from "./bitcoin-days"

const QUARTER = 15

describe("bitcoinDays", () => {
  const days = bitcoinDays({ seed: 5, days: 2 })

  it("puts the window that closes with an hour on the hour's own path", () => {
    for (const { windows, hourly } of days) {
      expect(windows).toHaveLength(96)
      expect(hourly).toHaveLength(240)
      const byClose = new Map(windows.map((one) => [one.closeTs, one]))
      for (const level of hourly) {
        const window = byClose.get(level.closeTs)
        expect(window?.index).toEqual(level.index.slice(-QUARTER))
        // The price at the window's open is its strike, and the hour saw it too.
        expect(window?.floorStrike).toBeCloseTo(
          level.index.at(-QUARTER - 1) ?? 0,
          2
        )
      }
    }
  })

  it("quotes only prices that an order can have", () => {
    for (const { windows, hourly } of days)
      for (const market of [...windows, ...hourly]) {
        const bands = market.kind === "updown" ? FINE_TAILS : WHOLE_CENTS
        for (const column of [market.bid, market.ask, market.low, market.high])
          for (const price of column)
            expect(price === 0 || isValidPrice(price, bands)).toBe(true)
        market.ask.forEach((ask, bar) => {
          if (ask > 0) expect(market.bid[bar]).toBeLessThan(ask)
        })
      }
  })

  it("is the same for the same seed, and another one for another", () => {
    expect(bitcoinDays({ seed: 5, days: 2 })).toEqual(days)
    expect(bitcoinDays({ seed: 6, days: 2 })).not.toEqual(days)
  })
})
