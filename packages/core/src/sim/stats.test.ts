import { describe, expect, it } from "vitest"

import type { BacktestStats, BacktestTrade } from "../backtest"
import { createRandom } from "../testing/random"
import {
  joinDays,
  judge,
  neededT,
  summarize,
  summarizeDays,
  tallyDays,
} from "./stats"
import { OPEN } from "./testing"

const DAY = 86_400_000

/** One contract that made or lost this many cents on that day. */
const trade = (
  day: number,
  cents: number,
  changes: Partial<BacktestTrade> = {}
): BacktestTrade => ({
  ticker: `TEST-${day}`,
  side: "yes",
  entryTs: OPEN + day * DAY,
  entryPrice: 5_000,
  exitTs: OPEN + day * DAY + 60_000,
  exitPrice: 5_000 + cents * 100,
  exit: "result",
  qty: 100,
  fees: 0,
  pnl: cents * 10_000,
  waited: false,
  ...changes,
})

describe("days that are added up piece by piece", () => {
  it("say the same as all the trades at once", () => {
    const random = createRandom(7)
    const trades = Array.from({ length: 400 }, (_, i) =>
      trade(Math.floor(i / 16), random.uniform() < 0.8 ? 12 : -45, {
        ticker: `TEST-${i}`,
        qty: 100 + 100 * Math.floor(random.uniform() * 3),
        fees: 7_000,
      })
    )
    const pieces = [trades.slice(0, 130), trades.slice(130, 137)]
    pieces.push(trades.slice(137))
    const days = pieces.map(tallyDays).reduce(joinDays, [])
    expect(days).toHaveLength(25)
    expect(days).toEqual(tallyDays(trades))
    // Only a fall within a day is lost.
    const { maxDrawdown, ...rest } = summarizeDays(days)
    const all = summarize(trades)
    expect({ ...rest, maxDrawdown: all.maxDrawdown }).toEqual(all)
    expect(maxDrawdown).toBeLessThanOrEqual(all.maxDrawdown)
  })

  it("come first day first, whatever came in first", () => {
    const days = joinDays(tallyDays([trade(3, 1)]), tallyDays([trade(1, 2)]))
    expect(days.map(({ pnl }) => pnl)).toEqual([20_000, 10_000])
    expect(summarizeDays([])).toEqual(summarize([]))
  })
})

