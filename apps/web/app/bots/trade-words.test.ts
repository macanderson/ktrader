import type { LedgerSide, LedgerTrade } from "@ktrader/core/records/run-ledger"
import { describe, expect, it } from "vitest"

import { buySpot, endOf, sideWords } from "./trade-words"

const CLOSE = Date.UTC(2026, 11, 28, 20)
const lot = (qty: number, price: number): LedgerSide => ({
  ...{ qty, price, value: qty * price, fees: 0 },
  ...{ fromTs: CLOSE - 600_000, toTs: CLOSE - 300_000 },
})
const trade = (over: Partial<LedgerTrade>): LedgerTrade => ({
  ...{ ticker: "KXBTC15M-26DEC281500-00", leg: null, side: "yes" },
  ...{ bought: lot(1_000, 5_400), sold: null, held: 1_000, end: "held" },
  ...{ closeTs: CLOSE, result: "yes", payout: 10_000_000, fees: 0 },
  ...{ pnl: 4_600_000, odds: null, edge: null, gain3m: null },
  ...{ spot: null, strike: null, gap: null },
  ...over,
})
const later = CLOSE + 60_000

describe("a trade in words", () => {
  it("names contracts and their average price", () => {
    expect(sideWords(lot(1_000, 5_400))).toBe("10 at 54¢")
    expect(sideWords(lot(150, 5_425))).toBe("1.50 at 54.25¢")
  })

  it("says that it was held to the close, and how that ended", () => {
    expect(endOf(trade({}), later)).toEqual({
      sale: null,
      rest: "Held to the close, won",
      ts: CLOSE,
    })
    expect(endOf(trade({ result: "no", payout: 0 }), later).rest).toBe(
      "Held to the close, lost: it ended DOWN"
    )
    expect(endOf(trade({ result: 4_000, payout: 4_000_000 }), later).rest).toBe(
      "Held to the close, which paid 40¢ each"
    )
  })

  it("names the sale and when it was over", () => {
    const sold = lot(1_000, 7_100)
    expect(endOf(trade({ sold, held: 0, end: "sold" }), later)).toEqual({
      sale: "10 at 71¢",
      rest: null,
      ts: sold.toTs,
    })
  })

  it("names both parts of a trade that was sold in part", () => {
    const part = trade({
      ...{ sold: lot(400, 7_100), held: 600, end: "partly_sold" },
      payout: 6_000_000,
    })
    expect(endOf(part, later)).toEqual({
      sale: "4 at 71¢",
      rest: "6 held to the close, won",
      ts: CLOSE,
    })
  })

  it("tells an open trade from one that waits for its result", () => {
    const open = trade({ end: "open", result: null, payout: null, pnl: null })
    expect(endOf(open, CLOSE - 1)).toEqual({
      sale: null,
      rest: "Still open",
      ts: null,
    })
    expect(endOf(open, later).rest).toBe("Held to the close, no result yet")
  })

  it("takes one with a result for over when the signal log did not say when it closed", () => {
    expect(endOf(trade({ closeTs: null }), later)).toEqual({
      sale: null,
      rest: "Held to the close, won",
      ts: null,
    })
  })
})

describe("where the coin stood at the buy", () => {
  it("says the price and how far it was from the price to beat", () => {
    const strike = { floor: 94_000, cap: null }
    const gap = { level: 94_000, dollars: 470.12, share: 0.005001 }
    expect(
      buySpot(trade({ spot: 94_470.12, strike, gap: { ...gap, side: "yes" } }))
    ).toEqual({
      spot: "$94,470.12",
      gap: "+$470.12, +0.50% from $94,000.00",
    })
  })

  it("names the level of an hourly contract as its ladder does", () => {
    const strike = { floor: 93_999.99, cap: null, floorInclusive: false }
    const gap = { level: 93_999.99, dollars: -99.99, share: -0.001064 }
    expect(
      buySpot(
        trade({
          ticker: "KXBTCD-26DEC2815-T93999.99",
          ...{ spot: 93_900, strike, gap: { ...gap, side: "no" } },
        })
      )?.gap
    ).toBe("−$99.99, −0.11% from $94,000")
  })

  it("prices a cheap coin to four decimals", () => {
    const strike = { floor: 0.1, cap: null }
    const gap = { level: 0.1, dollars: 0.0012, share: 0.012 }
    expect(
      buySpot(trade({ spot: 0.1012, strike, gap: { ...gap, side: "yes" } }))
    ).toEqual({ spot: "$0.1012", gap: "+$0.0012, +1.20% from $0.1000" })
  })

  it("says the price alone without a strike, and nothing without a price", () => {
    expect(buySpot(trade({ spot: 94_470.12 }))).toEqual({
      spot: "$94,470.12",
      gap: null,
    })
    expect(buySpot(trade({}))).toBeNull()
  })
})
