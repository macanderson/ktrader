/** The counts above the bench. Every number is made up. */
import { describe, expect, it } from "vitest"

import { PRICE_ONE } from "../units"
import { BENCH_STATES, type BenchSource } from "./states"
import {
  type BenchLegCounted,
  benchTotals,
  furthestFirst,
  isAboveZero,
} from "./totals"

const made = (net: number, margin: number) => ({
  ...{ trades: 30, days: 9, net, margin },
})
const leg = (
  state: BenchLegCounted["state"],
  paper: BenchLegCounted["arrived"]["paper"] = null,
  real: BenchLegCounted["arrived"]["real"] = null
): BenchLegCounted => ({ state, arrived: { paper, real } })

it("counts each state, and paper apart from real money", () => {
  const totals = benchTotals(
    [
      leg("live", made(120, 119), made(50, 60)),
      // Just misses: the low end of its margin is zero.
      leg("paper", made(120, 120)),
      leg("paper"),
    ],
    []
  )
  expect(totals).toEqual({
    legs: 3,
    states: {
      ...{ live: 1, resting: 0, ready: 0, candidate: 0 },
      ...{ paper: 2, retired: 0, idle: 0 },
    },
    arrived: {
      paper: { traded: 2, aboveZero: 1, byLuck: 0.016 },
      real: { traded: 1, aboveZero: 0, byLuck: 0.008 },
    },
  })
})

describe("what could not be read", () => {
  const legs = BENCH_STATES.map((state) => leg(state, made(120, 119)))
  const known = (unread: readonly BenchSource[]) => {
    const { legs: all, states, arrived } = benchTotals(legs, unread)
    return {
      all,
      states: BENCH_STATES.filter((state) => states[state] !== null),
      arrived: arrived.paper !== null && arrived.real !== null,
    }
  }

  it.each([
    ["real_bots", [], true],
    ["paper_bots", ["live", "resting", "ready", "candidate"], true],
    ["judge", ["live", "resting"], true],
    ["versions", ["live", "resting", "ready", "candidate", "paper"], true],
    ["trades", ["live", "resting", "ready", "candidate", "paper"], false],
  ] as const)(
    "leaves null in place of every count that rests on it (%s)",
    (source, states, arrived) => {
      expect(known([source])).toEqual({ all: null, states, arrived })
    }
  )

  it("leaves every count when nothing is missing", () => {
    expect(known([])).toEqual({ all: 7, states: BENCH_STATES, arrived: true })
  })
})

it("never counts a leg of one day as above zero", () => {
  const day = { ...{ trades: 9, days: 1 }, net: PRICE_ONE, margin: PRICE_ONE }
  expect(isAboveZero(day)).toBe(false)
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
