import { describe, expect, it } from "vitest"
import {
  endingAt,
  endingOf,
  endingProblem,
  impliedOdds,
  isEnding,
  isMisdated,
  isOlder,
  isSamePrice,
  oldestQuoteAge,
  paidFor,
  payoutOf,
  quoteAge,
} from "./market"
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

describe("the age of a price", () => {
  const NOW = 1_800_000_000_000
  const at = (ts: number, provenTs?: number): Quote => ({
    ticker: "A",
    ts,
    ...(provenTs !== undefined && { provenTs }),
    bid: 6_000,
    bidQty: 100,
    ask: 6_100,
    askQty: 200,
    last: null,
  })

  it("is counted by our own clock, whatever Kalshi's says", () => {
    for (const gapMs of [-5_000, 0, 5_000])
      expect(quoteAge(at(NOW + gapMs, NOW - 300), NOW)).toBe(300)
  })

  it("is counted from its only time when it has one, as in a replay", () => {
    expect(quoteAge(at(NOW - 700), NOW)).toBe(700)
  })

  it("has no limit while nothing is proven", () => {
    expect(quoteAge(at(NOW, 0), NOW)).toBe(Infinity)
  })

  it("is that of the oldest one for several prices", () => {
    expect(oldestQuoteAge([at(NOW, NOW - 300), at(NOW - 900)], NOW)).toBe(900)
    expect(oldestQuoteAge([], NOW)).toBeNull()
  })

  it("does not take a difference between two clocks for a difference in age", () => {
    // Two of Kalshi's times compare, and so do two of ours.
    expect(isOlder(at(NOW - 1, NOW), at(NOW, NOW))).toBe(true)
    expect(isOlder(at(NOW, NOW - 9), at(NOW, NOW))).toBe(false)
    expect(isOlder(at(NOW - 1), at(NOW))).toBe(true)
    // One of each: Kalshi's clock is 5 seconds behind, and its price is the newer one.
    expect(isOlder(at(NOW - 5_000, NOW), at(NOW - 100))).toBe(false)
    expect(isOlder(at(NOW - 100), at(NOW - 5_000, NOW))).toBe(true)
  })

  it("tells a wrong date from a late price by our own clock", () => {
    const AHEAD = 10 * 60_000
    const wrong = at(NOW + AHEAD, NOW)
    expect(isMisdated(wrong, at(NOW + 200, NOW + 200))).toBe(true)
    // Nothing newer is proven yet, as in the first second of a line.
    expect(isMisdated(wrong, at(NOW, NOW))).toBe(true)
    // The later one came first: what follows is simply old.
    expect(isMisdated(wrong, at(NOW - 100, NOW - 100))).toBe(false)
    // This has passed by itself as soon as anybody would notice.
    expect(isMisdated(at(NOW + 5_000, NOW), at(NOW, NOW))).toBe(false)
    // Without a second time the first one is all there is.
    expect(isMisdated(at(NOW + AHEAD), at(NOW))).toBe(false)
  })
})

describe("how a market ended", () => {
  it("reads a side, a value in between, and nothing yet", () => {
    expect(endingOf({ result: "yes" })).toBe("yes")
    expect(endingOf({ result: "no" })).toBe("no")
    expect(endingOf({ result: null })).toBeNull()
    expect(endingOf({ result: null, payout: 4_000 })).toBe(4_000)
    // A value at either end is a side, so that the books hold one name for one thing.
    expect(endingOf({ result: null, payout: 0 })).toBe("no")
    expect(endingOf({ result: null, payout: 10_000 })).toBe("yes")
  })

  it.each([
    ["yes", 10_000, 0],
    ["no", 0, 10_000],
    [4_000, 4_000, 6_000],
  ] as const)("pays both sides one dollar together: %s", (ending, yes, no) => {
    expect(paidFor("yes", ending)).toBe(yes)
    expect(paidFor("no", ending)).toBe(no)
    expect(endingAt(payoutOf(ending))).toBe(ending)
  })

  it("knows an ending from a file", () => {
    expect(["yes", "no", 1, 9_999].every(isEnding)).toBe(true)
    for (const value of [0, 10_000, 0.4, -1, NaN, "scalar", null, undefined])
      expect(isEnding(value)).toBe(false)
  })

  it("says when a decided market does not say what it paid", () => {
    const spec = { ticker: "TEST-1", result: null }
    expect(endingProblem({ ...spec, status: "closed" })).toBeNull()
    expect(endingProblem({ ...spec, status: "settled", payout: 0 })).toBeNull()
    for (const status of ["determined", "settled"] as const)
      expect(endingProblem({ ...spec, status })).toContain(
        "Kalshi has decided TEST-1 and does not say what a contract pays"
      )
  })
})
