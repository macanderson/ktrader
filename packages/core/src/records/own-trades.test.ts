import { describe, expect, it } from "vitest"

import {
  OWN_TRADES_KEPT,
  type OwnTrade,
  ownTradeOf,
  paidMore,
  withoutOwnTrade,
  withOwnTrade,
} from "./own-trades"

const own = (changes: Partial<OwnTrade> = {}): OwnTrade => ({
  ticker: "KXBTC15M-26DEC281015-15",
  side: "yes",
  price: 7_800,
  ts: 1_000,
  ...changes,
})

describe("the prices the owner paid", () => {
  it("keeps one price for each side of a market, the newest", () => {
    const down = own({ side: "no", price: 2_300 })
    const other = own({ ticker: "KXBTC15M-26DEC281030-30" })
    const trades = [own(), down, other]
    const later = own({ price: 7_950, ts: 2_000 })
    expect(withOwnTrade(trades, later)).toEqual([down, other, later])
    expect(ownTradeOf(withOwnTrade(trades, later), own())).toEqual(later)
    expect(ownTradeOf([down], own())).toBeNull()
    expect(withoutOwnTrade(trades, down)).toEqual([own(), other])
  })

  it("lets go of the oldest", () => {
    let trades: OwnTrade[] = []
    for (let n = 0; n <= OWN_TRADES_KEPT; n++)
      trades = withOwnTrade(trades, own({ ticker: `T-${n}` }))
    expect(trades).toHaveLength(OWN_TRADES_KEPT)
    expect(trades[0]?.ticker).toBe("T-1")
  })

  it("says what buying later cost, for the same side only", () => {
    expect(paidMore(own(), { side: "yes", price: 7_700 })).toBe(100)
    expect(paidMore(own(), { side: "yes", price: 7_900 })).toBe(-100)
    expect(paidMore(own(), { side: "no", price: 2_300 })).toBeNull()
    expect(paidMore(own(), { side: "both", price: 5_000 })).toBeNull()
  })
})
