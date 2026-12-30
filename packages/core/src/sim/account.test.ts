import { describe, expect, it } from "vitest"

import { DEFAULT_ACCOUNT } from "../account"
import type { AccountResult, AccountSettings } from "../account"
import type { MarketBars } from "../backtest"
import { createRandom } from "../math/random"
import type { Random } from "../math/random"
import type { MoneySizing } from "../money"
import { BOT_REACTION } from "../rule"
import type { Rule } from "../rule"
import { EVERY_MINUTE } from "../rules/learned-odds"
import { SAMPLE_RULES } from "../testing/sample-rules"
import { DOLLAR } from "../units"
import {
  accountProblem,
  drawDays,
  monthlyGrowth,
  pathOf,
  PATHS,
  rangeOf,
} from "./account"
import { backtestProblem, replayRun, runBacktest } from "./backtest"
import type { BacktestInput } from "./backtest"
import { barsFrom, fairMarkets, OPEN, ruleWith } from "./testing"
import type { Row } from "./testing"

const MINUTE = 60_000
const DAY = 86_400_000
const NEVER = Number.MAX_SAFE_INTEGER
/** When a rule that looks at the end of the first minute gets its contracts. */
const BOUGHT = OPEN + MINUTE + BOT_REACTION.delayMs

const input = (
  rule: Rule,
  markets: readonly MarketBars[],
  changes: Partial<BacktestInput> = {}
): BacktestInput => ({
  rule,
  markets,
  reaction: BOT_REACTION,
  dataset: { id: "test", version: "1", lockedFrom: NEVER },
  locked: false,
  tried: 1,
  ...changes,
})

/** What the rule made of the account. */
function trade(
  rule: Rule,
  markets: readonly MarketBars[],
  account: AccountSettings,
  changes: Partial<BacktestInput> = {}
): AccountResult {
  const result = runBacktest(input(rule, markets, { ...changes, account }))
  if (!result.account) throw new Error("The run has no account.")
  return result.account
}

/** A hundred dollars, no smallest and no largest trade, no bound on an order, unless told otherwise. */
const money = (
  sizing: MoneySizing,
  changes: Partial<AccountSettings> = {}
): AccountSettings => ({
  start: 100 * DOLLAR,
  money: { sizing, minTrade: 0, maxTrade: null },
  mostContracts: null,
  ...changes,
})

/** Fifteen minutes in which YES costs 50¢ to buy and nobody trades. YES wins. */
const calm = (changes: Partial<MarketBars> = {}): MarketBars =>
  barsFrom(
    Array.from({ length: 15 }, (): Row => [48, 50]),
    changes
  )

/** One market a day. Every third one loses, and the first one is one of them. */
const daily = (count: number): MarketBars[] =>
  Array.from({ length: count }, (_, day) =>
    calm({
      ticker: `TEST-${day}`,
      openTs: OPEN + day * DAY,
      result: day % 3 === 0 ? "no" : "yes",
    })
  )

/**
 * A contract at 50¢ costs a fee of 1.75¢ when it is bought at once: 51.75¢ in all.
 * When it wins it makes 48.25¢, and when it loses it costs all of the 51.75¢.
 */
const FEE = 17_500
const WIN = 482_500
const LOSS = -517_500

/** Buys YES at once and holds it to the result. One contract, when nobody says how many. */
const BUY = ruleWith()
/** Buys the side that our own odds put at least a cent above its price. */
const BY_ODDS = ruleWith({ entry: { kind: "edge", minEdge: 1, odds: "model" } })
/** The same in every minute from the first to the thirteenth. */
const EVERY_TURN: Rule = {
  ...EVERY_MINUTE,
  entry: { kind: "edge", minEdge: 1, odds: "model" },
}
/** Our own odds say 60% all the time. */
const sixty = (changes: Partial<MarketBars> = {}): MarketBars =>
  calm({ odds: new Uint16Array(15).fill(6_000), ...changes })

