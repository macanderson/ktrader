import { describe, expect, it } from "vitest"

import { DOLLAR } from "../units"
import { KELLY_ONE, sizesOf, SUGGESTED_BY } from "./risk-profile"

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

it("suggests sizes for $100 at half of the Kelly stake", () => {
  expect(sizesOf(SUGGESTED_BY)).toEqual({
    bankroll: 100 * DOLLAR,
    kellyShare: 0.5,
    maxTrade: null,
  })
})
