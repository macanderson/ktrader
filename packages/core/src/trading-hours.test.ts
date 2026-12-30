import { describe, expect, it } from "vitest"

import { CLOSES_AT_NIGHT } from "./testing/trading-hours"
import {
  isTrading,
  nextTradingTs,
  tradesThrough,
  tradingHoursProblem,
  tradingMs,
  tradingSince,
  tradingStretches,
} from "./trading-hours"
import type { Timetable } from "./trading-hours"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const at = (iso: string): number => Date.parse(iso)

/** Monday to Friday like foreign exchange: from Sunday 5 PM to Friday 5 PM without a break. */
const ALL_WEEK: Timetable = {
  week: [
    [[1_020, 1_440]],
    [[0, 1_440]],
    [[0, 1_440]],
    [[0, 1_440]],
    [[0, 1_440]],
    [[0, 1_020]],
    [],
  ],
  days: {},
}

describe("around the clock", () => {
  it("counts plain time", () => {
    const [from, to] = [at("2026-12-25T03:00:00Z"), at("2027-01-09T05:00:07Z")]
    expect(tradingMs("always", from, to)).toBe(to - from)
    expect(tradingMs("always", to, from)).toBe(0)
    expect(tradesThrough("always", from, to)).toBe(true)
    expect(isTrading("always", from)).toBe(true)
    expect(nextTradingTs("always", from)).toBe(from)
    expect(tradingSince("always", to, 7 * HOUR)).toBe(to - 7 * HOUR)
    expect(tradingHoursProblem("always")).toBeNull()
    expect(tradingStretches("always", from, to)).toEqual([[from, to]])
    expect(tradingStretches("always", to, to)).toEqual([])
  })
})

describe("a market that closes at night", () => {
  // Friday, January 8, 2027. New York is five hours behind.
  const OPENS = at("2027-01-08T14:30:00Z")
  const CLOSES = at("2027-01-08T21:00:00Z")
  /** Monday. */
  const REOPENS = at("2027-01-11T14:30:00Z")

  it("trades from the minute it opens until just before the one it closes", () => {
    expect(isTrading(CLOSES_AT_NIGHT, OPENS - 1)).toBe(false)
    expect(isTrading(CLOSES_AT_NIGHT, OPENS)).toBe(true)
    expect(isTrading(CLOSES_AT_NIGHT, CLOSES - 1)).toBe(true)
    expect(isTrading(CLOSES_AT_NIGHT, CLOSES)).toBe(false)
    expect(tradesThrough(CLOSES_AT_NIGHT, OPENS, CLOSES)).toBe(true)
    expect(tradesThrough(CLOSES_AT_NIGHT, OPENS - 1, CLOSES)).toBe(false)
    expect(tradesThrough(CLOSES_AT_NIGHT, OPENS, CLOSES + 1)).toBe(false)
  })

  it("counts a weekend as no time at all", () => {
    expect(tradingMs(CLOSES_AT_NIGHT, CLOSES, REOPENS)).toBe(0)
    expect(
      tradingMs(CLOSES_AT_NIGHT, CLOSES - 2 * MINUTE, REOPENS + 3 * MINUTE)
    ).toBe(5 * MINUTE)
    expect(nextTradingTs(CLOSES_AT_NIGHT, CLOSES)).toBe(REOPENS)
    expect(nextTradingTs(CLOSES_AT_NIGHT, OPENS + 1)).toBe(OPENS + 1)
  })

  it("stays closed on a holiday and closes early on the day before one", () => {
    // December 24 and 25, 2026: a Thursday and a Friday.
    const early = at("2026-12-24T18:00:00Z")
    expect(isTrading(CLOSES_AT_NIGHT, early - 1)).toBe(true)
    expect(isTrading(CLOSES_AT_NIGHT, early)).toBe(false)
    expect(nextTradingTs(CLOSES_AT_NIGHT, early)).toBe(
      at("2026-12-28T14:30:00Z")
    )
  })

  it("keeps its hours on the New York clock when that changes", () => {
    // The clocks went forward on Sunday, March 14, 2027.
    expect(nextTradingTs(CLOSES_AT_NIGHT, at("2027-03-13T12:00:00Z"))).toBe(
      at("2027-03-15T13:30:00Z")
    )
  })

  it("says how far back so much trading time reaches", () => {
    const now = REOPENS + HOUR
    expect(tradingSince(CLOSES_AT_NIGHT, now, HOUR)).toBe(REOPENS)
    expect(tradingSince(CLOSES_AT_NIGHT, now, 30 * MINUTE)).toBe(
      REOPENS + 30 * MINUTE
    )
    expect(tradingSince(CLOSES_AT_NIGHT, now, 2 * HOUR)).toBe(CLOSES - HOUR)
    // A day has six and a half hours.
    const day = tradingSince(CLOSES_AT_NIGHT, now, DAY)
    expect(tradingMs(CLOSES_AT_NIGHT, day, now)).toBe(DAY)
    expect(tradingMs(CLOSES_AT_NIGHT, day + 1, now)).toBe(DAY - 1)
  })
})