describe("an account that trades a rule", () => {
  it("buys the same number of contracts every time", () => {
    const account = money({ kind: "contracts", contracts: 3 })
    expect(trade(BUY, [calm()], account)).toEqual({
      settings: account,
      end: 100 * DOLLAR + 3 * WIN,
      // The fee is gone the moment the contracts are bought. They count at what they cost until the result.
      lowest: 100 * DOLLAR - 3 * FEE,
      highest: 100 * DOLLAR + 3 * WIN,
      worstFall: 3 * FEE,
      worstFallShare: (3 * FEE) / (100 * DOLLAR),
      days: 1,
      tradingDays: 1,
      trades: 1,
      capped: 0,
      trimmed: 0,
      skipped: 0,
      fees: 3 * FEE,
      monthlyGrowth: null,
      byMonth: [
        {
          month: "2026-12",
          start: 100 * DOLLAR,
          end: 100 * DOLLAR + 3 * WIN,
          trades: 1,
        },
      ],
      curve: [
        { ts: OPEN, worth: 100 * DOLLAR },
        { ts: BOUGHT, worth: 100 * DOLLAR - 3 * FEE },
        { ts: OPEN + 15 * MINUTE, worth: 100 * DOLLAR + 3 * WIN },
      ],
      range: null,
    })
  })

  it("puts the same money into every trade", () => {
    // $10 buys 19 contracts at 51.75¢: 19 cost $9.8325 and 20 would cost $10.35.
    const account = money({ kind: "dollars", dollars: 10 * DOLLAR })
    expect(trade(BUY, [calm()], account)).toMatchObject({
      end: 100 * DOLLAR + 19 * WIN,
      fees: 19 * FEE,
      trades: 1,
    })
  })

  it("puts a share of what it is worth into every trade, so the stakes follow the account", () => {
    const account = money({ kind: "percent", percent: 50 })
    // Day 1: half of $100 buys 96 contracts ($49.68). They lose: $50.32 is left.
    const first = 100 * DOLLAR + 96 * LOSS
    expect(first).toBe(50_320_000)
    // Day 2: half of $50.32 buys 48 ($24.84, and 49 would cost $25.3575). They win $23.16: $73.48.
    const second = first + 48 * WIN
    expect(second).toBe(73_480_000)
    // Day 3: half of $73.48 buys 70 ($36.225, and 71 would cost $36.7425). They win $33.775: $107.255.
    const third = second + 70 * WIN
    expect(third).toBe(107_255_000)

    const result = trade(BUY, daily(3), account)
    // The lowest point is on the second day: the fee of its 48 contracts is gone before they win.
    const lowest = first - 48 * FEE
    expect(lowest).toBe(49_480_000)
    expect(result).toMatchObject({
      end: third,
      lowest,
      highest: third,
      worstFall: 100 * DOLLAR - lowest,
      worstFallShare: 0.5052,
      days: 3,
      tradingDays: 3,
      trades: 3,
      fees: (96 + 48 + 70) * FEE,
      capped: 0,
      trimmed: 0,
      skipped: 0,
    })
    // Had every one of the three days grown alike, thirty of them make ten times that growth.
    expect(result.monthlyGrowth).toBeCloseTo(1.07255 ** 10 - 1, 12)
    // The line steps down by the fee at each purchase and to the new worth at each result.
    expect(result.curve.map(({ worth }) => worth)).toEqual([
      100 * DOLLAR,
      100 * DOLLAR - 96 * FEE,
      first,
      first - 48 * FEE,
      second,
      second - 70 * FEE,
      third,
    ])
  })

  it("sizes by the edge: half of the Kelly stake", () => {
    // Odds of 60% against a cost of 51.75¢: the edge is 8.25¢ of the 48.25¢ that can be won, 17.1%.
    // Half of that share of $100 is $8.549, which buys 16 contracts.
    const account = money({ kind: "kelly", fraction: 0.5 })
    expect(Math.floor((825 / 4_825 / 2) * 100_000_000)).toBe(8_549_222)
    expect(trade(BY_ODDS, [sixty()], account)).toMatchObject({
      end: 100 * DOLLAR + 16 * WIN,
      fees: 16 * FEE,
      trades: 1,
      skipped: 0,
    })
  })

  it("takes what is held off the Kelly stake, so a rule that buys in turns does not bet it again", () => {
    const account = money({ kind: "kelly", fraction: 0.5 })
    // Minute 1: 16 contracts, as above. They cost $8, and the account is worth $99.72 after their fee.
    // Minute 2: the stake is 8.549% of $99.72 = $8.525. $8 is held, and the other 52.5¢ buy one more.
    // Minute 3: the stake is $8.524, and $8.50 is held: 2.4¢ buy nothing. That is no trade left out.
    expect(trade(EVERY_TURN, [sixty()], account)).toMatchObject({
      end: 100 * DOLLAR + 17 * WIN,
      fees: 17 * FEE,
      trades: 1,
      skipped: 0,
      trimmed: 0,
    })
  })

  it("raises a small stake to the smallest trade and cuts a large one to the largest", () => {
    const small = { kind: "dollars", dollars: 300_000 } as const
    // 30¢ buy nothing. Raised to $2 they buy 4 contracts: 3 cost $1.5525, too little.
    const raised = money(small, {
      money: { sizing: small, minTrade: 2 * DOLLAR, maxTrade: null },
    })
    expect(trade(BUY, [calm()], raised)).toMatchObject({ fees: 4 * FEE })

    const large = { kind: "percent", percent: 50 } as const
    // Half of $100 would buy 96. Cut to $5 it buys 9, for $4.6575.
    const cut = money(large, {
      money: { sizing: large, minTrade: 0, maxTrade: 5 * DOLLAR },
    })
    expect(trade(BUY, [calm()], cut)).toMatchObject({ fees: 9 * FEE })
  })

  it("never buys more in one order than the largest order, and counts the trades it cut", () => {
    const account = money(
      { kind: "dollars", dollars: 10 * DOLLAR },
      { mostContracts: 10 }
    )
    expect(trade(BUY, daily(3), account)).toMatchObject({
      end: 100 * DOLLAR + 10 * (LOSS + WIN + WIN),
      fees: 30 * FEE,
      trades: 3,
      capped: 3,
      trimmed: 0,
      skipped: 0,
    })
  })

  it("stops an order where its fee can still be worked out when there is no bound", () => {
    // A billion dollars would buy 1.9 billion contracts. The fee of more than 514,697 cannot be told to the millionth.
    const start = 1_000_000_000 * DOLLAR
    const account = money({ kind: "percent", percent: 100 }, { start })
    expect(trade(BUY, [calm()], account)).toMatchObject({
      end: start + 514_697 * WIN,
      fees: 514_697 * FEE,
      capped: 1,
    })
  })

  it("never pays more than the cash at hand, and counts the trades it made smaller", () => {
    // $5 pay for 9 contracts at 51.75¢ ($4.6575), not for the 20 that were asked for.
    const account = money(
      { kind: "contracts", contracts: 20 },
      { start: 5 * DOLLAR }
    )
    expect(trade(BUY, [calm()], account)).toMatchObject({
      end: 5 * DOLLAR + 9 * WIN,
      fees: 9 * FEE,
      trades: 1,
      capped: 0,
      trimmed: 1,
      skipped: 0,
    })
  })

  it("leaves a trade out when the cash does not pay for one contract", () => {
    const account = money(
      { kind: "contracts", contracts: 1 },
      { start: 500_000 }
    )
    const result = trade(BUY, daily(2), account)
    // The rule looks fourteen times in each market. That is one trade left out in each.
    expect(result).toMatchObject({
      end: 500_000,
      lowest: 500_000,
      highest: 500_000,
      worstFall: 0,
      worstFallShare: 0,
      trades: 0,
      tradingDays: 0,
      skipped: 2,
      fees: 0,
      monthlyGrowth: 0,
    })
    expect(result.curve).toEqual([
      { ts: OPEN, worth: 500_000 },
      { ts: OPEN + DAY + 15 * MINUTE, worth: 500_000 },
    ])
  })

  it("leaves a trade out when the stake does not buy one contract", () => {
    const account = money({ kind: "dollars", dollars: 300_000 })
    expect(trade(BUY, [calm()], account)).toMatchObject({
      end: 100 * DOLLAR,
      trades: 0,
      skipped: 1,
    })
  })

  it("counts every turn that it leaves out of a rule that buys in turns", () => {
    const account = money(
      { kind: "contracts", contracts: 1 },
      { start: 400_000 }
    )
    // Thirteen turns, and 40¢ pay for none of them.
    expect(trade(EVERY_TURN, [sixty()], account)).toMatchObject({
      end: 400_000,
      trades: 0,
      skipped: 13,
    })
  })

  it("gets in later when the money is there by then", () => {
    const account = money(
      { kind: "contracts", contracts: 1 },
      { start: 510_000 }
    )
    // 51¢ do not pay for a contract at 50¢ with its fee. From the eighth minute on YES costs 40¢.
    const cheaper = barsFrom(
      Array.from({ length: 15 }, (_, bar): Row =>
        bar < 7 ? [48, 50] : [38, 40]
      )
    )
    // The fee at 40¢ is 7% of 40¢ × 60¢ = 1.68¢, and the contract wins 60¢.
    expect(trade(BUY, [cheaper], account)).toMatchObject({
      end: 510_000 + 600_000 - 16_800,
      trades: 1,
      skipped: 1,
    })
  })

  it("pays the price it finds: when that is worse than the limit, the money buys fewer", () => {
    // All of $100 goes in: 193 contracts at 50¢ cost $99.8775. On the way YES jumps towards 90¢,
    // and the order finds 51¢. With its fee a contract costs 52.7493¢ there, and $100 pay for 189.
    const jumping = barsFrom(
      Array.from({ length: 15 }, (_, bar): Row =>
        bar === 0 ? [48, 50] : [88, 90]
      )
    )
    const account = money({ kind: "percent", percent: 100 })
    // 189 at 51¢ cost $96.39 and a fee of $3.306177, which the balance rounds up to $3.3062.
    const fees = 3_306_200
    expect(trade(BUY, [jumping], account)).toMatchObject({
      end: 100 * DOLLAR + 189 * 490_000 - fees,
      lowest: 100 * DOLLAR - fees,
      fees,
      trades: 1,
      trimmed: 1,
    })
  })
})

