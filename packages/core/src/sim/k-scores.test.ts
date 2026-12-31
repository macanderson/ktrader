import { describe, expect, it } from "vitest"

import type { TestBasis } from "../account"
import type { BacktestTrade } from "../backtest"
import { CONTRACT, DOLLAR } from "../units"
import type { DayOutcome } from "./day-book"
import { PATHS } from "./account"
import { basisOf, KSCORE_DAYS, kScoresOf } from "./k-scores"
import { summarize } from "./stats"

/** Days that each make the account this many times what it was. */
const days = (...times: number[]): DayOutcome[] =>
  times.map(
    (t): DayOutcome =>
      (worth) =>
        worth * t
  )
const alike = (times: number, count = 30): DayOutcome[] =>
  days(...Array.from({ length: count }, () => times))

describe("the K scores of a test", () => {
  it("scores a test whose days all win the same", () => {
    // 1.03 to the 90th is 14.3 times the start, and 50 * log10(14.3) is 57.8.
    const end = Math.round(100 * DOLLAR * 1.03 ** KSCORE_DAYS)
    const scores = kScoresOf(100 * DOLLAR, alike(1.03), 1)
    expect(scores).toMatchObject({
      profit: 58,
      safety: 100,
      days: 90,
      paths: PATHS,
      start: 100 * DOLLAR,
      profitable: 1,
      dead: 0,
      fall: 0,
    })
    for (const sum of [scores.low, scores.middle, scores.high])
      expect(Math.abs(sum - end)).toBeLessThanOrEqual(1)
  })

  it("gives one for both when every day loses", () => {
    // 0.9 to the 90th is less than a ten thousandth: every replay dies, and falls almost all the way.
    const scores = kScoresOf(100 * DOLLAR, alike(0.9), 1)
    expect(scores).toMatchObject({
      profit: 1,
      safety: 1,
      profitable: 0,
      dead: 1,
    })
    expect(scores.fall).toBeCloseTo(1 - 0.9 ** KSCORE_DAYS, 6)
  })

  it("counts 99 of every 100 dollars gone as dead, and not 98", () => {
    const after = (left: number): DayOutcome[] => [
      (worth) => (worth === 100 * DOLLAR ? left * DOLLAR : worth),
    ]
    expect(kScoresOf(100 * DOLLAR, after(1), 1).dead).toBe(1)
    expect(kScoresOf(100 * DOLLAR, after(2), 1).dead).toBe(0)
  })

  it("counts a replay as dead that drew the one day that kills the account", () => {
    const scores = kScoresOf(100 * DOLLAR, [...alike(1.05, 29), ...days(0)], 1)
    expect(scores.dead).toBeGreaterThan(0)
    expect(scores.dead).toBeLessThan(1)
    // An account that is empty stays empty, and every other replay only won.
    expect(scores.dead + scores.profitable).toBe(1)
    expect(scores.low).toBe(0)
  })

  it("scores the same test alike from a start of one dollar", () => {
    expect(kScoresOf(DOLLAR, alike(1.03), 1)).toMatchObject({
      profit: 58,
      safety: 100,
      start: DOLLAR,
      profitable: 1,
    })
  })

  it("tops out at a hundred times the start", () => {
    // 1.1 to the 90th is more than five thousand.
    expect(kScoresOf(DOLLAR, alike(1.1), 1).profit).toBe(100)
  })

  const mixed = Array.from({ length: 20 }, (_, i) => (i % 3 ? 1.12 : 0.85))

  it("gives the same scores for the same seed", () => {
    expect(kScoresOf(DOLLAR, days(...mixed), 7)).toEqual(
      kScoresOf(DOLLAR, days(...mixed), 7)
    )
    expect(kScoresOf(DOLLAR, days(...mixed), 8).middle).not.toBe(
      kScoresOf(DOLLAR, days(...mixed), 7).middle
    )
  })

  it("holds a short test less safe than a long one with the same days", () => {
    const long = Array.from({ length: 10 }, () => mixed).flat()
    expect(kScoresOf(DOLLAR, days(...mixed), 1).safety).toBeLessThan(
      kScoresOf(DOLLAR, days(...long), 1).safety
    )
  })
})

const DAY = 86_400_000
/** Noon in New York on 1 October 2026. */
const FROM = Date.UTC(2026, 9, 1, 16)

