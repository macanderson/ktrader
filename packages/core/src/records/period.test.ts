import { expect, it } from "vitest"

import { DOLLAR } from "../units"
import { type BotTrade, mergeTallies, tradeOf } from "./bot-trades"
import type { TradeTally } from "./bot-trades"
import { isDay, largestFall, periodDays, talliesOfPeriod } from "./period"

const HOUR = 3_600_000
/** 23:30 in New York on 28 December: 04:30 UTC a day later. */
const LATE = Date.UTC(2026, 11, 29, 4, 30)

const tally = (ticker: string, ts: number): TradeTally => ({
  ...{ ticker, ts, result: "yes", yesQty: 100, yesValue: 600_000 },
  ...{ noQty: 0, noValue: 0, fees: 10_000 },
})
const trade = (ts: number, dollars: number | null): BotTrade => ({
  ...{ ticker: `T-${ts}`, ts, side: "yes", qty: 100, paid: 500_000 },
  ...{ price: 5_000, fees: 10_000, result: dollars === null ? null : "yes" },
  pnl: dollars === null ? null : dollars * DOLLAR,
})

it("gives a trade to the New York day of its last fill, with both ends inside", () => {
  const all = [tally("A", LATE), tally("B", LATE + HOUR)]
  const of = (from: string | null, to: string | null) =>
    talliesOfPeriod(all, { from, to }).map(({ ticker }) => ticker)
  expect(of("2026-12-28", "2026-12-28")).toEqual(["A"])
  expect(of("2026-12-29", null)).toEqual(["B"])
  expect(of(null, "2026-12-28")).toEqual(["A"])
  expect(of(null, null)).toEqual(["A", "B"])
  expect(of("2026-12-30", null)).toEqual([])
})

it("keeps a market whole that was bought on two days", () => {
  const all = [tally("A", LATE), tally("A", LATE + HOUR)]
  expect(talliesOfPeriod(all, { from: null, to: "2026-12-28" })).toEqual([])
  const later = talliesOfPeriod(all, { from: "2026-12-29", to: null })
  expect(later).toHaveLength(2)
  expect(periodDays(mergeTallies(later).map(tradeOf))).toMatchObject([
    { day: "2026-12-29", trades: 1, paid: 1_200_000, fees: 20_000 },
  ])
})

it("adds up each day, and leaves a trade without a result out of the money", () => {
  const days = periodDays([
    trade(LATE + HOUR, -3),
    trade(LATE, 2),
    trade(LATE - HOUR, 0),
    trade(LATE + 2 * HOUR, null),
  ])
  expect(days).toEqual([
    {
      ...{ day: "2026-12-28", trades: 2, wins: 1, losses: 0, waiting: 0 },
      ...{ paid: 1_000_000, fees: 20_000 },
      ...{ net: 2 * DOLLAR, soFar: 2 * DOLLAR },
    },
    {
      ...{ day: "2026-12-29", trades: 1, wins: 0, losses: 1, waiting: 1 },
      ...{ paid: 500_000, fees: 10_000 },
      ...{ net: -3 * DOLLAR, soFar: -1 * DOLLAR },
    },
  ])
  expect(periodDays([])).toEqual([])
})

it("finds the largest fall from a high, whatever the order of the list", () => {
  // Up 5, down 4, up 3, down 6: from 5 to -2, over a small recovery.
  const trades = [5, -4, 3, -6, 1].map((made, n) => trade(n + 1, made))
  const fall = { amount: 7 * DOLLAR, fromTs: 1, toTs: 4 }
  expect(largestFall(trades)).toEqual(fall)
  expect(largestFall([...trades].reverse())).toEqual(fall)
})

it("counts a fall from the start, and none when the profit only rose", () => {
  expect(largestFall([trade(1, -2), trade(2, 9)])).toEqual({
    ...{ amount: 2 * DOLLAR, fromTs: null, toTs: 1 },
  })
  expect(largestFall([trade(1, 2), trade(2, null), trade(3, 0)])).toBeNull()
  expect(largestFall([])).toBeNull()
})

it("knows a day of the calendar", () => {
  for (const day of ["2026-12-30", "2028-02-29"]) expect(isDay(day)).toBe(true)
  for (const day of ["2026-02-31", "2026-13-01", "2026-1-1", "", "today"])
    expect(isDay(day), day).toBe(false)
})
