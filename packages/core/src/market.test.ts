import { describe, expect, it } from "vitest"
import { impliedOdds } from "./market"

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