/** One contract bought on this day of the test. It made or lost 10 cents after a fee of 2 cents. */
const tradeOn = (day: number, isWin = true): BacktestTrade => ({
  ticker: `TEST-${day}`,
  side: "yes",
  entryTs: FROM + day * DAY,
  entryPrice: 5_000,
  exitTs: FROM + day * DAY + 1,
  exitPrice: isWin ? 6_200 : 4_200,
  exit: "result",
  qty: CONTRACT,
  fees: 20_000,
  pnl: isWin ? 100_000 : -100_000,
  waited: false,
})
const basis = (changes: Partial<TestBasis> = {}): TestBasis => ({
  ...basisOf([tradeOn(0)], { from: FROM, to: FROM + DAY, isLocked: false }),
  looks: null,
  ...changes,
})

describe("what the sums of a test rest on", () => {
  // Two trades a day for thirty days, one a day for the next thirty: 90 in 60 days, and one a day of late.
  const trades = Array.from({ length: 60 }, (_, day) => [
    tradeOn(day, day % 3 > 0),
    ...(day < 30 ? [tradeOn(day)] : []),
  ]).flat()

  it("are the days, the trades and what a contract made on them, as the test says it", () => {
    const made = basisOf(trades, {
      from: FROM - DAY / 2,
      to: FROM + 59.5 * DAY,
      isLocked: true,
    })
    const { net, margin } = summarize(trades)
    expect(made).toEqual({
      from: FROM - DAY / 2,
      to: FROM + 59.5 * DAY,
      trades: 90,
      tradingDays: 60,
      net,
      margin,
      tradesADay: 1.5,
      lately: 1,
      isLocked: true,
    })
    // 70 won and 20 lost ten cents: 50 dimes in 90 contracts.
    expect(net).toBeCloseTo(5_000 / 9, 9)
    expect(margin).toBeGreaterThan(0)
  })

  it("count a test shorter than four weeks whole", () => {
    const short = basisOf(trades.slice(0, 20), {
      from: FROM - DAY / 2,
      to: FROM + 9.5 * DAY,
      isLocked: false,
    })
    expect(short).toMatchObject({ tradesADay: 2, lately: 2 })
  })

  it("stand beside the scores", () => {
    const known = basis({ looks: 240 })
    expect(kScoresOf(DOLLAR, alike(1), 1, { basis: known }).basis).toEqual(
      known
    )
    expect(kScoresOf(DOLLAR, alike(1), 1)).not.toHaveProperty("basis")
  })
})

describe("a strategy that trades less often of late", () => {
  const often = (tradesADay: number, lately: number) =>
    kScoresOf(100 * DOLLAR, alike(1.03), 1, {
      basis: basis({ tradesADay, lately }),
    })

  it("trades on that part of the replayed days", () => {
    // Half of 90 days win 3% each: 1.03 to the 45th is 3.78.
    const { middle } = often(10, 5)
    expect(middle / (100 * DOLLAR)).toBeGreaterThan(1.03 ** 44)
    expect(middle / (100 * DOLLAR)).toBeLessThan(1.03 ** 46)
  })

  it("does nothing in them when it stopped trading", () => {
    expect(often(10, 0)).toMatchObject({
      profit: 1,
      middle: 100 * DOLLAR,
      profitable: 0,
    })
  })

  it("does not trade more often than in the test because of a few busy weeks", () => {
    expect(often(5, 10).middle).toBe(
      kScoresOf(100 * DOLLAR, alike(1.03), 1).middle
    )
  })
})

describe("the same replays with a weaker edge", () => {
  it("draw the same days, and say what each made", () => {
    const { weaker, ...scores } = kScoresOf(100 * DOLLAR, alike(1.03), 1, {
      weaker: { half: alike(1.01), none: alike(0.99) },
    })
    const after = (times: number) =>
      Math.round(100 * DOLLAR * times ** KSCORE_DAYS)
    for (const [ends, times, profitable] of [
      [weaker?.half, 1.01, 1],
      [weaker?.none, 0.99, 0],
    ] as const) {
      expect(ends?.profitable).toBe(profitable)
      for (const sum of [ends?.low, ends?.middle, ends?.high])
        expect(Math.abs((sum ?? 0) - after(times))).toBeLessThanOrEqual(1)
    }
    // The scores themselves are those of the edge as tested.
    expect(scores).toEqual(kScoresOf(100 * DOLLAR, alike(1.03), 1))
  })
})
