/** The counts above the bench. Every number is made up. */
import { describe, expect, it } from "vitest"

import { errorsFor95 } from "../learning/margins"
import { studentCdf } from "../math/student"
import { createRandom } from "../math/random"
import { type DayTally, summarizeDays } from "../sim/stats"
import { PRICE_ONE } from "../units"
import { BENCH_STATES, type BenchSource } from "./states"
import {
  ABOVE_BY_LUCK,
  type BenchLegCounted,
  benchLuck,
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
      paper: { traded: 2, aboveZero: 1, byLuck: 0.05 },
      real: { traded: 1, aboveZero: 0, byLuck: 0.025 },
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

describe("how many stand above zero by luck", () => {
  it("is the chance that the margin leaves above it, for each leg with a second day", () => {
    for (const days of [5, 12, 60]) {
      const freedom = days - 1
      // `studentCdf` counts in standard deviations of its own curve, which is wider than one.
      const wider = Math.sqrt(freedom / (freedom - 2))
      expect(1 - studentCdf(errorsFor95(days) / wider, freedom)).toBeCloseTo(
        ABOVE_BY_LUCK,
        9
      )
    }
    const on = (days: number) => ({ days })
    expect(benchLuck([])).toBe(0)
    expect(benchLuck([on(1), on(1)])).toBe(0)
    expect(benchLuck([on(1), ...Array.from({ length: 40 }, () => on(2))])).toBe(
      1
    )
  })

  it("is what legs without an edge come to, counted as the page counts them", () => {
    const random = createRandom(20270102)
    const day = (n: number): DayTally => {
      // As likely to win as to lose the same: no edge.
      const made = Math.round(random.normal() * 1e6)
      return {
        ...{ day: n.toString(), trades: 50, markets: 50, wins: 25, losses: 25 },
        // So many small trades that what one loses at worst adds nothing to the margin.
        ...{ qty: 500_000, squares: 500_000, worstLoss: 1, paid: 1, fees: 0 },
        pnl: made,
      }
    }
    const worlds = 8_000
    const above = Array.from({ length: worlds }, () =>
      isAboveZero(summarizeDays(Array.from({ length: 12 }, (_, n) => day(n))))
    ).filter(Boolean).length
    expect(above / worlds).toBeGreaterThan(ABOVE_BY_LUCK * 0.8)
    expect(above / worlds).toBeLessThan(ABOVE_BY_LUCK * 1.2)
  })

  it("leaves out a leg of one day, which cannot stand above zero", () => {
    const one = { ...{ trades: 9, days: 1 }, net: PRICE_ONE, margin: PRICE_ONE }
    expect(isAboveZero(one)).toBe(false)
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
