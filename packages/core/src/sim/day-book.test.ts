/**
 * What a day of a test makes in accounts of other sizes, counted by hand: `again` to the millionth
 * of a dollar, and `outcomes` as close as its readings come. `day-again.test.ts` holds days with
 * many orders to the account itself.
 *
 * YES costs 50¢ in every market and 1.75¢ of fee, and each rule buys it once and holds it to the
 * result. So a contract that wins makes 48.25¢, and one that loses costs 51.75¢.
 */
import { describe, expect, it } from "vitest"

import type { AccountSettings } from "../account"
import type { MarketBars } from "../backtest"
import { trustOn } from "../learning/trust"
import { createRandom } from "../math/random"
import type { MoneySizing } from "../money"
import { STANDARD_FEES } from "../risk/account"
import { BOT_REACTION } from "../rule"
import type { Rule } from "../rule"
import { EVERY_MINUTE } from "../rules/learned-odds"
import { FINE_TAILS } from "../ticks"
import { CONTRACT, DOLLAR } from "../units"
import { playSetAccount } from "./account"
import type { DayOutcome, Edge } from "./day-book"
import { startMarket } from "./replay"
import { barsFrom, OPEN, ruleWith } from "./testing"
import type { Row } from "./testing"

const QUARTER = 900_000
const DAY = 86_400_000
const COST = 0.5175
const WIN = 1 - COST
const FEE = 0.0175

/** The market of a day whose number in it is `at`. */
const market = (day: number, wins: boolean, at = 0): MarketBars =>
  barsFrom(
    Array.from({ length: 15 }, (): Row => [48, 50]),
    {
      ticker: `TEST-${day}-${at}`,
      openTs: OPEN + day * DAY + at * QUARTER,
      result: wins ? "yes" : "no",
    }
  )

/** A hundred dollars that put a hundred contracts into the first trade, and more as they grow. */
const HUNDRED: MoneySizing = { kind: "percent", percent: 100 * COST }

/** Trades the markets of each strategy in one account of a hundred dollars. */
function play(
  parts: readonly (readonly MarketBars[])[],
  sizing: MoneySizing = HUNDRED,
  changes: Partial<AccountSettings["money"]> = {},
  settings: Partial<AccountSettings> = {},
  rule: Rule = ruleWith()
) {
  const markets = parts.flat()
  return playSetAccount({
    parts: parts.map((own) => ({
      rule,
      share: 1,
      markets: own,
      fees: STANDARD_FEES,
      start: (one, hooks) =>
        startMarket(one, {
          rule,
          delayMs: BOT_REACTION.delayMs,
          fees: STANDARD_FEES,
          bands: FINE_TAILS,
          trust: trustOn([], OPEN),
          isQuiet: () => false,
          ...hooks,
        }),
    })),
    from: OPEN,
    to: Math.max(...markets.map(({ closeTs }) => closeTs)),
    settings: {
      start: 100 * DOLLAR,
      money: { sizing, minTrade: 0, maxTrade: null, ...changes },
      mostContracts: null,
      ...settings,
    },
    seed: 1,
  })
}
type Days = ReturnType<typeof play>["days"]

/** What a day makes of `dollars`, in dollars, by `again` and by a reading. */
const again = (days: Days, day: number, dollars: number): number =>
  days.again(day, dollars * DOLLAR) / DOLLAR
const read = (days: Days, day: number, dollars: number): number =>
  madeOf(days.outcomes(100 * DOLLAR)[day], dollars)
const madeOf = (day: DayOutcome | undefined, dollars: number): number =>
  ((day?.(dollars * DOLLAR) ?? NaN) - dollars * DOLLAR) / DOLLAR