describe("markets that are open at the same time", () => {
  const TEN = 10 * DOLLAR
  const eight = money({ kind: "dollars", dollars: 8 * DOLLAR }, { start: TEN })

  it("share the cash: what one of them holds is not there for the other", () => {
    const hour = [
      calm({ ticker: "TEST-B", result: "no" }),
      calm({ ticker: "TEST-A" }),
    ]
    // $8 buy 15 contracts ($7.7625). A comes first and gets them. $2.2374 are left, which buy 4 for B.
    expect(trade(BUY, hour, eight)).toMatchObject({
      end: TEN + 15 * WIN + 4 * LOSS,
      fees: 19 * FEE,
      trades: 2,
      trimmed: 1,
      skipped: 0,
    })
  })

  it("have all of it again once the others are over", () => {
    const later = calm({ ticker: "TEST-C", openTs: OPEN + DAY })
    const markets = [
      calm({ ticker: "TEST-A" }),
      calm({ ticker: "TEST-B", result: "no" }),
      later,
    ]
    expect(trade(BUY, markets, eight)).toMatchObject({
      end: TEN + 15 * WIN + 4 * LOSS + 15 * WIN,
      trades: 3,
      trimmed: 1,
    })
  })

  it("share it also when one opens while the other is held", () => {
    const markets = [
      calm({ ticker: "TEST-A" }),
      calm({ ticker: "TEST-B", openTs: OPEN + 5 * MINUTE, result: "no" }),
    ]
    expect(trade(BUY, markets, eight)).toMatchObject({
      end: TEN + 15 * WIN + 4 * LOSS,
      trades: 2,
      trimmed: 1,
    })
  })

  it("size by what the account is worth: its cash and what is open at what it cost", () => {
    const half = money({ kind: "percent", percent: 50 }, { start: TEN })
    const markets = [
      calm({ ticker: "TEST-A" }),
      calm({ ticker: "TEST-B", openTs: OPEN + 5 * MINUTE }),
    ]
    // A: half of $10 buys 9 contracts. $5.3425 are in cash then, and the account is worth $9.8425.
    // B: half of $9.8425 buys 9 again. Half of the cash alone would buy 5.
    expect(trade(BUY, markets, half)).toMatchObject({
      end: TEN + 18 * WIN,
      fees: 18 * FEE,
      trimmed: 0,
    })
  })

  it("set cash aside for an order that waits, before it fills", () => {
    const waits = ruleWith({
      order: { kind: "wait", offset: 0, cancelAfter: 600, cancelOnMove: null },
    })
    // Both bid 48¢ and pay no fee. $8 buy 16 contracts ($7.68). Nobody ever sells to A, but its
    // order holds the $7.68 all the same. $2.3198 are left for B, which buy 4, and those fill.
    const markets = [
      calm({ ticker: "TEST-A" }),
      barsFrom(
        Array.from({ length: 15 }, (_, bar): Row =>
          bar === 2 ? [48, 50, 47, 50] : [48, 50]
        ),
        { ticker: "TEST-B" }
      ),
    ]
    expect(trade(waits, markets, eight)).toMatchObject({
      end: TEN + 4 * 520_000,
      fees: 0,
      trades: 1,
      trimmed: 1,
    })
  })

  it("do not know how the others end", () => {
    const pair = (result: "yes" | "no"): MarketBars[] => [
      calm({ ticker: "TEST-A", result }),
      calm({ ticker: "TEST-B", openTs: OPEN + 5 * MINUTE }),
    ]
    const half = money({ kind: "percent", percent: 50 }, { start: TEN })
    const [won, lost] = [
      trade(BUY, pair("yes"), half),
      trade(BUY, pair("no"), half),
    ]
    // B bought while A was open. So it bought the same, however A ended.
    expect(won.fees).toBe(18 * FEE)
    expect(lost.fees).toBe(18 * FEE)
    expect(won.end - lost.end).toBe(9 * DOLLAR)
  })
})

