/** The counts above the bench. Every number is made up. */
import { expect, it } from "vitest"

import { type BenchLegCounted, benchTotals, furthestFirst } from "./totals"

const made = (net: number, margin: number) => ({
  ...{ trades: 30, days: 9, net, margin },
})
const leg = (
  state: BenchLegCounted["state"],
  paper: BenchLegCounted["arrived"]["paper"] = null,
  real: BenchLegCounted["arrived"]["real"] = null
): BenchLegCounted => ({ state, arrived: { paper, real } })

it("counts each state, and paper apart from real money", () => {
  const totals = benchTotals([
    leg("live", made(120, 119), made(50, 60)),
    // Just misses: the low end of its margin is zero.
    leg("paper", made(120, 120)),
    leg("paper"),
  ])
  expect(totals).toEqual({
    legs: 3,
    states: {
      ...{ live: 1, resting: 0, ready: 0, candidate: 0 },
      ...{ paper: 2, retired: 0, idle: 0 },
    },
    arrived: {
      paper: { traded: 2, aboveZero: 1 },
      real: { traded: 1, aboveZero: 0 },
    },
  })
})

it("puts the furthest first, and keeps the order within a state", () => {
  const legs = [
    { state: "idle", at: 1 },
    { state: "paper", at: 2 },
    { state: "live", at: 3 },
    { state: "paper", at: 4 },
  ] as const
  expect(furthestFirst(legs).map(({ at }) => at)).toEqual([3, 2, 4, 1])
})
