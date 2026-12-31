import { describe, expect, it } from "vitest"

import type { Position } from "../orders"

import { openProfit } from "./open-profit"

const DOLLAR = 1_000_000

/** Ten contracts of YES for 60 cents each, with 10 cents of fees. */
const held = (ticker: string, changes: Partial<Position> = {}): Position => ({
  ...{ ticker, qty: 1_000, cost: 6 * DOLLAR, realized: 0, fees: 100_000 },
  ...changes,
})
const at = (prices: Record<string, [number | null, number | null]>) => {
  return (ticker: string) => {
    const found = prices[ticker]
    return found ? { bid: found[0], ask: found[1] } : null
  }
}

describe("openProfit", () => {
  it("takes what is bid for YES, less the cost and the fees", () => {
    expect(openProfit([held("A")], at({ A: [7_000, 7_200] }))).toEqual({
      ...{ trades: 1, unpriced: 0, pnl: 900_000 },
    })
  })

  it("sells NO to those who offer YES", () => {
    const no = held("A", { qty: -1_000 })
    // YES is offered at 30 cents, so NO brings 70.
    expect(openProfit([no], at({ A: [2_500, 3_000] })).pnl).toBe(900_000)
  })

  it("counts what a part that was sold already brought", () => {
    const part = held("A", { realized: 500_000 })
    expect(openProfit([part], at({ A: [6_000, 6_100] })).pnl).toBe(400_000)
  })

  it("is worth nothing where nobody wants it", () => {
    const pnl = -6_100_000
    expect(openProfit([held("A")], at({ A: [null, 100] })).pnl).toBe(pnl)
    const no = held("A", { qty: -1_000 })
    expect(openProfit([no], at({ A: [9_900, null] })).pnl).toBe(pnl)
  })

  it("says how many have no price, and has no number when none has one", () => {
    const both = [held("A"), held("B")]
    expect(openProfit(both, at({ A: [7_000, 7_200] }))).toEqual({
      ...{ trades: 2, unpriced: 1, pnl: 900_000 },
    })
    expect(openProfit(both, at({}))).toEqual({
      ...{ trades: 2, unpriced: 2, pnl: null },
    })
  })

  it("is zero with nothing open", () => {
    const over = held("A", { qty: 0, cost: 0, realized: DOLLAR })
    for (const positions of [[], [over]])
      expect(openProfit(positions, at({}))).toEqual({
        ...{ trades: 0, unpriced: 0, pnl: 0 },
      })
  })
})