describe("an account and the run it belongs to", () => {
  const markets = fairMarkets({ seed: 3, count: 600, bars: 15, stepMs: MINUTE })
  /** The same markets with odds of our own: the price, a few cents off. */
  const withOdds = markets.map((bars, i) => ({
    ...bars,
    odds: Uint16Array.from(bars.bid, (bid, bar) =>
      Math.min(9_900, Math.max(100, bid + 100 + ((i + bar) % 7) * 100))
    ),
  }))
  const busy = ruleWith({
    entry: { kind: "leader", pick: "leader" },
    exit: { after: 120 },
    maxEntries: 3,
  })
  const rich = { start: 1_000_000 * DOLLAR }

  it("does not change the numbers per contract", () => {
    const plain = runBacktest(input(busy, withOdds))
    for (const sizing of [
      { kind: "percent", percent: 10 },
      { kind: "contracts", contracts: 7 },
      // Sizing by the edge learns how far our own odds can be trusted. The rule itself never asks.
      { kind: "kelly", fraction: 0.5 },
    ] as const) {
      const { account, ...rest } = runBacktest(
        input(busy, withOdds, { account: money(sizing) })
      )
      expect(account).toBeDefined()
      expect(rest).toEqual(plain)
    }
  })

  it("makes the same trades as the run when it buys the rule's own size and never runs short", () => {
    // The sample rules look back a few seconds, so they get a price every five.
    const fine = fairMarkets({
      seed: 21,
      count: 300,
      bars: 180,
      stepMs: 5_000,
    })
    let [rules, trades] = [0, 0]
    for (const [rule, data] of [
      [busy, markets] as const,
      ...SAMPLE_RULES.map(({ rule }) => [rule, fine] as const),
    ]) {
      const { size } = rule
      // Some of them need other data: our own odds, or the hourly markets.
      if (size.kind !== "contracts" || backtestProblem(rule, data) !== null)
        continue
      const { all, account } = runBacktest(
        input(rule, data, { account: money(size, rich) })
      )
      expect(account).toMatchObject({
        end: rich.start + all.pnl,
        trades: all.trades,
        fees: all.fees,
        capped: 0,
        trimmed: 0,
        skipped: 0,
      })
      rules++
      trades += all.trades
    }
    expect(rules).toBeGreaterThanOrEqual(10)
    expect(trades).toBeGreaterThan(4_000)
  })

  it("gives every trade of a run, and the result is made of those", () => {
    const run = replayRun(input(busy, markets))
    const result = runBacktest(input(busy, markets))
    expect(run.markets).toHaveLength(600)
    expect(run.trades).toHaveLength(result.all.trades)
    expect(run.trades.length).toBeGreaterThan(200)
    expect(run.trades.slice(-200)).toEqual(result.trades)
    expect(run.trades.reduce((sum, { pnl }) => sum + pnl, 0)).toBe(
      result.all.pnl
    )
    expect(run.unfilled).toBe(result.unfilled)
    expect(run.ignored).toEqual(result.ignored)
    const ends = run.trades.map(({ exitTs }) => exitTs)
    expect(ends).toEqual(ends.toSorted((a, b) => a - b))
  })

  it("does not know what comes later", () => {
    const account = money({ kind: "percent", percent: 50 })
    const days = daily(10)
    const sixth = OPEN + 5 * DAY + 15 * MINUTE
    /** The line of the account up to the result of the sixth day, without that result. */
    const before = ({ curve }: AccountResult): AccountResult["curve"] =>
      curve.filter(({ ts }) => ts < sixth)
    const as = trade(BUY, days, account)
    // The start, each of five days, and the purchase of the sixth.
    expect(before(as).length).toBeGreaterThanOrEqual(7)

    // The sixth day loses where it won.
    const turned = days.map((bars, day): MarketBars =>
      day === 5 ? { ...bars, result: "no" } : bars
    )
    // From the seventh day on YES costs 60 cents where it cost 50.
    const dearer = days.map((bars, day): MarketBars =>
      day < 6
        ? bars
        : barsFrom(
            Array.from({ length: 15 }, (): Row => [58, 60]),
            { ticker: bars.ticker, openTs: bars.openTs, result: bars.result }
          )
    )
    for (const later of [turned, dearer]) {
      const other = trade(BUY, later, account)
      expect(before(other)).toEqual(before(as))
      expect(other.end).not.toBe(as.end)
    }
  })

  it("says in plain words why an account cannot trade", () => {
    const one = { kind: "contracts", contracts: 1 } as const
    expect(accountProblem(DEFAULT_ACCOUNT)).toBeNull()
    expect(accountProblem(money(one, { start: 0 }))).toBe(
      "The account has to start with some money."
    )
    expect(accountProblem(money(one, { start: 0.5 }))).toBe(
      "The account has to start with some money."
    )
    expect(accountProblem(money(one, { mostContracts: 0 }))).toBe(
      "The largest order has to be one contract or more."
    )
    for (const sizing of [
      { kind: "kelly", fraction: 0 },
      { kind: "percent", percent: Number.NaN },
      { kind: "dollars", dollars: -1 },
      { kind: "contracts", contracts: Infinity },
    ] as const)
      expect(accountProblem(money(sizing))).toBe(
        "The size of a trade has to be more than zero."
      )
    const bounds = (minTrade: number, maxTrade: number | null) =>
      accountProblem(money(one, { money: { sizing: one, minTrade, maxTrade } }))
    expect(bounds(-1, null)).toBe("The smallest trade has to be zero or more.")
    expect(bounds(0, 0)).toBe("The largest trade has to be more than zero.")
    expect(bounds(0, DOLLAR)).toBeNull()
  })

  it("refuses to size by the edge on data without odds of our own, and says what to do", () => {
    const words =
      "Sizing by the edge needs ktrader's own odds, and this data comes without them. Choose another size for the trades."
    expect(backtestProblem(BUY, [calm()], DEFAULT_ACCOUNT)).toBe(words)
    expect(() =>
      runBacktest(input(BUY, [calm()], { account: DEFAULT_ACCOUNT }))
    ).toThrow(words)
    expect(backtestProblem(BUY, [calm()])).toBeNull()
    expect(backtestProblem(BUY, [sixty()], DEFAULT_ACCOUNT)).toBeNull()
    expect(
      backtestProblem(BUY, [calm()], money({ kind: "percent", percent: 0 }))
    ).toBe("The size of a trade has to be more than zero.")
  })
})

