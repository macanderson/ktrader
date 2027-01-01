import { describe, expect, it } from "vitest"

import {
  heldBack,
  isSealedDay,
  isSealedMarket,
  SEALED_UNTIL,
  sealedFrom,
  sealedSeries,
} from "./seal"

const BEFORE = Date.UTC(2026, 11, 27)

describe("the sealed weeks", () => {
  it("begin on 6 December, for 15-minute windows only", () => {
    expect(sealedFrom("KXBTC15M", BEFORE, "person")).toBe(Date.UTC(2026, 11, 6))
    // The owner opened the hourly contracts on 28 December 2026.
    expect(sealedFrom("KXBTCD", BEFORE, "person")).toBe(Infinity)
    expect(sealedFrom("KXBTC", BEFORE, "person")).toBe(Infinity)
    // The research was about Bitcoin. Other coins were never set aside.
    expect(sealedFrom("KXETH15M", BEFORE, "person")).toBe(Infinity)
  })

  it("end on 28 December 2026, the day the owner opened them, and not a moment earlier", () => {
    expect(SEALED_UNTIL).toBe(Date.UTC(2026, 11, 28))
    expect(sealedFrom("KXBTC15M", SEALED_UNTIL - 1, "person")).toBe(
      Date.UTC(2026, 11, 6)
    )
    expect(sealedFrom("KXBTC15M", SEALED_UNTIL, "person")).toBe(Infinity)
  })

  it("cover a day as soon as one of its markets is sealed", () => {
    // The market that closes at midnight belongs to the day that ends there.
    expect(isSealedDay("KXBTC15M", "2026-12-05", BEFORE, "person")).toBe(false)
    expect(isSealedDay("KXBTC15M", "2026-12-06", BEFORE, "person")).toBe(true)
    expect(isSealedDay("KXBTC15M", "2026-12-27", BEFORE, "person")).toBe(true)
    expect(isSealedDay("KXBTCD", "2026-12-17", BEFORE, "person")).toBe(false)
    expect(isSealedDay("KXSOL15M", "2026-12-27", BEFORE, "person")).toBe(false)
    expect(isSealedDay("KXBTC15M", "2026-12-27", SEALED_UNTIL, "person")).toBe(
      false
    )
  })

  it("seals a market by when it closes, the one that closes at midnight not yet", () => {
    const first = Date.UTC(2026, 11, 6)
    expect(isSealedMarket("KXBTC15M", first, BEFORE, "person")).toBe(false)
    expect(isSealedMarket("KXBTC15M", first + 1, BEFORE, "person")).toBe(true)
    expect(isSealedMarket("KXBTCD", first + 1, BEFORE, "person")).toBe(false)
    expect(isSealedMarket("KXETH15M", BEFORE, BEFORE, "person")).toBe(false)
    expect(isSealedMarket("KXBTC15M", first + 1, SEALED_UNTIL, "person")).toBe(
      false
    )
  })

  it("tells a query and a page what is held back, and nothing once they are opened", () => {
    const from = { KXBTC15M: Date.UTC(2026, 11, 6) }
    expect(sealedSeries(SEALED_UNTIL - 1, "person")).toEqual(from)
    expect(heldBack(SEALED_UNTIL - 1)).toEqual({ until: SEALED_UNTIL, from })
    expect(sealedSeries(SEALED_UNTIL, "person")).toEqual({})
    expect(heldBack(SEALED_UNTIL)).toBeNull()
  })

  it("names the markets a list or a sum has to leave out, until the day they are opened", () => {
    const sealed = { KXBTC15M: Date.UTC(2026, 11, 6) }
    expect(sealedSeries(BEFORE, "person")).toEqual(sealed)
    // Also before the weeks began: what will be sealed already is.
    expect(sealedSeries(Date.UTC(2026, 10, 1), "person")).toEqual(sealed)
    expect(sealedSeries(SEALED_UNTIL - 1, "person")).toEqual(sealed)
    expect(sealedSeries(SEALED_UNTIL, "person")).toEqual({})
    for (const [series, after] of Object.entries(
      sealedSeries(BEFORE, "person")
    ))
      expect(after).toBe(sealedFrom(series, BEFORE, "person"))
  })
})
