import { describe, expect, it } from "vitest"

import {
  heldBack,
  isSealedDay,
  isSealedMarket,
  SEALED_UNTIL,
  sealedFrom,
  sealedSeries,
} from "./seal"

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

  it("seals a market by when it closes, the one that closes at midnight not yet", () => {
    const first = Date.UTC(2026, 11, 6)
    expect(isSealedMarket("KXBTC15M", first, BEFORE)).toBe(false)
    expect(isSealedMarket("KXBTC15M", first + 1, BEFORE)).toBe(true)
    expect(isSealedMarket("KXBTCD", first + 1, BEFORE)).toBe(false)
    expect(isSealedMarket("KXETH15M", BEFORE, BEFORE)).toBe(false)
    expect(isSealedMarket("KXBTC15M", first + 1, SEALED_UNTIL)).toBe(false)
  })

  it("tells a query and a page what is held back, and nothing once the test is due", () => {
    const from = {
      KXBTC15M: Date.UTC(2026, 11, 6),
      KXBTCD: Date.UTC(2026, 11, 17),
      KXBTC: Date.UTC(2026, 11, 17),
    }
    expect(sealedSeries(SEALED_UNTIL - 1)).toEqual(from)
    expect(heldBack(SEALED_UNTIL - 1)).toEqual({ until: SEALED_UNTIL, from })
    expect(sealedSeries(SEALED_UNTIL)).toEqual({})
    expect(heldBack(SEALED_UNTIL)).toBeNull()
  })

  it("names the markets a list or a sum has to leave out, until the day of the test", () => {
    const sealed = {
      KXBTC15M: Date.UTC(2026, 11, 6),
      KXBTCD: Date.UTC(2026, 11, 17),
      KXBTC: Date.UTC(2026, 11, 17),
    }
    expect(sealedSeries(BEFORE)).toEqual(sealed)
    // Also before the weeks began: what will be sealed already is.
    expect(sealedSeries(Date.UTC(2026, 10, 1))).toEqual(sealed)
    expect(sealedSeries(SEALED_UNTIL - 1)).toEqual(sealed)
    expect(sealedSeries(SEALED_UNTIL)).toEqual({})
    for (const [series, after] of Object.entries(sealedSeries(BEFORE)))
      expect(after).toBe(sealedFrom(series, BEFORE))
  })
})
