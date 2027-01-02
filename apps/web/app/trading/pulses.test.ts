import type { PulseDay } from "@ktrader/core/records/pulse"
import { describe, expect, it } from "vitest"

import { PULSE_SPANS, pulsesOf } from "./pulses"

const DOLLAR = 1_000_000

/** A day of two trades that cost ten dollars each, one of them won. */
const day = (name: string, pnl: number): PulseDay => ({
  day: name,
  trades: 2,
  wins: 1,
  losses: 1,
  paid: 20 * DOLLAR,
  fees: DOLLAR,
  pnl: pnl * DOLLAR,
})

const TODAY = "2027-01-02"
const DAYS = [
  // Only in all time.
  day("2026-11-20", 10),
  // In the 30 days, and the seven days before the last seven.
  day("2026-12-22", -1),
  // In the last seven days.
  day("2026-12-28", 5),
  day(TODAY, -2),
  // Tomorrow is in no period.
  day("2027-01-03", 100),
]

describe("pulsesOf", () => {
  const pulses = pulsesOf(DAYS, TODAY)

  it("offers the periods from the shortest to the longest", () => {
    expect(PULSE_SPANS).toEqual(["week", "month", "all"])
    expect(Object.keys(pulses)).toEqual([...PULSE_SPANS])
  })

  it("ends every period with today and holds it against the days before", () => {
    expect(pulses.week.period).toEqual({ from: "2026-12-27", to: TODAY })
    expect(pulses.week.before).toEqual({
      from: "2026-12-20",
      to: "2026-12-26",
    })
    expect(pulses.week.metrics.profit).toMatchObject({
      value: 3 * DOLLAR,
      before: -1 * DOLLAR,
      change: 4 * DOLLAR,
      verdict: "better",
    })
    expect(pulses.month.period).toEqual({ from: "2026-12-04", to: TODAY })
    expect(pulses.month.metrics.profit).toMatchObject({
      value: 2 * DOLLAR,
      before: 10 * DOLLAR,
      verdict: "worse",
    })
    expect(pulses.month.metrics.trades).toMatchObject({
      value: 6,
      before: 2,
      verdict: "more",
    })
  })

  it("begins all time with the first trade, with nothing to hold it against", () => {
    expect(pulses.all.period).toEqual({ from: "2026-11-20", to: TODAY })
    expect(pulses.all.before).toBeNull()
    expect(pulses.all.metrics.profit).toMatchObject({
      value: 12 * DOLLAR,
      before: null,
      verdict: null,
    })
  })

  it("says what every day of the period made, also the days without a trade", () => {
    expect(pulses.week.made).toEqual([
      { day: "2026-12-27", value: 0 },
      { day: "2026-12-28", value: 5 * DOLLAR },
      { day: "2026-12-29", value: 0 },
      { day: "2026-12-30", value: 0 },
      { day: "2026-12-31", value: 0 },
      { day: "2027-01-01", value: 0 },
      { day: TODAY, value: -2 * DOLLAR },
    ])
    for (const span of PULSE_SPANS) {
      const { made, metrics, period } = pulses[span]
      // One for each point of the lines beside the numbers, and together the profit of the period.
      expect(made).toHaveLength(metrics.profit.line.length)
      expect(made[0]?.day).toBe(period.from)
      expect(made.at(-1)?.day).toBe(TODAY)
      expect(made.reduce((sum, { value }) => sum + value, 0)).toBe(
        metrics.profit.value
      )
    }
    expect(pulses.all.made).toHaveLength(44)
  })

  it("adds up two rows of one day", () => {
    const twice = pulsesOf([day(TODAY, 1), day(TODAY, 2)], TODAY)
    expect(twice.week.made.at(-1)).toEqual({ day: TODAY, value: 3 * DOLLAR })
    expect(twice.week.metrics.trades.value).toBe(4)
  })

  it("has a period for a bot that never traded", () => {
    const none = pulsesOf([], TODAY)
    expect(none.all.period).toEqual({ from: TODAY, to: TODAY })
    expect(none.all.made).toEqual([{ day: TODAY, value: 0 }])
    expect(none.week.made).toHaveLength(7)
    expect(none.week.metrics.profit).toMatchObject({
      value: 0,
      verdict: null,
    })
    expect(none.week.metrics.winRate.value).toBeNull()
  })
})
