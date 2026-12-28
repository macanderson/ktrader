import { describe, expect, it } from "vitest"

import type { Verdict } from "@ktrader/ui/lib/contract"
import { betterSide, oddsOf, priceOf } from "@ktrader/ui/lib/score"

const waiting: Verdict = { kind: "wait", reason: "fair_price" }

describe("the better side", () => {
  it("is the side of the call, whatever the edges say", () => {
    const verdict: Verdict = {
      kind: "trade",
      side: "no",
      price: 5900,
      maxPrice: 6100,
      edge: 530,
      contracts: 85,
    }
    expect(betterSide({ verdict, edgeYes: 900, edgeNo: 530 })).toBe("no")
  })

  it("is the larger edge while waiting, also when both would lose", () => {
    const of = (edgeYes: number | null, edgeNo: number | null) =>
      betterSide({ verdict: waiting, edgeYes, edgeNo })
    expect(of(-170, -240)).toBe("yes")
    expect(of(-240, -170)).toBe("no")
    expect(of(null, -900)).toBe("no")
    expect(of(-900, null)).toBe("yes")
  })

  it("is nobody's while neither side has an edge", () => {
    expect(
      betterSide({ verdict: waiting, edgeYes: null, edgeNo: null })
    ).toBeNull()
  })
})

describe("the odds of a side", () => {
  it("are turned around for NO", () => {
    expect(oddsOf("yes", { blended: 0.3 })).toBe(0.3)
    expect(oddsOf("no", { blended: 0.3 })).toBeCloseTo(0.7)
    expect(oddsOf("no", { blended: 0 })).toBe(1)
    expect(oddsOf("no", { blended: null })).toBeNull()
  })
})

describe("the price of a side", () => {
  it("is the best offer for YES, and what the best bid leaves for NO", () => {
    const quote = { bid: 5300, ask: 5500 }
    expect(priceOf("yes", quote)).toBe(5500)
    expect(priceOf("no", quote)).toBe(4700)
  })

  it("is unknown when there is nobody to trade with", () => {
    expect(priceOf("yes", { bid: 5300, ask: null })).toBeNull()
    expect(priceOf("no", { bid: null, ask: 5500 })).toBeNull()
    expect(priceOf("yes", null)).toBeNull()
  })
})