describe("the months of an account", () => {
  it("say what it was worth when each began and ended", () => {
    // Sixty days from 28 December: 4 in December, 31 in January, 25 in February.
    const account = money({ kind: "contracts", contracts: 1 })
    const result = trade(BUY, daily(60), account)
    // December has days 0 to 3: two of them lose. January has 10 losers of 31, February 8 of 25.
    const december = 100 * DOLLAR + 2 * WIN + 2 * LOSS
    const january = december + 21 * WIN + 10 * LOSS
    const february = january + 17 * WIN + 8 * LOSS
    expect([december, january, february]).toEqual([
      99_930_000, 104_887_500, 108_950_000,
    ])
    expect(result.byMonth).toEqual([
      { month: "2026-12", start: 100 * DOLLAR, end: december, trades: 4 },
      { month: "2027-01", start: december, end: january, trades: 31 },
      { month: "2027-02", start: january, end: february, trades: 25 },
    ])
    expect(result).toMatchObject({
      end: february,
      days: 60,
      tradingDays: 60,
      trades: 60,
      fees: 60 * FEE,
      // The first day loses 51.75¢, and the fee of the second is gone before it wins.
      lowest: 100 * DOLLAR + LOSS - FEE,
      highest: february,
      worstFall: -LOSS + FEE,
      worstFallShare: (-LOSS + FEE) / (100 * DOLLAR),
    })
    // Sixty days are two months of thirty.
    expect(result.monthlyGrowth).toBeCloseTo(Math.sqrt(1.0895) - 1, 12)
  })

  it("count the days without a trade as well", () => {
    const account = money({ kind: "contracts", contracts: 1 })
    const apart = [
      calm({ ticker: "TEST-A" }),
      calm({ ticker: "TEST-B", openTs: OPEN + 9 * DAY }),
    ]
    expect(trade(BUY, apart, account)).toMatchObject({
      days: 10,
      tradingDays: 2,
      byMonth: [
        {
          month: "2026-12",
          start: 100 * DOLLAR,
          end: 100 * DOLLAR + WIN,
          trades: 1,
        },
        {
          month: "2027-01",
          start: 100 * DOLLAR + WIN,
          end: 100 * DOLLAR + 2 * WIN,
          trades: 1,
        },
      ],
    })
  })
})

