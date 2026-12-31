import { describe, expect, it } from "vitest"

import type { DayTally } from "../sim/stats"
import { CENT, CONTRACT, DOLLAR } from "../units"
import { NEW_WEEKS, TREND_WEEKS, trendOf, trendWeeks } from "./trend"

/** Noon in New York on 30 December 2026. */
const NOON = Date.UTC(2026, 11, 30, 17)
const DAY = 86_400_000

/** The New York day that lies `age` days before the last one. */
const dayAt = (age: number): string =>
  new Date(Date.UTC(2026, 11, 30) - age * DAY).toISOString().slice(0, 10)

/** Ten trades of one contract each, half of them lost, with `each` cents made on average. */
const day = (age: number, each: number): DayTally => ({
  day: dayAt(age),
  trades: 10,
  markets: 10,
  wins: 5,
  losses: 5,
  qty: 10 * CONTRACT,
  squares: 10 * CONTRACT ** 2,
  worstLoss: 50 * CENT,
  paid: 5 * DOLLAR,
  fees: 0,
  pnl: (each * DOLLAR) / 10,
})

/** Every day of the chart, the first one first. A day is a little better or worse than the one before. */
const every = (eachAt: (age: number) => number): DayTally[] =>
  Array.from({ length: TREND_WEEKS * 7 }, (_, at) => {
    const age = TREND_WEEKS * 7 - 1 - at
    return day(age, eachAt(age) + (age % 2 === 0 ? 1 : -1))
  })
const isNew = (age: number): boolean => age < NEW_WEEKS * 7

describe("the weeks of a chart", () => {
  it("end with the day of the last moment and hold seven days each, the oldest first", () => {
    const weeks = trendWeeks(
      [day(84, 9), day(83, 1), day(77, 3), day(7, 5), day(6, -2), day(0, 4)],
      NOON
    )
    expect(weeks).toHaveLength(TREND_WEEKS)
    // 84 days back is before the first week.
    expect(weeks.map(({ trades }) => trades)).toEqual([
      ...[20, 0, 0, 0, 0, 0],
      ...[0, 0, 0, 0, 10, 20],
    ])
    expect(weeks[0]?.net).toBe(2 * CENT)
    expect(weeks[10]?.net).toBe(5 * CENT)
    expect(weeks[11]).toEqual({
      last: "2026-12-30",
      trades: 20,
      net: CENT,
    })
    expect(weeks[0]?.last).toBe("2026-10-14")
  })

  it("uses no day after the last moment", () => {
    expect(trendWeeks([day(0, 1), day(-1, 50)], NOON).at(-1)?.trades).toBe(10)
    expect(trendOf([...every(() => 2), day(-1, 5_000)], NOON)).toEqual(
      trendOf(
        every(() => 2),
        NOON
      )
    )
  })
})

describe("the trend", () => {
  it("is what the last weeks made more or less than the weeks before them", () => {
    const better = trendOf(
      every((age) => (isNew(age) ? 9 : 2)),
      NOON
    )
    expect(better.kind).toBe("improving")
    expect(better.difference).toBeCloseTo(7 * CENT)
    expect(better.recent.trades).toBe(NEW_WEEKS * 70)
    expect(better.before.trades).toBe((TREND_WEEKS - NEW_WEEKS) * 70)
    const worse = trendOf(
      every((age) => (isNew(age) ? 2 : 9)),
      NOON
    )
    expect(worse.kind).toBe("fading")
    expect(worse.difference).toBeCloseTo(-7 * CENT)
  })

  it("is called steady while chance alone can move it that far", () => {
    const wild = every((age) => (isNew(age) ? 4 : 2)).map((one, at) => ({
      ...one,
      pnl: one.pnl + (at % 2 === 0 ? 5 : -5) * DOLLAR,
    }))
    const { kind, difference, margin } = trendOf(wild, NOON)
    expect(difference).toBeGreaterThan(0)
    expect(margin).toBeGreaterThan(difference)
    expect(kind).toBe("steady")
  })

  it("says nothing while one of the two sides is short", () => {
    const all = every((age) => (isNew(age) ? 9 : 2))
    const kindOf = (days: DayTally[]) => trendOf(days, NOON).kind
    expect(kindOf([])).toBe("too_early")
    // A test that began five weeks ago has a week to hold the last four against.
    expect(kindOf(all.slice(-35))).toBe("improving")
    expect(kindOf(all.slice(-32))).toBe("too_early")
    // The last weeks without a trade.
    expect(kindOf(all.slice(0, -28))).toBe("too_early")
  })
})
