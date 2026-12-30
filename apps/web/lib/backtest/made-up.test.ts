import { describe, expect, it } from "vitest"

import { DAY, madeUpDays, MINUTE } from "./made-up"

const FIRST_DAY = Date.UTC(2026, 8, 7)
const made = (knowing = 0.04) =>
  madeUpDays({ firstDay: FIRST_DAY, days: 20, perDay: 32, knowing })

describe("madeUpDays", () => {
  it("fills every day with contracts that close in it", () => {
    const days = made()
    expect(days).toHaveLength(20)
    for (const [at, markets] of days.entries()) {
      expect(markets).toHaveLength(32)
      expect(markets.at(-1)?.closeTs).toBe(FIRST_DAY + (at + 1) * DAY)
      for (const { openTs, closeTs, bid } of markets) {
        expect(closeTs - openTs).toBe(15 * MINUTE)
        expect(closeTs).toBeGreaterThan(FIRST_DAY + at * DAY)
        expect(bid).toHaveLength(15)
      }
    }
  })

  it("is the same every time", () => {
    expect(made()).toEqual(made())
  })

  it("prices a contract at about its chance", () => {
    // Of the contracts that cost 60 to 80 cents after five minutes, about 7 in 10 end with yes.
    const some = made()
      .flat()
      .filter(({ bid }) => (bid[4] ?? 0) >= 6_000 && (bid[4] ?? 0) < 8_000)
    const won = some.filter(({ result }) => result === "yes").length
    expect(some.length).toBeGreaterThan(80)
    expect(won / some.length).toBeGreaterThan(0.55)
    expect(won / some.length).toBeLessThan(0.85)
  })

  it("keeps the odds between the price and the result", () => {
    for (const { bid, odds, result } of made(0.5).flat())
      for (const [bar, price] of bid.entries()) {
        const middle = price + 50
        const known = odds[bar] ?? 0
        if (result === "yes")
          expect(known).toBeGreaterThanOrEqual(Math.min(middle, 9_900))
        else expect(known).toBeLessThanOrEqual(Math.max(middle, 100))
      }
  })
})
