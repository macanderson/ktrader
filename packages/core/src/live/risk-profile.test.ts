import { describe, expect, it } from "vitest"

import { DOLLAR } from "../units"
import { mostAtRisk, sizingBankroll } from "./risk-profile"

const of = (dollars: number, risk: "careful" | "standard") => ({
  bankroll: dollars * DOLLAR,
  risk,
})

describe("sizingBankroll", () => {
  it("is all of the money, or half of it for somebody careful", () => {
    expect(sizingBankroll(of(1_000, "standard"))).toBe(1_000 * DOLLAR)
    expect(sizingBankroll(of(1_000, "careful"))).toBe(500 * DOLLAR)
  })

  it("stays a whole number of micro-dollars", () => {
    expect(sizingBankroll({ bankroll: 5, risk: "careful" })).toBe(2)
  })
})

describe("mostAtRisk", () => {
  it("is 2% of the money that counts", () => {
    expect(mostAtRisk(of(1_000, "standard"))).toBe(20 * DOLLAR)
    expect(mostAtRisk(of(1_000, "careful"))).toBe(10 * DOLLAR)
    expect(mostAtRisk(of(2_500, "standard"))).toBe(50 * DOLLAR)
  })

  it("is a whole number, and nothing when there is no money", () => {
    for (const bankroll of [1, 333_330_000, 12_345_670_000])
      for (const risk of ["careful", "standard"] as const)
        expect(Number.isSafeInteger(mostAtRisk({ bankroll, risk }))).toBe(true)
    expect(mostAtRisk(of(0, "standard"))).toBe(0)
  })
})