describe("summarize", () => {
  it("adds up what a person would", () => {
    const stats = summarize([
      trade(0, 10, { fees: 5_000 }),
      trade(0, -4, { fees: 5_000, entryPrice: 4_000 }),
      trade(1, -8, { ticker: "TEST-0" }),
      trade(2, 6, { qty: 200, pnl: 120_000 }),
      trade(3, 0),
    ])
    expect(stats).toMatchObject({
      trades: 5,
      markets: 3,
      days: 4,
      pnl: 100_000,
      fees: 10_000,
      winRate: 2 / 5,
      // 10 ¢ on six contracts, bought for 50, 40, 50, 50, 50 and 50 cents.
      net: 100_000 / 600,
      avgPaid: 29_000 / 6,
      // From +10¢ down to -2¢.
      maxDrawdown: 120_000,
      worstDay: -80_000,
      bestDay: 120_000,
    })
  })

  it("is all zeros without trades, and knows nothing after one day", () => {
    const none = summarize([])
    expect(none).toMatchObject({ trades: 0, days: 0, net: 0, t: 0, winRate: 0 })
    expect(Object.values(none).every((value) => Number.isFinite(value))).toBe(
      true
    )
    expect(summarize([trade(0, 5), trade(0, 6)])).toMatchObject({
      days: 1,
      t: 0,
      margin: 10_000,
    })
  })

  it("counts a day once, however many trades it holds", () => {
    const random = createRandom(1)
    const days = Array.from({ length: 40 }, () => 6 * random.normal())
    const once = summarize(days.map((cents, day) => trade(day, cents)))
    const often = summarize(
      days.flatMap((cents, day) =>
        Array.from({ length: 30 }, () => trade(day, cents))
      )
    )
    expect(often.net).toBeCloseTo(once.net, 6)
    expect(often.t / once.t).toBeCloseTo(1, 1)
  })

  it("splits the days at midnight in New York", () => {
    const midnight = Date.UTC(2026, 11, 29, 5)
    const at = (entryTs: number) => trade(0, 1, { entryTs })
    expect(summarize([at(midnight - 1), at(midnight)]).days).toBe(2)
    expect(summarize([at(midnight - DAY), at(midnight - 1)]).days).toBe(1)
  })

  it.each<[string, number[], { t: number; margin: number }]>([
    [
      // Off the average of 2¢ by 4, -5 and 1. As good as sure to lose 50¢ one day, which comes on top.
      // √((16 + 25 + 1) × 3/2 + 6 × 50) / 3 = 6.35¢, and 4.303 of those either way.
      "few losses",
      [6, -3, 3],
      { t: 2 / 6.3509, margin: 100 * 4.3027 * 6.3509 },
    ],
    [
      // Nothing to add to a loss: √((25 + 16 + 1) × 3/2) / 3 = 2.65¢.
      "a losing rule",
      [3, -6, -3],
      { t: -2 / 2.6458, margin: 100 * 4.3027 * 2.6458 },
    ],
    [
      // The margin of two days is 12.7 errors, and a contract cannot be off by more than a dollar.
      "two days",
      [6, -2],
      { t: 2 / (Math.sqrt(32 * 2 + 4 * 50) / 2), margin: 10_000 },
    ],
    [
      // Ten losses of 3¢ or less: 3¢ is what a loss costs. √(20 × 16 × 20/19 + 20 × 3) / 20.
      "ten losses",
      Array.from({ length: 20 }, (_, day) => (day % 2 === 0 ? 5 : -3)),
      { t: 1 / 0.99605, margin: 100 * 2.093 * 0.99605 },
    ],
    [
      // One of the ten came out even, so there are too few to know: √(304.55 × 20/19 + 23 × 50) / 20.
      "nine losses",
      Array.from({ length: 20 }, (_, day) =>
        day === 19 ? 0 : day % 2 === 0 ? 5 : -3
      ),
      { t: 1.15 / 1.9174, margin: 100 * 2.093 * 1.9174 },
    ],
  ])("agrees with a hand calculation: %s", (_what, days, expected) => {
    const stats = summarize(days.map((cents, day) => trade(day, cents)))
    expect(stats.t).toBeCloseTo(expected.t, 3)
    expect(Math.abs(stats.margin - expected.margin)).toBeLessThan(0.3)
  })

  it("weighs a day by the contracts traded on it", () => {
    // 5¢ on one contract and -1¢ on three make 0.5¢ on average: off by 4.5 and by -4.5.
    const three = { qty: 300, pnl: -30_000 }
    const { net, t } = summarize([trade(0, 5), trade(1, -1, three)])
    expect(net).toBe(50)
    // Large trades hold fewer chances to be wrong: (1 + 9) / 4 contracts at a time.
    const error = Math.sqrt(2 * 4.5 ** 2 * 2 + 2 * 50 * 2.5) / 4
    expect(t).toBeCloseTo(0.5 / error, 6)
  })

  it("measures the worst way down from the best moment, the start included", () => {
    const fall = (cents: number[]): number =>
      summarize(cents.map((change) => trade(0, change))).maxDrawdown / 10_000
    expect(fall([-5, 2])).toBe(5)
    expect(fall([4, -3, 1, -5, 9, -6])).toBe(7)
    expect(fall([4, 5])).toBe(0)
  })

  it("is the usual t-value once losses are common", () => {
    // Half the days +3¢, half -1¢: 1¢ on average, 2¢ of spread, 100 days.
    const trades = Array.from({ length: 100 }, (_, day) =>
      trade(day, day % 2 === 0 ? 3 : -1)
    )
    const { net, t, margin } = summarize(trades)
    const usual = 1 / ((2 * Math.sqrt(100 / 99)) / Math.sqrt(100))
    expect(net).toBe(100)
    // A little less, because the losses that would even out the profit are counted as still to come.
    expect(t).toBeLessThan(usual)
    expect(t).toBeGreaterThan(usual * 0.85)
    expect(margin).toBeCloseTo((net / t) * 2.004, 0)
  })

  it("is not taken in by a long row of small wins", () => {
    // Bought at 97¢ and won 30 times. A fair price gives that with a chance of 40%.
    const lucky = summarize(
      Array.from({ length: 30 }, (_, day) =>
        trade(day, 3, { entryPrice: 9_700 })
      )
    )
    expect(lucky.net).toBe(300)
    expect(lucky.t).toBeLessThan(1.1)
    expect(lucky.margin).toBeGreaterThan(300)
  })
})

