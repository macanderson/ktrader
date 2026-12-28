import { describe, expect, it } from "vitest"
import { impliedOdds, isSamePrice } from "./market"
import type { Quote } from "./market"

describe("impliedOdds", () => {
  it("is the middle of the best prices", () => {
    expect(impliedOdds({ bid: 6_000, ask: 6_100 })).toBe(0.605)
    expect(impliedOdds({ bid: 4_500, ask: 5_500 })).toBe(0.5)
  })

  it("is not known when a side is missing or far away", () => {
    expect(impliedOdds({ bid: null, ask: 6_100 })).toBeNull()
    expect(impliedOdds({ bid: 6_000, ask: null })).toBeNull()
    expect(impliedOdds({ bid: 4_500, ask: 5_510 })).toBeNull()
  })
})

describe("isSamePrice", () => {
  const quote: Quote = {
    ticker: "A",
    ts: 1,
    bid: 6_000,
    bidQty: 100,
    ask: 6_100,
    askQty: 200,
    last: 6_000,
  }

  it("does not care when each was known to be right", () => {
    expect(isSamePrice(quote, { ...quote, ts: 2 })).toBe(true)
  })

  it.each(["bid", "bidQty", "ask", "askQty", "last"] as const)(
    "sees a different %s",
    (key) => {
      expect(isSamePrice(quote, { ...quote, [key]: 1 })).toBe(false)
    }
  )
})
