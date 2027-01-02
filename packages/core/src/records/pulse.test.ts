import { describe, expect, it } from "vitest"

import { daysIn, lastDays, periodBefore, type PulseDay, pulseOf } from "./pulse"

const DOLLAR = 1_000_000

/** A day of `trades` trades that cost ten dollars each, with a dollar of fees in all. */
const day = (name: string, pnl: number, wins = 1, trades = 2): PulseDay => ({
  day: name,
  trades,
  wins,
  losses: trades - wins,
  paid: trades * 10 * DOLLAR,
  fees: DOLLAR,
  pnl: pnl * DOLLAR,
})

describe("periods", () => {
  it("counts both ends, across a month and a change of the clocks", () => {
    expect(daysIn({ from: "2026-12-30", to: "2026-12-30" })).toBe(1)
    expect(daysIn({ from: "2026-02-27", to: "2026-03-09" })).toBe(11)
  })

  it("ends the last days with today", () => {
    expect(lastDays("2027-01-02", 7)).toEqual({
      from: "2026-12-27",
      to: "2027-01-02",
    })
  })

  it("puts the period before right in front, as long", () => {
    expect(periodBefore({ from: "2026-12-27", to: "2027-01-02" })).toEqual({
      from: "2026-12-20",
      to: "2026-12-26",
    })
  })
})

describe("pulseOf", () => {
  const days = [
    // The period before: 2 dollars on 4 trades, 1 win.
    day("2026-12-21", -1, 0),
    day("2026-12-24", 3, 1),
    // The period: 6 dollars on 4 trades, 3 wins, after a fall of 2.
    day("2026-12-28", 5, 2),
    day("2026-12-30", -2, 0),
    day("2027-01-02", 3, 1),
    // After it.
    day("2027-01-03", 100, 2),
  ]
  const pulse = pulseOf(days, { from: "2026-12-27", to: "2027-01-02" })
  const { profit, winRate, trades, perTrade, fees, fall } = pulse.metrics

  it("adds up the days of the period and of the one before", () => {
    expect(pulse.before).toEqual({ from: "2026-12-20", to: "2026-12-26" })
    expect(profit).toMatchObject({
      value: 6 * DOLLAR,
      before: 2 * DOLLAR,
      change: 4 * DOLLAR,
      verdict: "better",
    })
    expect(pulse.metrics.return.value).toBeCloseTo(6 / 60)
    expect(pulse.metrics.return.before).toBeCloseTo(2 / 40)
    expect(winRate).toMatchObject({ value: 0.5, before: 0.25 })
    expect(perTrade).toMatchObject({ value: DOLLAR, before: DOLLAR / 2 })
  })

  it("says more or less where neither is good", () => {
    expect(trades).toMatchObject({ value: 6, before: 4, verdict: "more" })
    expect(fees).toMatchObject({ value: 3 * DOLLAR, verdict: "more" })
  })

  it("calls a smaller fall better", () => {
    // Before: it began with a loss of one dollar. Now: from 5 down to 3.
    expect(fall).toMatchObject({
      value: 2 * DOLLAR,
      before: DOLLAR,
      verdict: "worse",
    })
  })

  it("has a value for every day of the period, with days that had no trade", () => {
    expect(profit.line).toEqual(
      [null, 5, 5, 3, 3, 3, 6].map((made) => made && made * DOLLAR)
    )
    expect(trades.line).toEqual([0, 2, 0, 2, 0, 0, 2])
    expect(fall.line).toEqual(
      [null, 0, 0, 2, 2, 2, 2].map((fell) => fell && fell * DOLLAR)
    )
  })

  it("calls two numbers the same when a page would show no difference", () => {
    const close = pulseOf(
      [
        { ...day("2026-12-26", 1), pnl: DOLLAR + 4_000 },
        { ...day("2026-12-27", 1), pnl: DOLLAR },
      ],
      { from: "2026-12-27", to: "2026-12-27" }
    )
    expect(close.metrics.profit.verdict).toBe("same")
    expect(close.metrics.trades.verdict).toBe("same")
  })

  it("holds nothing against a period without a trade, except how much was traded", () => {
    const quiet = pulseOf([day("2026-12-26", 4)], {
      from: "2026-12-27",
      to: "2026-12-27",
    })
    expect(quiet.metrics.profit).toMatchObject({
      value: 0,
      before: null,
      verdict: null,
    })
    expect(quiet.metrics.winRate.value).toBeNull()
    expect(quiet.metrics.trades).toMatchObject({
      value: 0,
      before: 2,
      verdict: "less",
    })
  })

  it("begins with the first trade when no first day is given, and compares with nothing", () => {
    const all = pulseOf(days, { from: null, to: "2027-01-02" })
    expect(all.period).toEqual({ from: "2026-12-21", to: "2027-01-02" })
    expect(all.before).toBeNull()
    expect(all.metrics.profit).toMatchObject({
      value: 8 * DOLLAR,
      before: null,
      verdict: null,
    })
    expect(all.metrics.profit.line).toHaveLength(13)
  })

  it("adds up two rows of one day", () => {
    const twice = pulseOf([day("2026-12-27", 1), day("2026-12-27", 2)], {
      from: "2026-12-27",
      to: "2026-12-27",
    })
    expect(twice.metrics.profit.value).toBe(3 * DOLLAR)
    expect(twice.metrics.trades.value).toBe(4)
  })
})
