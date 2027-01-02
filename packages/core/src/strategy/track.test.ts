import { describe, expect, it } from "vitest"

import type { TradeTally } from "../records/bot-trades"
import { EVERY_MINUTE, LEARNED_ODDS } from "../rules/learned-odds"
import type { DayTally } from "../sim/stats"
import { CENT, CONTRACT } from "../units"
import { bodyHash } from "./catalog"
import { COMPARE_DAYS, COMPARE_TRADES } from "./compare"
import {
  curveOf,
  testBefore,
  trackKey,
  type TrackLine,
  tracksOf,
  tradedDays,
} from "./track"

const DAY = 86_400_000
const NOON = Date.UTC(2026, 9, 5, 16)
const seriesOf = (ticker: string): string => ticker.split("-")[0] ?? ""

/** Contracts of YES at 60¢ without a fee. */
const tally = (
  runId: string,
  ticker: string,
  more: Partial<TradeTally> = {}
) => ({
  ...{ runId, ticker, ts: NOON, result: "yes" as const },
  ...{ yesQty: CONTRACT, yesValue: 60 * CENT * CONTRACT },
  ...{ noQty: 0, noValue: 0, fees: 0 },
  ...more,
})

/** A day of single contracts, each with this profit in price units. */
const dayOf = (day: string, trades: number, net: number): DayTally => ({
  ...{ day, trades, markets: trades, wins: trades, losses: 0 },
  ...{ qty: trades * CONTRACT, squares: trades * CONTRACT ** 2 },
  ...{ worstLoss: 0, paid: 6_000 * trades * CONTRACT, fees: 0 },
  pnl: net * trades * CONTRACT,
})

describe("the days that a bot traded", () => {
  const runs = [
    { id: "one/btc", rule: LEARNED_ODDS, account: "paper" },
    { id: "one/eth", rule: EVERY_MINUTE, account: "paper" },
    { id: "two", rule: LEARNED_ODDS, account: "paper" },
  ]

  it("have a line for each strategy, series and day, with the runs behind it", () => {
    const lines = tradedDays(
      "paper",
      runs,
      [
        tally("one/btc", "BTC-1"),
        tally("two", "BTC-2", { result: "no" }),
        tally("one/btc", "BTC-3", { ts: NOON + DAY }),
        tally("one/eth", "ETH-1"),
        // Its result is not known yet, so it is on no day.
        tally("two", "ETH-2", { result: null }),
      ],
      seriesOf
    )
    expect(
      lines.map(({ strategy, series, runs, live }) => ({
        ...{ strategy, series, runs },
        ...{ day: live.day, trades: live.trades, pnl: live.pnl },
      }))
    ).toEqual([
      {
        ...{ strategy: bodyHash(LEARNED_ODDS), series: "BTC" },
        ...{ runs: ["one", "two"], day: "2026-10-05", trades: 2 },
        pnl: (40 - 60) * CENT * CONTRACT,
      },
      {
        ...{ strategy: bodyHash(LEARNED_ODDS), series: "BTC", runs: ["one"] },
        ...{ day: "2026-10-06", trades: 1, pnl: 40 * CENT * CONTRACT },
      },
      {
        ...{ strategy: bodyHash(EVERY_MINUTE), series: "ETH", runs: ["one"] },
        ...{ day: "2026-10-05", trades: 1, pnl: 40 * CENT * CONTRACT },
      },
    ])
    expect(new Set(lines.map(trackKey)).size).toBe(3)
  })

  it("count a market once that two runs traded, for both", () => {
    const [line, ...more] = tradedDays(
      "real",
      runs,
      [tally("one/btc", "BTC-1"), tally("two", "BTC-1", { ts: NOON + 60_000 })],
      seriesOf
    )
    expect(more).toEqual([])
    expect(line).toMatchObject({
      ...{ side: "real", runs: ["one", "two"] },
      live: { trades: 1, qty: 2 * CONTRACT },
    })
  })
})

describe("the lines of two bots that made the same trade", () => {
  const linesOf = (bot?: string) =>
    tradedDays(
      "paper",
      [{ id: "one", rule: LEARNED_ODDS, account: "paper" }],
      [tally("one", "BTC-1")],
      seriesOf,
      bot
    )

  it("leave those of the bot from before the list as they always were", () => {
    const [old] = linesOf()
    expect(linesOf("paper")).toEqual([old])
    expect(old).not.toHaveProperty("bot")
    expect(old && trackKey(old)).toBe(
      `2026-10-05 paper ${bodyHash(LEARNED_ODDS)} BTC`
    )
  })

  it("stay apart by the bot's id", () => {
    const [old, other] = [...linesOf(), ...linesOf("b00001")]
    if (!old || !other) throw new Error("A line is missing.")
    expect(other).toEqual({ ...old, bot: "b00001" })
    expect(trackKey(other)).not.toBe(trackKey(old))
    expect(
      tracksOf(
        [old, other].map((line) => ({ ...line, test: null, profit: null }))
      )
        .map(({ bot, side, live }) => [bot, side, live.trades])
        .sort()
    ).toEqual([
      ["b00001", "paper", 1],
      ["paper", "paper", 1],
    ])
  })
})