describe("the path of an account", () => {
  const NOON = OPEN + 2 * 3_600_000
  /** Midnight in New York after the day of `OPEN`. */
  const MIDNIGHT = OPEN + 14 * 3_600_000

  it("finds the deepest fall in money and the deepest as a share, which need not be the same", () => {
    const moves = [100, -50, 350, -100].map((dollars, i) => ({
      ts: NOON + i * MINUTE,
      worth: dollars * DOLLAR,
    }))
    // 100, 200, 150, 500, 400: $50 down from $200 is a quarter, $100 down from $500 a fifth.
    expect(pathOf(100 * DOLLAR, moves, OPEN, NOON + DAY)).toMatchObject({
      end: 400 * DOLLAR,
      lowest: 100 * DOLLAR,
      highest: 500 * DOLLAR,
      worstFall: 100 * DOLLAR,
      worstFallShare: 0.25,
    })
  })

  it("gives a result that comes in at midnight to the day that just ended", () => {
    const moves = [
      { ts: MIDNIGHT, worth: 5 * DOLLAR },
      { ts: MIDNIGHT + 1, worth: 7 * DOLLAR },
      { ts: MIDNIGHT + 2 * DAY + MINUTE, worth: -2 * DOLLAR },
    ]
    // The run ends at midnight too, so its last day is the 31st. Nothing happened on the 30th.
    const { days } = pathOf(100 * DOLLAR, moves, OPEN, MIDNIGHT + 3 * DAY)
    expect(days).toEqual([
      { day: "2026-12-28", start: 100 * DOLLAR, end: 105 * DOLLAR },
      { day: "2026-12-29", start: 105 * DOLLAR, end: 112 * DOLLAR },
      { day: "2026-12-30", start: 112 * DOLLAR, end: 112 * DOLLAR },
      { day: "2026-12-31", start: 112 * DOLLAR, end: 110 * DOLLAR },
    ])
  })

  it("lasts from the first market to the last, with days of 23 and 25 hours", () => {
    // New York puts its clocks forward on 14 March 2027 and back on 7 November 2027.
    const spring = pathOf(
      DOLLAR,
      [],
      Date.UTC(2027, 2, 13, 17),
      Date.UTC(2027, 2, 15, 17)
    )
    expect(spring.days.map(({ day }) => day)).toEqual([
      "2027-03-13",
      "2027-03-14",
      "2027-03-15",
    ])
    const fall = pathOf(
      DOLLAR,
      [],
      Date.UTC(2027, 10, 6, 17),
      Date.UTC(2027, 10, 8, 17)
    )
    expect(fall.days.map(({ day }) => day)).toEqual([
      "2027-11-06",
      "2027-11-07",
      "2027-11-08",
    ])
    // A run that ends at midnight does not reach into the next day.
    expect(pathOf(DOLLAR, [], OPEN, MIDNIGHT).days).toHaveLength(1)
    expect(pathOf(DOLLAR, [], OPEN, MIDNIGHT + 1).days).toHaveLength(2)
  })

  it("draws a line of a few hundred points that begins at the start and ends at the end", () => {
    const moves = Array.from({ length: 10_000 }, (_, i) => ({
      ts: OPEN + (i + 1) * MINUTE,
      worth: i % 2 === 0 ? 3 : -1,
    }))
    const to = OPEN + 20_000 * MINUTE
    const { curve, end } = pathOf(DOLLAR, moves, OPEN, to)
    expect(end).toBe(DOLLAR + 10_000)
    expect(curve[0]).toEqual({ ts: OPEN, worth: DOLLAR })
    expect(curve.at(-1)).toEqual({ ts: to, worth: end })
    // A point stands for 50 minutes. The moves of minutes 1 to 10,000 are in 201 of those, and each end has a point.
    expect(curve).toHaveLength(203)
    const times = curve.map(({ ts }) => ts)
    expect(times).toEqual(times.toSorted((a, b) => a - b))
    // Each point is the last move of its 50 minutes. After 49 moves, 25 of them up 3 and 24 down 1, that is 51 more.
    expect(curve[1]).toEqual({ ts: OPEN + 49 * MINUTE, worth: DOLLAR + 51 })
    // And after 99 moves, 50 of them up and 49 down, it is 101 more.
    expect(curve[2]).toEqual({ ts: OPEN + 99 * MINUTE, worth: DOLLAR + 101 })
  })

  it("has no days when there was no market", () => {
    expect(pathOf(DOLLAR, [], Infinity, -Infinity)).toEqual({
      end: DOLLAR,
      lowest: DOLLAR,
      highest: DOLLAR,
      worstFall: 0,
      worstFallShare: 0,
      days: [],
      curve: [],
    })
  })
})

