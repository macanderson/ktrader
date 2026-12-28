import { describe, expect, it } from "vitest"

import { isSealedDay, SEALED_UNTIL, sealedFrom, sealedMarkets } from "./seal"

const BEFORE = Date.UTC(2026, 11, 28)

describe("the sealed weeks", () => {
  it("begin on 6 December for 15-minute windows and on 17 December for the hourly contracts", () => {
    expect(sealedFrom("KXBTC15M", BEFORE)).toBe(Date.UTC(2026, 11, 6))
    expect(sealedFrom("KXBTCD", BEFORE)).toBe(Date.UTC(2026, 11, 17))
    expect(sealedFrom("KXBTC", BEFORE)).toBe(Date.UTC(2026, 11, 17))
    // The research was about Bitcoin. Other coins were never set aside.
    expect(sealedFrom("KXETH15M", BEFORE)).toBe(Infinity)
  })

  it("end on 17 January 2027, and not a moment earlier", () => {
    expect(SEALED_UNTIL).toBe(Date.UTC(2027, 0, 17))
    expect(sealedFrom("KXBTC15M", SEALED_UNTIL - 1)).toBe(Date.UTC(2026, 11, 6))
    expect(sealedFrom("KXBTC15M", SEALED_UNTIL)).toBe(Infinity)
    expect(sealedFrom("KXBTCD", SEALED_UNTIL)).toBe(Infinity)
  })

  it("cover a day as soon as one of its markets is sealed", () => {
    // The market that closes at midnight belongs to the day that ends there.
    expect(isSealedDay("KXBTC15M", "2026-12-05", BEFORE)).toBe(false)
    expect(isSealedDay("KXBTC15M", "2026-12-06", BEFORE)).toBe(true)
    expect(isSealedDay("KXBTC15M", "2026-12-27", BEFORE)).toBe(true)
    expect(isSealedDay("KXBTCD", "2026-12-16", BEFORE)).toBe(false)
    expect(isSealedDay("KXBTCD", "2026-12-17", BEFORE)).toBe(true)
    expect(isSealedDay("KXSOL15M", "2026-12-27", BEFORE)).toBe(false)
    expect(isSealedDay("KXBTC15M", "2026-12-27", SEALED_UNTIL)).toBe(false)
  })

  it("names the markets a list or a sum has to leave out, until the day of the test", () => {
    const sealed = [
      { series: "KXBTC15M", after: Date.UTC(2026, 11, 6) },
      { series: "KXBTCD", after: Date.UTC(2026, 11, 17) },
      { series: "KXBTC", after: Date.UTC(2026, 11, 17) },
    ]
    expect(sealedMarkets(BEFORE)).toEqual(sealed)
    // Also before the weeks began: what will be sealed already is.
    expect(sealedMarkets(Date.UTC(2026, 10, 1))).toEqual(sealed)
    expect(sealedMarkets(SEALED_UNTIL - 1)).toEqual(sealed)
    expect(sealedMarkets(SEALED_UNTIL)).toEqual([])
    for (const { series, after } of sealedMarkets(BEFORE))
      expect(after).toBe(sealedFrom(series, BEFORE))
  })
})
