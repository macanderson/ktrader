import { describe, expect, it } from "vitest"

import { barOf } from "./bar"

const nothing = { hasPrice: false, hasCall: false, hasTotals: false }

describe("the bar at the top", () => {
  it("has the price, the clock and the call only where the page is about that contract", () => {
    const all = { hasPrice: true, hasCall: true, hasTotals: true }
    expect(barOf("/markets/btc-updown-15")).toEqual(all)
    expect(barOf("/flow")).toEqual(all)
    for (const path of ["/markets/btc-above-60", "/markets/btc-range-60"])
      expect(barOf(path)).toEqual({ ...all, hasCall: false })
    for (const path of ["/markets/eth-updown-15", "/markets", "/strategies"])
      expect(barOf(path)).toEqual({ ...nothing, hasTotals: true })
  })

  it("leaves the accounts to the pages that are about them", () => {
    expect(barOf("/")).toEqual(nothing)
    expect(barOf("/bot")).toEqual(nothing)
    expect(barOf("/bot/real")).toEqual(nothing)
  })
})