describe("a day in an account of another size", () => {
  // The first day wins, nothing is traded on the second, and the third one loses.
  const three = play([[market(0, true), market(2, false)]])

  it("ends where it did in the account as it was", () => {
    const [first, second, third] = three.days.outcomes(100 * DOLLAR)
    const afterFirst = first?.(100 * DOLLAR) ?? 0
    expect(afterFirst).toBe(148.25 * DOLLAR)
    expect(second?.(afterFirst)).toBe(afterFirst)
    expect(third?.(afterFirst)).toBe(three.result.end)
  })

  it.each([
    // [what the account is worth, how many contracts it buys]
    [1_000, 1_000],
    [12.34, 12.34],
    [10, 10],
    [1, 1],
    [0.3, 0.3],
    // It buys whole hundredths, one at least, and nothing where the cash does not pay for that one.
    [0.0199, 0.01],
    [0.0099, 0.01],
    [0.005, 0],
    [0.000_001, 0],
  ])("buys with $%d what its share pays for", (dollars, contracts) => {
    const off = Math.abs(again(three.days, 0, dollars) - contracts * WIN)
    // A balance moves in steps of a hundredth of a cent.
    expect(off).toBeLessThan(0.000_1)
    // A reading can be a hundredth of a contract off.
    const readOff = Math.abs(read(three.days, 0, dollars) - contracts * WIN)
    expect(readOff).toBeLessThan(0.01 * WIN + 0.000_1)
  })

  it("knows no account that is too large for it", () => {
    for (const dollars of [1e4, 1e6, 3e7, 1e9])
      for (const made of [again, read])
        expect(made(three.days, 0, dollars) / dollars).toBeCloseTo(WIN, 6)
  })

  it("makes nothing on a day without a trade, and nothing of an account that is empty", () => {
    expect(again(three.days, 1, 123)).toBe(0)
    expect(read(three.days, 1, 123)).toBe(0)
    expect(read(three.days, 0, 0)).toBe(0)
  })

  it("makes no more than the largest order does, however large the account", () => {
    const { days } = play(
      [[market(0, true)]],
      HUNDRED,
      {},
      { mostContracts: 2_000 }
    )
    const most = 2_000 * WIN
    for (const dollars of [10_000, 123_456, 5e10]) {
      expect(again(days, 0, dollars)).toBeCloseTo(most, 3)
      expect(read(days, 0, dollars)).toBeCloseTo(most, 3)
    }
    // Right where the order reaches its bound, the line between two accounts is a little low.
    expect(again(days, 0, 2_000)).toBeCloseTo(most, 3)
    expect(read(days, 0, 2_000)).toBeLessThanOrEqual(most + 0.001)
    expect(read(days, 0, 2_000)).toBeGreaterThan(0.92 * most)
  })

  it("loses the same with a fixed size, until the cash no longer pays for it", () => {
    const { days } = play([[market(0, false)]], {
      kind: "contracts",
      contracts: 10,
    })
    for (const dollars of [5_000, 100, 11, 5.3]) {
      expect(again(days, 0, dollars)).toBeCloseTo(-10 * COST, 6)
      expect(read(days, 0, dollars)).toBeCloseTo(-10 * COST, 6)
    }
    // $1.10 pay for 2.10 contracts and a cent for rounding, and 0.4¢ for none.
    expect(again(days, 0, 1.1)).toBeCloseTo(-2.1 * COST, 3)
    expect(again(days, 0, 0.004)).toBe(0)
  })

  it("does not trade where the money leaves less than the smallest trade", () => {
    // One percent of the account is a dollar. The smallest trade of $5 takes 9.67 contracts.
    const { days } = play(
      [[market(0, true)]],
      { kind: "percent", percent: 1 },
      { minTrade: 5 * DOLLAR }
    )
    for (const [dollars, contracts] of [
      [2_000, 38.64],
      [500, 9.67],
      [6, 9.67],
      // $5 pay for 9.64 of them and the cent for rounding, and that does not count as cut.
      [5, 9.64],
      [4.99, 0],
      [0.5, 0],
    ] as const) {
      expect(again(days, 0, dollars)).toBeCloseTo(contracts * WIN, 3)
      // Between two accounts of which one trades and the other does not, a reading is on the way.
      if (dollars > 6 || dollars < 4)
        expect(Math.abs(read(days, 0, dollars) - contracts * WIN)).toBeLessThan(
          0.01 * contracts * WIN + 0.006
        )
    }
  })

  it("trades the markets of a day one after the other, each with what the one before left", () => {
    const { days } = play([
      [market(0, true), market(0, false, 1), market(0, true, 2)],
    ])
    // $200 buy 200 contracts and win $96.50. $296.50 buy as many and lose, and the $143.06 left buy 143.06.
    const worth = 200 * (1 + WIN) * (1 - COST) * (1 + WIN)
    expect(again(days, 0, 200)).toBeCloseTo(worth - 200, 1)
    expect(read(days, 0, 200)).toBeCloseTo(worth - 200, 1)
  })
})

describe("a day of a rule in turns that is held to its looks at the book", () => {
  /** Three days whose odds and prices move all the time, so that the rule buys more in many a turn. */
  const markets = [0, 1, 2].flatMap((day) =>
    Array.from({ length: 24 }, (_, at): MarketBars => {
      const random = createRandom(100 * day + at)
      const odds = Array.from(
        { length: 15 },
        () => 5_200 + 2_000 * random.uniform()
      )
      const asks = odds.map((_, bar) => 5_000 + 100 * (bar % 2))
      return {
        ...market(day, at % 5 > 1, at),
        ask: Uint16Array.from(asks),
        odds: Uint16Array.from(odds),
      }
    })
  )
  const rule: Rule = {
    ...EVERY_MINUTE,
    entry: { kind: "edge", minEdge: 1, odds: "model" },
  }
  const { days } = play(
    [markets],
    { kind: "kelly", fraction: 0.5 },
    {},
    { offers: { TEST: [20, 60, 300].map((size) => size * CONTRACT) } },
    rule
  )

  it("is read as it is traded, with an error of less than half a percent that adds up to none", () => {
    const off = [0, 1, 2].flatMap((day) =>
      Array.from({ length: 50 }, (_, n) => {
        const dollars = 2 * 10 ** (n / 8)
        return (read(days, day, dollars) - again(days, day, dollars)) / dollars
      })
    )
    // Some of these days make half of the account.
    const average = (all: readonly number[]): number =>
      all.reduce((sum, one) => sum + one, 0) / all.length
    expect(average(off.map(Math.abs))).toBeLessThan(0.004)
    // It is as often too high as too low, so a year of days does not add up to an error.
    expect(Math.abs(average(off))).toBeLessThan(0.000_5)
  })
})