describe("growth in a month", () => {
  it("is what thirty days make when every day grows alike", () => {
    expect(monthlyGrowth(100, 121, 60)).toBeCloseTo(0.1, 12)
    expect(monthlyGrowth(100, 110, 30)).toBeCloseTo(0.1, 12)
    expect(monthlyGrowth(100, 81, 60)).toBeCloseTo(-0.1, 12)
  })

  it("is the loss of everything for an empty account", () => {
    expect(monthlyGrowth(100, 0, 45)).toBe(-1)
  })
})

describe("drawing the days again", () => {
  /** Says these numbers one after the other, and begins again after the last. */
  const saying = (...numbers: number[]): Random => {
    let said = 0
    const uniform = (): number => numbers[said++ % numbers.length] ?? 0.5
    return { uniform, normal: uniform, poisson: () => 0 }
  }

  it("takes seven days in a row, and the first day comes after the last", () => {
    // Of ten days the sixth is drawn, and then the third.
    expect(drawDays(10, saying(0.55, 0.25))).toEqual([
      5, 6, 7, 8, 9, 0, 1, 2, 3, 4,
    ])
    expect(drawDays(16, saying(0.99, 0.5))).toEqual([
      15, 0, 1, 2, 3, 4, 5, 8, 9, 10, 11, 12, 13, 14, 15, 0,
    ])
    expect(drawDays(3, saying(0.4))).toEqual([1, 2, 0])
  })

  it("ends where the account did when every day grew alike", () => {
    const growth = Array.from({ length: 30 }, () => 1.01)
    const end = Math.round(100 * DOLLAR * 1.01 ** 30)
    expect(rangeOf(100 * DOLLAR, growth, createRandom(1))).toEqual({
      paths: PATHS,
      low: end,
      middle: end,
      high: end,
      profitable: 1,
    })
  })

  it("multiplies the growth of the days it draws", () => {
    // Seven days are always all drawn once, whichever comes first: twice as much and half as much is the start.
    const week = [2, 0.5, 1, 1, 1, 1, 1]
    expect(rangeOf(DOLLAR, week, createRandom(5))).toEqual({
      paths: PATHS,
      low: DOLLAR,
      middle: DOLLAR,
      high: DOLLAR,
      profitable: 0,
    })
  })

  it("gives the worst twentieth, the middle and the best twentieth of the paths", () => {
    // Eight days, and the first one doubles the account. A week in a row misses it one time in
    // eight, and the eighth day drawn is that day one time in eight. So about 11% of the paths
    // end at the start, 78% at twice the start and 11% at four times the start.
    const growth = [2, 1, 1, 1, 1, 1, 1, 1]
    const range = rangeOf(DOLLAR, growth, createRandom(9))
    expect(range).toMatchObject({
      paths: 2_000,
      low: DOLLAR,
      middle: 2 * DOLLAR,
      high: 4 * DOLLAR,
    })
    expect(range.profitable).toBeGreaterThan(0.86)
    expect(range.profitable).toBeLessThan(0.92)
  })

  it("is the same for the same seed and another for another seed", () => {
    const account = money({ kind: "percent", percent: 20 })
    const days = daily(60)
    const first = trade(BUY, days, account, { seed: 7 })
    const again = trade(BUY, days, account, { seed: 7 })
    const other = trade(BUY, days, account, { seed: 8 })
    expect(first.range).not.toBeNull()
    expect(again.range).toEqual(first.range)
    expect(other.range).not.toEqual(first.range)
    // Without a seed the run uses the same one every time.
    const [plain, same] = [trade(BUY, days, account), trade(BUY, days, account)]
    expect(plain.range).toEqual(same.range)
    // Nothing else depends on the seed.
    expect({ ...other, range: null }).toEqual({ ...first, range: null })

    const { low, middle, high, profitable, paths } = first.range ?? {
      low: 0,
      middle: 0,
      high: 0,
      profitable: -1,
      paths: 0,
    }
    expect(paths).toBe(2_000)
    expect(low).toBeLessThan(middle)
    expect(middle).toBeLessThan(high)
    expect(profitable).toBeGreaterThan(0)
    expect(profitable).toBeLessThanOrEqual(1)
  })

  it("is left out while fewer than twenty days traded", () => {
    const account = money({ kind: "contracts", contracts: 1 })
    expect(trade(BUY, daily(19), account).range).toBeNull()
    expect(trade(BUY, daily(20), account).range).not.toBeNull()
  })
})
