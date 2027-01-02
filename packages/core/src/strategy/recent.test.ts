import { describe, expect, it } from "vitest"

import type { DayTally } from "../sim/stats"
import { CONTRACT, DOLLAR } from "../units"
import {
  areTooOld,
  edgeOf,
  RECENT_DAYS,
  recentEdges,
  recentPair,
} from "./recent"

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

  it("compares two tests over the whole days that both hold", () => {
    const names = ["2026-12-01", "2026-12-26", "2026-12-28", "2026-12-29"]
    const at = (name: string) => Date.parse(`${name}T17:00:00Z`)
    const long = {
      from: at("2026-10-01"),
      through: NOON,
      days: [...names, "2026-12-30"].map((name) => day(name, 10)),
    }
    // It joined on the 26th and is a day behind.
    const late = {
      from: at("2026-12-26"),
      through: at("2026-12-29"),
      days: names.slice(1).map((name) => day(name, 7)),
    }
    const pair = recentPair(long, late, NOON)
    // Of the 27th and the 28th alone both hold every hour.
    expect(pair?.held).toBe(2)
    expect(pair?.from.map(({ stats }) => stats.trades)).toEqual([10, 10, 10])
    expect(pair?.to.map(({ stats }) => stats.trades)).toEqual([7, 7, 7])
    expect(recentPair(late, long, NOON)).toEqual({
      ...{ from: pair?.to, to: pair?.from, held: 2 },
    })
  })

  it("compares nothing when a test stopped days ago, or when no whole day is shared", () => {
    const until = (name: string) => ({
      from: Date.parse("2026-10-01T17:00:00Z"),
      through: Date.parse(`${name}T17:00:00Z`),
      days: [day("2026-12-09", 5)],
    })
    // The last whole day is the one before: the 27th is three days back, and the 26th four.
    expect(recentPair(until("2026-12-28"), until("2026-12-30"), NOON)).not.toBe(
      null
    )
    expect(recentPair(until("2026-12-27"), until("2026-12-30"), NOON)).toBe(
      null
    )
    const young = { ...until("2026-12-30"), from: NOON - 86_400_000 }
    expect(recentPair(young, until("2026-12-30"), NOON)).toBe(null)
  })

  it("tells tests that stopped days ago from tests that are too short", () => {
    const until = (name: string) => ({
      from: Date.parse("2026-10-01T17:00:00Z"),
      through: Date.parse(`${name}T17:00:00Z`),
      days: [],
    })
    const today = until("2026-12-30")
    expect(areTooOld(until("2026-12-28"), today, NOON)).toBe(false)
    expect(areTooOld(until("2026-12-27"), today, NOON)).toBe(true)
    expect(areTooOld(today, until("2026-12-27"), NOON)).toBe(true)
    // They share no whole day, and only because one of them has just begun.
    const young = { ...today, from: NOON - 86_400_000 }
    expect(recentPair(young, today, NOON)).toBeNull()
    expect(areTooOld(young, today, NOON)).toBe(false)
  })

  it("holds seven dates also in the week in which the clocks change", () => {
    // 00:30 in New York on 16 March 2027. The clocks went forward on the 14th.
    const night = Date.UTC(2027, 2, 16, 4, 30)
    const days = ["09", "10", "11", "12", "13", "14", "15", "16"].map((n) =>
      day(`2027-03-${n}`, 1)
    )
    expect(edgeOf(recentEdges(days, night), 7)?.trades).toBe(7)
  })

  it("has a window without a trade, and none that was not asked for", () => {
    const recent = recentEdges([day("2026-11-20", 3)], NOON)
    expect(edgeOf(recent, 7)).toMatchObject({ trades: 0, days: 0, net: 0 })
    expect(edgeOf(recent, 90)?.trades).toBe(3)
    expect(edgeOf(recent.slice(1), 7)).toBeNull()
  })
})
