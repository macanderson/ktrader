import { describe, expect, it } from "vitest"

import type { Position } from "../orders"
import { CONTRACT } from "../units"
import {
  applyFill,
  flatPosition,
  settlePosition,
  STANDARD_FEES,
} from "./account"
import { heldWorth } from "./worth"

const held = (qty: number, price: number, fee = 0): Position =>
  applyFill(flatPosition("TEST-1"), {
    book: qty > 0 ? "bid" : "ask",
    price: qty > 0 ? price : 10_000 - price,
    qty: Math.abs(qty),
    fee,
  })
const PRICES = { bid: 6_000, ask: 6_200 }

describe("what an open position comes to", () => {
  it("is nothing without a position", () => {
    expect(heldWorth(flatPosition("TEST-1"), PRICES, STANDARD_FEES)).toBeNull()
  })

  it("sells YES at the best bid and pays the fee once more", () => {
    const worth = heldWorth(
      held(10 * CONTRACT, 5_000, 180_000),
      PRICES,
      STANDARD_FEES
    )
    expect(worth).toEqual({
      side: "yes",
      qty: 10 * CONTRACT,
      entry: 5_000,
      exit: 6_000,
      // $6.00 for what cost $5.00, less 18¢ paid and 16.8¢ to pay.
      ifSold: 652_000,
      ifWon: 4_820_000,
      ifLost: -5_180_000,
    })
  })

  it("sells NO at what the buyers of NO pay", () => {
    const worth = heldWorth(held(-10 * CONTRACT, 3_000), PRICES, STANDARD_FEES)
    expect(worth).toMatchObject({
      side: "no",
      qty: 10 * CONTRACT,
      entry: 3_000,
      exit: 3_800,
      ifWon: 7_000_000,
      ifLost: -3_000_000,
    })
  })

  it("has no price to sell at when nobody buys", () => {
    const worth = heldWorth(
      held(CONTRACT, 5_000),
      { bid: null, ask: 100 },
      STANDARD_FEES
    )
    expect(worth).toMatchObject({ exit: null, ifSold: null })
  })

  it.each(["yes", "no"] as const)(
    "comes to what the books say once %s has won",
    (result) => {
      // Two buys at different prices and a sale in between.
      const position = [
        { book: "bid" as const, price: 4_000, qty: 700, fee: 90_000 },
        { book: "ask" as const, price: 5_500, qty: 300, fee: 30_000 },
        { book: "bid" as const, price: 6_300, qty: 900, fee: 110_000 },
      ].reduce(applyFill, flatPosition("TEST-1"))
      const worth = heldWorth(position, PRICES, STANDARD_FEES)
      const after = settlePosition(position, result)
      expect(result === "yes" ? worth?.ifWon : worth?.ifLost).toBe(
        after.realized - after.fees
      )
    }
  )
})