describe("what a test had shown before a day", () => {
  const days = [
    dayOf("2026-10-03", 10, 100),
    dayOf("2026-10-04", 10, 300),
    dayOf("2026-10-05", 10, 9_000),
  ]

  it("takes no day from that day on", () => {
    expect(testBefore(days, "2026-10-05")).toMatchObject({
      ...{ trades: 20, days: 2, net: 200 },
    })
  })

  it("is nothing before the first day", () => {
    expect(testBefore(days, "2026-10-03")).toBeNull()
    expect(testBefore([], "2026-10-05")).toBeNull()
  })
})

describe("the track of a strategy", () => {
  const test = (net: number) => ({ trades: 900, days: 60, net, margin: 50 })
  const line = (
    day: string,
    net: number,
    more: Partial<TrackLine> = {}
  ): TrackLine => ({
    ...{ side: "paper", strategy: "s", series: "BTC", runs: ["r"] },
    ...{ live: dayOf(day, 10, net), test: test(200), profit: null },
    ...more,
  })
  const days = Array.from(
    { length: COMPARE_DAYS },
    (_, n) => `2026-10-0${n + 1}`
  )

  it("holds what the bot made against what the test promised for the same contracts", () => {
    // The lines come in any order.
    const [track, ...more] = tracksOf([
      line("2026-10-02", -100, { test: test(300) }),
      line("2026-10-01", 500, { test: null }),
      line("2026-10-03", 400, { test: test(250) }),
    ])
    expect(more).toEqual([])
    expect(track).toMatchObject({
      ...{ from: "2026-10-01", through: "2026-10-03" },
      live: { trades: 30, days: 3 },
      // The newest one that was known.
      test: { net: 250 },
      comparison: { kind: "too_few", side: "live" },
    })
    // The first day had no test, so it is in neither sum.
    expect(track?.curve).toEqual([
      {
        day: "2026-10-02",
        made: -1_000 * CONTRACT,
        promised: 3_000 * CONTRACT,
      },
      { day: "2026-10-03", made: 3_000 * CONTRACT, promised: 5_500 * CONTRACT },
    ])
    expect(track?.against).toEqual({
      made: 3_000 * CONTRACT,
      promised: 5_500 * CONTRACT,
    })
  })

  it("says whether the bot is behind its test once there are enough trades and days", () => {
    const comparisonWith = (net: number) =>
      tracksOf(days.map((day) => line(day, net)))[0]?.comparison.kind
    expect(COMPARE_TRADES).toBeLessThanOrEqual(10 * days.length)
    expect(comparisonWith(-6_000)).toBe("behind")
    expect(comparisonWith(200)).toBe("in_line")
  })

  it("keeps paper and real money, strategies and series apart, the one that traded last first", () => {
    const tracks = tracksOf([
      line("2026-10-01", 1),
      line("2026-10-02", 1, { side: "real" }),
      line("2026-10-03", 1, { series: "ETH" }),
      line("2026-10-04", 1, { strategy: "t", test: null }),
    ])
    expect(
      tracks.map(({ side, strategy, series }) => [side, strategy, series])
    ).toEqual([
      ["paper", "t", "BTC"],
      ["paper", "s", "ETH"],
      ["real", "s", "BTC"],
      ["paper", "s", "BTC"],
    ])
    expect(tracks[0]).toMatchObject({
      ...{ test: null, against: null, curve: [] },
      comparison: { kind: "no_test" },
    })
  })

  it("is nothing without a line", () => {
    expect(tracksOf([])).toEqual([])
  })

  it("adds up to one curve with others, where a day without a trade changes nothing", () => {
    const one = {
      curve: [
        { day: "2026-10-01", made: 5, promised: 1 },
        { day: "2026-10-03", made: 2, promised: 4 },
      ],
    }
    const other = {
      curve: [
        { day: "2026-10-02", made: 10, promised: 10 },
        { day: "2026-10-03", made: 11, promised: 30 },
      ],
    }
    expect(curveOf([one, other])).toEqual([
      { day: "2026-10-01", made: 5, promised: 1 },
      { day: "2026-10-02", made: 15, promised: 11 },
      { day: "2026-10-03", made: 13, promised: 34 },
    ])
    expect(curveOf([one])).toEqual(one.curve)
    expect(curveOf([])).toEqual([])
  })
})