describe("a day with a weaker edge", () => {
  /** What the days make with this edge, each from what the test was worth when it began. */
  function made(
    { days }: ReturnType<typeof play>,
    edge: Edge,
    worths: readonly number[]
  ): number[] {
    const outcomes = days.outcomes(100 * DOLLAR, edge)
    return worths.map(
      (dollars, day) => madeOf(outcomes[day], dollars) / dollars
    )
  }

  it("loses half of what a contract made on average on every contract, or all of it and the fee", () => {
    // Two of three contracts win. That is 14.92¢ for each on average, after 1.75¢ of fee.
    const three = play([[market(0, true), market(1, false), market(2, true)]])
    const worths = [100, 100 * (1 + WIN), 100 * (1 + WIN) * (1 - COST)]
    const average = (2 * WIN - COST) / 3
    for (const [edge, less] of [
      ["whole", 0],
      ["half", average / 2],
      ["none", average + FEE],
    ] as const) {
      const [first, second, third] = made(three, edge, worths)
      expect(first).toBeCloseTo(WIN - less, 4)
      expect(second).toBeCloseTo(-COST - less, 4)
      expect(third).toBeCloseTo(WIN - less, 4)
    }
  })

  describe("with orders of different sizes", () => {
    /** Four days at 50¢, with odds between 53% and 63%. The more edge a day has, the larger its order. */
    const BY_ODDS = ruleWith({
      entry: { kind: "edge", minEdge: 1, odds: "model" },
    })
    const odds = [63, 53, 61, 54]
    const wins = [true, false, true, true]
    const days = odds.map((percent, day) => ({
      ...market(day, wins[day] === true),
      odds: new Uint16Array(15).fill(100 * percent),
    }))
    const worths = [100, 100, 100, 100]
    const sum = (values: readonly number[]): number =>
      values.reduce((all, one) => all + one, 0)

    it.each([
      ["half Kelly", { kind: "kelly", fraction: 0.5 }],
      ["the same number of contracts", { kind: "contracts", contracts: 20 }],
      ["the same money", { kind: "dollars", dollars: 10 * DOLLAR }],
    ] as const)(
      "leaves nothing but the loss of the fees without an edge, with %s",
      (_, sizing) => {
        const run = play([days], sizing, {}, {}, BY_ODDS)
        const whole = made(run, "whole", worths)
        /** How many contracts each day bought for every dollar of the account. */
        const bought = whole.map((share, day) =>
          wins[day] ? share / WIN : -share / COST
        )
        if (sizing.kind === "kelly")
          expect(Math.max(...bought)).toBeGreaterThan(3 * Math.min(...bought))
        expect(sum(whole)).toBeGreaterThan(0)
        expect(sum(made(run, "none", worths))).toBeCloseTo(
          -FEE * sum(bought),
          3
        )
        expect(sum(made(run, "half", worths))).toBeCloseTo(sum(whole) / 2, 3)
      }
    )
  })

  it("goes by the average of each strategy of a set", () => {
    // The first strategy wins its only trade. The second wins one and loses one.
    const set = play([[market(0, true)], [market(1, true), market(2, false)]])
    const worths = [100, 100 * (1 + WIN), 100 * (1 + WIN) ** 2]
    const [first, second, third] = made(set, "none", worths)
    // Neither makes more than nothing before its fee: the first loses the fee, and so do the other two together.
    expect(first).toBeCloseTo(-FEE, 4)
    // What the second one made on average is less than its fee is, so nothing is taken off.
    expect((second ?? 0) + (third ?? 0)).toBeCloseTo(WIN - COST, 4)
    expect(second).toBeCloseTo(WIN, 4)
  })

  it("takes nothing off a strategy that lost more than its fee", () => {
    const lost = play([[market(0, false)]])
    for (const edge of ["half", "none"] as const)
      expect(made(lost, edge, [100])[0]).toBeCloseTo(-COST, 4)
  })
})
