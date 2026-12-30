import { describe, expect, it } from "vitest"

import { profitCurve } from "./profit-curve"

const trade = (ticker: string, ts: number, pnl: number | null) => ({
  ticker,
  ts,
  pnl,
})
/** "A-50" ends at 50. */
const endOf = (ticker: string): number | null => {
  const end = Number(ticker.split("-")[1])
  return Number.isFinite(end) ? end : null
}

describe("the profit of some trades over time", () => {
  it("adds up as each market ends, and closes with the profit of all of them", () => {
    const curve = profitCurve(
      [
        trade("B-50", 41, -30),
        trade("A-20", 12, 100),
        // Two that end together are one step.
        trade("C-50", 44, 5),
        trade("D-90", 80, null),
      ],
      10,
      endOf
    )
    expect(curve).toEqual([
      { ts: 10, pnl: 0 },
      { ts: 20, pnl: 100 },
      { ts: 50, pnl: 75 },
    ])
  })

  it("goes by the last fill where the ticker does not say when a market ends", () => {
    expect(profitCurve([trade("odd", 33, 7)], 10, endOf)).toEqual([
      { ts: 10, pnl: 0 },
      { ts: 33, pnl: 7 },
    ])
  })

  it("is nothing at the start of a run without a result", () => {
    expect(profitCurve([], 10, endOf)).toEqual([{ ts: 10, pnl: 0 }])
  })
})
