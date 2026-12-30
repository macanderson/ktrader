import { describe, expect, it } from "vitest"

import {
  count,
  countRun,
  noCounts,
  outcomeOf,
  readCounts,
  readTurnReport,
  sumsOf,
  turnReport,
  WINDOWS_KEPT,
} from "./turn-counts"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** Noon in New York, in winter. */
const NOON = Date.UTC(2026, 11, 30, 17)
const at = (openTs: number) => ({ openTs, closeTs: openTs + 15 * MINUTE })
const side = (edge: number | null) => ({
  side: "yes" as const,
  odds: 0.5,
  price: 5_000,
  edge,
  meets: false,
})

describe("the counts of turns", () => {
  it("adds a turn to the run, the hour and the window", () => {
    let counts = countRun(noCounts(NOON), "r1")
    counts = count(counts, NOON, at(NOON), "fair")
    counts = count(counts, NOON + MINUTE, at(NOON), "bought", "ordered")
    const report = turnReport(counts, NOON + MINUTE)
    const both = { fair: 1, bought: 1, ordered: 1 }
    expect(report).toEqual({
      sinceTs: NOON,
      today: both,
      day: both,
      run: both,
      windows: [{ ...at(NOON), tally: both }],
    })
  })

  it("keeps today apart from the last 24 hours", () => {
    const evening = NOON - 13 * HOUR
    let counts = count(noCounts(evening), evening, at(evening), "fair")
    counts = count(counts, NOON, at(NOON), "spread")
    const report = turnReport(counts, NOON)
    expect(report.today).toEqual({ spread: 1 })
    expect(report.day).toEqual({ spread: 1, fair: 1 })
    expect(turnReport(counts, NOON + 12 * HOUR).day).toEqual({ spread: 1 })
  })

  it("starts over for a new run, and keeps the day", () => {
    let counts = countRun(noCounts(NOON), "r1")
    counts = count(counts, NOON, at(NOON), "fair")
    counts = countRun(counts, "r2")
    const report = turnReport(counts, NOON)
    expect(report.run).toEqual({})
    expect(report.day).toEqual({ fair: 1 })
  })

  it("does not grow for ever", () => {
    let counts = noCounts(NOON)
    for (let i = 0; i < 400; i++) {
      const ts = NOON + i * 15 * MINUTE
      counts = count(counts, ts, at(ts), "fair")
    }
    expect(counts.hours.length).toBeLessThanOrEqual(26)
    expect(counts.windows).toHaveLength(WINDOWS_KEPT)
    expect(counts.windows[0]?.openTs).toBe(NOON + 399 * 15 * MINUTE)
  })

  it("tells a fair price from an edge that is too small", () => {
    const why = "no signal" as const
    const needed = 100
    expect(outcomeOf({ why, needed, sides: [side(-20), side(-5)] })).toBe(
      "fair"
    )
    expect(outcomeOf({ why, needed, sides: [side(-20), side(40)] })).toBe(
      "small_edge"
    )
    expect(outcomeOf({ why, needed: null, sides: [side(null)] })).toBe(
      "no_signal"
    )
    expect(outcomeOf({ why: "missed", needed, sides: [] }, "no_odds")).toBe(
      "no_odds"
    )
    expect(outcomeOf({ why: "spread", needed, sides: [] })).toBe("spread")
    expect(outcomeOf({ why: null, needed, sides: [] })).toBe("bought")
  })

  it("adds the counts up for a page", () => {
    expect(
      sumsOf({
        bought: 3,
        fair: 10,
        no_odds: 12,
        off: 4,
        ordered: 3,
        not_sent: 1,
        partly: 1,
        too_late: 1,
        markets: 1,
      })
    ).toEqual({
      looks: 25,
      off: 4,
      buys: 3,
      sent: 2,
      filled: 1,
      empty: 1,
      markets: 1,
      reasons: [
        { why: "no_odds", count: 12 },
        { why: "fair", count: 10 },
      ],
    })
  })

  it("reads back what was saved, and leaves out what it does not know", () => {
    const counts = count(countRun(noCounts(NOON), "r1"), NOON, at(NOON), "fair")
    expect(readCounts(JSON.parse(JSON.stringify(counts)))).toEqual(counts)
    const report = turnReport(counts, NOON)
    expect(readTurnReport(JSON.parse(JSON.stringify(report)))).toEqual(report)
    expect(readCounts(undefined)).toBeNull()
    expect(readCounts({ sinceTs: 1, hours: "x", windows: [{}] })).toEqual({
      sinceTs: 1,
      run: null,
      hours: [],
      windows: [],
    })
    expect(
      readTurnReport({ sinceTs: 1, today: { fair: -1, later: 2, news: 3 } })
        ?.today
    ).toEqual({ news: 3 })
  })
})