describe("a market that trades through the nights of a week", () => {
  it("has no break at midnight, only at the weekend", () => {
    const sunday = at("2027-01-10T22:00:00Z")
    const friday = at("2027-01-15T22:00:00Z")
    expect(tradesThrough(ALL_WEEK, sunday, friday)).toBe(true)
    expect(tradesThrough(ALL_WEEK, sunday - 1, friday)).toBe(false)
    expect(nextTradingTs(ALL_WEEK, friday)).toBe(friday + 2 * DAY)
    const later = friday + 3 * DAY
    expect(tradingStretches(ALL_WEEK, sunday - DAY, later)).toEqual([
      [sunday, friday],
      [friday + 2 * DAY, later],
    ])
  })

  it.each([
    ["shorter", "2027-03-14", 23],
    ["longer", "2026-11-01", 25],
  ])("takes the day on which the clocks change as %s", (_, day, hours) => {
    // Both are Sundays, on which it would be closed until 5 PM.
    const always: Timetable = { ...ALL_WEEK, days: { [day]: [[0, 1_440]] } }
    const midnight = at(`${day}T00:00:00Z`)
    expect(tradingMs(always, midnight, midnight + 2 * DAY)).toBeGreaterThan(
      hours * HOUR
    )
    const early: Timetable = { ...ALL_WEEK, days: { [day]: [[0, 720]] } }
    expect(tradingMs(early, midnight, midnight + 17 * HOUR)).toBe(
      (hours - 12) * HOUR
    )
  })
})

describe("trading hours that cannot be used", () => {
  const { week, days } = CLOSES_AT_NIGHT
  it.each<[string, Timetable, RegExp]>([
    ["a week of six days", { week: week.slice(1), days }, /seven days/],
    [
      "a day of 25 hours",
      { week, days: { "2027-01-04": [[0, 1_500]] } },
      /no part of a day/,
    ],
    [
      "an end before the start",
      { week, days: { "2027-01-04": [[600, 600]] } },
      /no part of a day/,
    ],
    [
      "half a minute",
      { week, days: { "2027-01-04": [[0.5, 600]] } },
      /no part of a day/,
    ],
    [
      "stretches out of order",
      {
        week,
        days: {
          "2027-01-04": [
            [600, 700],
            [650, 800],
          ],
        },
      },
      /begins before/,
    ],
    [
      "a date that never comes",
      { week, days: { "2027-02-30": [] } },
      /no date/,
    ],
    [
      "a week without a day",
      { week: week.map(() => []), days },
      /never trades/,
    ],
  ])("are named: %s", (_, hours, said) => {
    expect(tradingHoursProblem(hours)).toMatch(said)
  })

  it("are none of those in the tests", () => {
    expect(tradingHoursProblem(CLOSES_AT_NIGHT)).toBeNull()
    expect(tradingHoursProblem(ALL_WEEK)).toBeNull()
  })
})
