import { describe, expect, it } from "vitest"

import type { DayTally } from "../sim/stats"
import { CONTRACT, DOLLAR } from "../units"
import { edgeOf, RECENT_DAYS, recentEdges } from "./recent"

/** Noon in New York on 30 December 2026. */
const NOON = Date.UTC(2026, 11, 30, 17)

/** One contract a trade, and a dime made on each. */
const day = (name: string, trades: number): DayTally => ({
  day: name,
  trades,
  markets: trades,
  wins: trades,
  losses: 0,
  qty: trades * CONTRACT,
  squares: trades * CONTRACT ** 2,
  worstLoss: 0,
  paid: 0,
  fees: 0,
  pnl: trades * 0.1 * DOLLAR,
})

describe("the edge of the last days", () => {
  it("counts the calendar days that end with the day of the last moment", () => {
    const days = [
      day("2026-10-01", 1),
      // 90 days back from 30 December is 1 October: the window opens on the 2nd.
      day("2026-10-02", 2),
      day("2026-12-02", 4),
      // 28 days back is 2 December, and 7 days back the 23rd.
      day("2026-12-03", 8),
      day("2026-12-23", 16),
      day("2026-12-24", 32),
      day("2026-12-30", 64),
    ]
    const recent = recentEdges(days, NOON)
    expect(recent.map((one) => one.days)).toEqual([...RECENT_DAYS])
    expect(recent.map(({ stats }) => stats.trades)).toEqual([
      96,
      8 + 16 + 96,
      2 + 4 + 8 + 16 + 96,
    ])
    expect(edgeOf(recent, 7)?.days).toBe(2)
    expect(edgeOf(recent, 28)?.pnl).toBe(120 * 0.1 * DOLLAR)
  })

  it("has a window without a trade, and none that was not asked for", () => {
    const recent = recentEdges([day("2026-11-20", 3)], NOON)
    expect(edgeOf(recent, 7)).toMatchObject({ trades: 0, days: 0, net: 0 })
    expect(edgeOf(recent, 90)?.trades).toBe(3)
    expect(edgeOf(recent.slice(1), 7)).toBeNull()
  })
})
