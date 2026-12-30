import { describe, expect, it } from "vitest"

import { DOLLAR } from "../units"
import { KELLY_ONE, mostOnOneTrade, sizesOf } from "./risk-profile"

const bankroll = 1_000 * DOLLAR

describe("sizesOf", () => {
  it("takes any share of the Kelly stake, in hundredths of a percent", () => {
    for (const [risk, kellyShare] of [
      [1, 0.0001],
      [1_250, 0.125],
      [5_000, 0.5],
      [KELLY_ONE, 1],
      // More than the whole stake is a share like any other.
      [25_000, 2.5],
    ] as const)
      expect(sizesOf({ bankroll, risk })).toEqual({
        bankroll,
        kellyShare,
        maxTrade: null,
      })
  })

  it("still knows the two sizes there were before", () => {
    expect(sizesOf({ bankroll, risk: "standard" }).kellyShare).toBe(0.1)
    expect(sizesOf({ bankroll, risk: "careful" }).kellyShare).toBe(0.05)
  })

  it("has a largest trade only when one is set", () => {
    const of = (maxTrade: number) =>
      sizesOf({ bankroll, risk: 5_000, maxTrade }).maxTrade
    expect(of(25 * DOLLAR)).toBe(25 * DOLLAR)
    expect(of(0)).toBeNull()
  })
})

describe("mostOnOneTrade", () => {
  it("is the share of the bankroll that a sure thing would get", () => {
    expect(mostOnOneTrade({ bankroll, risk: 5_000 })).toBe(500 * DOLLAR)
    expect(mostOnOneTrade({ bankroll, risk: KELLY_ONE })).toBe(bankroll)
    expect(mostOnOneTrade({ bankroll, risk: "standard" })).toBe(100 * DOLLAR)
  })

  it("is the whole bankroll for a share above the whole Kelly stake", () => {
    expect(mostOnOneTrade({ bankroll, risk: 25_000 })).toBe(bankroll)
    expect(mostOnOneTrade({ bankroll, risk: 10_001 })).toBe(bankroll)
    expect(
      mostOnOneTrade({ bankroll, risk: 25_000, maxTrade: 20 * DOLLAR })
    ).toBe(20 * DOLLAR)
  })

  it("is the largest trade where that is less", () => {
    const of = (maxTrade: number) =>
      mostOnOneTrade({ bankroll, risk: 5_000, maxTrade })
    expect(of(20 * DOLLAR)).toBe(20 * DOLLAR)
    expect(of(900 * DOLLAR)).toBe(500 * DOLLAR)
    expect(of(0)).toBe(500 * DOLLAR)
  })

  it("is a whole number, and nothing when there is no money", () => {
    for (const money of [1, 333_330_000, 12_345_670_000])
      for (const risk of [1, 3_333, "careful"] as const)
        expect(
          Number.isSafeInteger(mostOnOneTrade({ bankroll: money, risk }))
        ).toBe(true)
    expect(mostOnOneTrade({ bankroll: 0, risk: KELLY_ONE })).toBe(0)
  })
})
