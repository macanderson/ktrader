import { describe, expect, it } from "vitest"

import type { DayTally } from "../sim/stats"

import { profitByDay, returnsOf } from "./returns"

const DOLLAR = 1_000_000

const day = (name: string, pnl: number, paid = 10): DayTally => ({
  day: name,
  trades: 2,
  markets: 2,
  wins: pnl > 0 ? 2 : 0,
  losses: pnl > 0 ? 0 : 2,
  qty: 200,
  squares: 20_000,
  worstLoss: 0,
  paid: paid * DOLLAR,
  fees: DOLLAR,
  pnl: pnl * DOLLAR,
})

/** 22:00 in New York on 14 March, which is 15 March by UTC. */
const NOW = Date.UTC(2025, 2, 15, 2)

describe("returnsOf", () => {
  it("counts by the days of New York, today among them", () => {
    const returns = returnsOf(
      [
        day("2025-02-12", 100), // 31 days with today: just outside the month
        day("2025-02-13", 1), // the first of the 30 days
        day("2025-03-07", 2), // eight days with today
        day("2025-03-08", 4), // the first of the 7 days
        day("2025-03-14", 8),
      ],
      NOW
    )
    expect(returns.today.pnl).toBe(8 * DOLLAR)
    expect(returns.week.pnl).toBe(12 * DOLLAR)
    expect(returns.month.pnl).toBe(15 * DOLLAR)
    expect(returns.all.pnl).toBe(115 * DOLLAR)
    expect(returns.month).toMatchObject({ trades: 8, wins: 8 })
  })

  it("gives the profit as a share of what the contracts cost", () => {
    const { all } = returnsOf(
      [day("2025-03-14", 3), day("2025-03-13", -1)],
      NOW
    )
    expect(all.paid).toBe(20 * DOLLAR)
    expect(all.share).toBeCloseTo(0.1)
  })

  it("has no share where nothing was traded", () => {
    const { today, all } = returnsOf([day("2025-03-13", 5)], NOW)
    expect(today).toEqual({
      trades: 0,
      wins: 0,
      pnl: 0,
      paid: 0,
      share: null,
    })
    expect(all.trades).toBe(2)
  })
})

describe("profitByDay", () => {
  it("adds up day by day, whatever their order", () => {
    expect(profitByDay([day("2025-03-14", -3), day("2025-03-10", 5)])).toEqual([
      { day: "2025-03-10", pnl: 5 * DOLLAR },
      { day: "2025-03-14", pnl: 2 * DOLLAR },
    ])
    expect(profitByDay([])).toEqual([])
  })
})
