import { describe, expect, it } from "vitest"

import {
  count,
  countLeg,
  countRun,
  isLostLook,
  noCounts,
  outcomeOf,
  readCounts,
  readTurnReport,
  sumsOf,
  TURN_OUTCOMES,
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
    // From the highest edge on, for a rule that has one.
    const sides = [side(-20), side(100)]
    expect(outcomeOf({ why, needed: 50, neededBelow: 100, sides })).toBe(
      "large_edge"
    )
    expect(
      outcomeOf({ why, needed, neededBelow: 150, sides: [side(40)] })
    ).toBe("small_edge")
    expect(outcomeOf({ why, needed: null, sides: [side(null)] })).toBe(
      "no_signal"
    )
    expect(outcomeOf({ why: "missed", needed, sides: [] }, "no_odds")).toBe(
      "no_odds"
    )
    expect(outcomeOf({ why: "spread", needed, sides: [] })).toBe("spread")
    expect(outcomeOf({ why: null, needed, sides: [] })).toBe("bought")
  })

  it("tells a look that the bot lost from the rule itself, the owner's money and a bot that is off", () => {
    expect(TURN_OUTCOMES.filter(isLostLook)).toEqual([
      "no_odds",
      "no_strike",
      "no_price",
      "old_price",
      "open_order",
      "not_seen",
      "exchange",
    ])
  })

  it("counts a look at an hour without the window's strike as a look, and reads it back", () => {
    const counts = count(noCounts(NOON), NOON, at(NOON), "no_strike")
    const saved = turnReport(counts, NOON)
    const report = readTurnReport(JSON.parse(JSON.stringify(saved)))
    expect(report).toEqual(saved)
    expect(sumsOf(report?.day ?? {})).toMatchObject({
      looks: 1,
      buys: 0,
      reasons: [{ why: "no_strike", count: 1 }],
    })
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
        // Says why one of these came to nothing, and is no order of its own.
        lost_to_saves: 1,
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

  it("counts for each strategy of a run that trades several, next to the sums", () => {
    let counts = countRun(noCounts(NOON), "r1")
    counts = countLeg(counts, NOON, at(NOON), "btc", "bought", "ordered")
    counts = countLeg(counts, NOON, at(NOON), "eth", "fair")
    counts = countLeg(counts, NOON + MINUTE, at(NOON), "eth", "fair")
    const report = turnReport(counts, NOON + MINUTE)
    expect(report.run).toEqual({ bought: 1, ordered: 1, fair: 2 })
    expect(report.day).toEqual({ bought: 1, ordered: 1, fair: 2 })
    expect(report.legs).toEqual({
      btc: { bought: 1, ordered: 1 },
      eth: { fair: 2 },
    })
    // A new run starts the counts of its strategies over as well.
    expect(turnReport(countRun(counts, "r2"), NOON).legs).toBeUndefined()
  })

  it("counts a run of one rule as before, with no strategy named", () => {
    const start = countRun(noCounts(NOON), "r1")
    const plain = count(start, NOON, at(NOON), "fair")
    expect(countLeg(start, NOON, at(NOON), null, "fair")).toEqual(plain)
    expect(turnReport(plain, NOON).legs).toBeUndefined()
    // Without a run there is nothing to count a strategy to.
    const none = countLeg(noCounts(NOON), NOON, at(NOON), "btc", "fair")
    expect(none.run).toBeNull()
    expect(turnReport(none, NOON).day).toEqual({ fair: 1 })
  })

  it("reads the counts of the strategies back, and leaves out what it does not know", () => {
    const counts = countLeg(
      countRun(noCounts(NOON), "r1"),
      NOON,
      at(NOON),
      "btc",
      "fair"
    )
    expect(readCounts(JSON.parse(JSON.stringify(counts)))).toEqual(counts)
    const report = turnReport(counts, NOON)
    expect(readTurnReport(JSON.parse(JSON.stringify(report)))).toEqual(report)
    expect(
      readCounts({
        sinceTs: 1,
        run: { id: "r1", tally: {}, legs: { btc: { fair: 2, odd: 1 } } },
      })?.run
    ).toEqual({ id: "r1", tally: {}, legs: { btc: { fair: 2 } } })
    expect(
      readCounts({ sinceTs: 1, run: { id: "r1", tally: {}, legs: 7 } })?.run
    ).toEqual({ id: "r1", tally: {} })
  })
})