describe("neededT", () => {
  it("rises with the number of tries", () => {
    const needed = [1, 5, 10, 20, 50, 138].map((tried) => neededT(tried, 1_000))
    const about = [1.65, 2.8, 3.2, 3.5, 3.9, 4.3]
    for (const [i, value] of needed.entries())
      expect(Math.abs(value - (about[i] ?? 0))).toBeLessThan(0.1)
  })

  it("is higher when there are few days", () => {
    expect(neededT(10, 20)).toBeGreaterThan(neededT(10, 60))
    expect(neededT(10, 60)).toBeGreaterThan(neededT(10, 400))
    for (const days of [0, 1, 2, 5]) expect(neededT(3, days)).toBeGreaterThan(3)
  })

  it("lets few worthless rules through, however many are tried", () => {
    const random = createRandom(6)
    /** The best of so many rules that all are worth nothing, over 60 days. */
    const bestOf = (tried: number): number =>
      Math.max(
        ...Array.from(
          { length: tried },
          () =>
            summarize(
              Array.from({ length: 60 }, (_, day) =>
                trade(day, 6 * random.normal())
              )
            ).t
        )
      )
    for (const [tried, runs] of [
      [1, 1_000],
      [20, 150],
    ] as const) {
      const needed = neededT(tried, 60)
      const passed = Array.from({ length: runs }, () => bestOf(tried)).filter(
        (t) => t >= needed
      ).length
      expect(passed / runs).toBeLessThan(0.07)
    }
  })
})

describe("judge", () => {
  const stats = (changes: Partial<BacktestStats> = {}): BacktestStats => ({
    ...summarize([]),
    trades: 500,
    days: 60,
    net: 50,
    t: 4,
    ...changes,
  })
  const half = stats({ days: 30, t: 3 })

  it.each<[string, BacktestStats, BacktestStats, BacktestStats]>([
    ["promising", stats(), half, half],
    [
      "promising",
      stats({ trades: 100, days: 20 }),
      stats({ days: 5, t: 3 }),
      stats({ days: 5, t: 3 }),
    ],
    ["too_few", stats({ trades: 99 }), half, half],
    ["too_few", stats({ days: 19 }), half, half],
    ["too_few", stats(), stats({ days: 4, t: 3 }), half],
    ["too_few", stats(), half, stats({ days: 4, t: 3 })],
    ["loses", stats({ net: -1, t: -4 }), half, half],
    ["loses", stats({ net: 0, t: 0 }), half, half],
    ["could_be_luck", stats({ t: 2.9 }), half, half],
    // All of the profit was made in one half.
    [
      "could_be_luck",
      stats(),
      stats({ days: 30, t: 6 }),
      stats({ days: 30, t: 0.3 }),
    ],
    ["could_be_luck", stats(), stats({ days: 30, t: 2 }), half],
  ])("says %s", (verdict, all, first, second) => {
    expect(judge(all, first, second, 3)).toBe(verdict)
  })

  it("asks as much of each half as the whole would need for the same edge", () => {
    const at = (t: number) => judge(stats(), half, stats({ days: 30, t }), 3)
    expect(at(3 / Math.SQRT2)).toBe("promising")
    expect(at(3 / Math.SQRT2 - 0.01)).toBe("could_be_luck")
  })
})
