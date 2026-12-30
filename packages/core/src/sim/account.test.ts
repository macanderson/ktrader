import { describe, expect, it } from "vitest"

import { DEFAULT_ACCOUNT, USUAL_OFFER } from "../account"
import type { AccountResult, AccountSettings } from "../account"
import type { MarketBars } from "../backtest"
import { DEFAULT_EDGE } from "../edge-track"
import type { EdgeFollowing } from "../edge-track"
import { createRandom } from "../math/random"
import type { Random } from "../math/random"
import { DEFAULT_MONEY, moneySizer, PAPER_LIMITS, stakeOf } from "../money"
import type { MoneySizing } from "../money"
import type { Position } from "../orders"
import { flatPosition, openAccount, STANDARD_FEES } from "../risk/account"
import { fitOrder } from "../risk/fit"
import { BOT_REACTION } from "../rule"
import type { Rule } from "../rule"
import { EVERY_MINUTE } from "../rules/learned-odds"
import { SAMPLE_RULES } from "../testing/sample-rules"
import { CONTRACT, DOLLAR, PRICE_ONE } from "../units"
import {
  accountProblem,
  dayBook,
  drawDays,
  monthlyGrowth,
  pathOf,
  PATHS,
  rangeOf,
  runAccount,
} from "./account"
import type { DayOutcome, Sized } from "./account"
import { backtestProblem, replayRun, runBacktest } from "./backtest"
import type { BacktestInput } from "./backtest"
import { scaleFor, sizeAt } from "./order-scaling"
import type { Scaling } from "./order-scaling"
import type { Fit } from "./replay"
import {
  barsFrom,
  fairMarkets,
  OPEN,
  orderWith,
  ruleWith,
  viewWith,
} from "./testing"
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
/**
 * What this many contracts cost at 50¢ with their fee, when it is no whole number of
 * them: 51.75¢ each, and the balance is rounded down to a hundredth of a cent.
 */
const paid = (contracts: number): number =>
  Math.ceil(contracts * 5_175 - 1e-6) * 100
const feeOf = (contracts: number): number =>
  paid(contracts) - Math.round((contracts * DOLLAR) / 2)
const won = (contracts: number): number =>
  Math.round(contracts * DOLLAR) - paid(contracts)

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
      // The settings as the run used them: what the best price offers is filled in, and how a stake would follow the edge.
      settings: {
        ...account,
        money: { ...account.money, edge: DEFAULT_EDGE },
        usualOffer: USUAL_OFFER,
      },
      end: 100 * DOLLAR + 3 * WIN,
      // The fee is gone the moment the contracts are bought. They count at what they cost until the result.
      lowest: 100 * DOLLAR - 3 * FEE,
      highest: 100 * DOLLAR + 3 * WIN,
      worstFall: 3 * FEE,
      worstFallShare: (3 * FEE) / (100 * DOLLAR),
      days: 1,
      tradingDays: 1,
      trades: 1,
      orders: 1,
      capped: 0,
      trimmed: 0,
      skipped: 0,
      unstaked: 0,
      beyondOffer: 0,
      missed: 0,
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
      kScores: null,
    })
  })

  it("puts the same money into every trade", () => {
    // $10 buys 19.32 contracts at 51.75¢: they cost $9.9981, and 19.33 would cost $10.0033.
    const account = money({ kind: "dollars", dollars: 10 * DOLLAR })
    expect(paid(19.32)).toBe(9_998_100)
    expect(trade(BUY, [calm()], account)).toMatchObject({
      end: 100 * DOLLAR + won(19.32),
      fees: feeOf(19.32),
      trades: 1,
    })
  })

  it("puts a share of what it is worth into every trade, so the stakes follow the account", () => {
    const account = money({ kind: "percent", percent: 50 })
    // Day 1: half of $100 buys 96.61 contracts ($49.995675, which takes $49.9957). They lose: $50.0043 is left.
    const first = 100 * DOLLAR - paid(96.61)
    expect(first).toBe(50_004_300)
    // Day 2: half of $50.0043 buys 48.31 for $25.0005. They win $23.3095: $73.3138.
    const second = first + won(48.31)
    expect(second).toBe(73_313_800)
    // Day 3: half of $73.3138 buys 70.83 for $36.6546. They win $34.1754: $107.4892.
    const third = second + won(70.83)
    expect(third).toBe(107_489_200)

    const result = trade(BUY, daily(3), account)
    // The lowest point is on the second day: the fee of its 48.31 contracts, 84.55¢, is gone before they win.
    const lowest = first - feeOf(48.31)
    expect(lowest).toBe(49_158_800)
    expect(result).toMatchObject({
      end: third,
      lowest,
      highest: third,
      worstFall: 100 * DOLLAR - lowest,
      worstFallShare: 0.508412,
      days: 3,
      tradingDays: 3,
      trades: 3,
      fees: feeOf(96.61) + feeOf(48.31) + feeOf(70.83),
      capped: 0,
      trimmed: 0,
      skipped: 0,
    })
    // Had every one of the three days grown alike, thirty of them make ten times that growth.
    expect(result.monthlyGrowth).toBeCloseTo(1.074892 ** 10 - 1, 12)
    // The line steps down by the fee at each purchase and to the new worth at each result.
    expect(result.curve.map(({ worth }) => worth)).toEqual([
      100 * DOLLAR,
      100 * DOLLAR - feeOf(96.61),
      first,
      first - feeOf(48.31),
      second,
      second - feeOf(70.83),
      third,
    ])
  })

  it("sizes by the edge: half of the Kelly stake", () => {
    // Odds of 60% against a cost of 51.75¢: the edge is 8.25¢ of the 48.25¢ that can be won, 17.1%.
    // Half of that share of $100 is $8.549222, which buys 16.52 contracts for $8.5491.
    const account = money({ kind: "kelly", fraction: 0.5 })
    expect(Math.floor((825 / 4_825 / 2) * 100_000_000)).toBe(8_549_222)
    expect(trade(BY_ODDS, [sixty()], account)).toMatchObject({
      end: 100 * DOLLAR + won(16.52),
      fees: feeOf(16.52),
      trades: 1,
      skipped: 0,
    })
  })

  it("takes what is held off the Kelly stake, so a rule that buys in turns does not bet it again", () => {
    const account = money({ kind: "kelly", fraction: 0.5 })
    // Minute 1: 16.52 contracts, as above. They cost $8.26, and the account is worth $99.7109 after their fee.
    // Minute 2: the stake is 8.549% of $99.7109 = $8.5245. $8.26 is held, and the other 26.45¢ buy 0.51 more.
    // Minute 3: the stake is $8.5237, and $8.515 is held. The other 0.87¢ buy one more hundredth.
    // Minute 4: $8.5237 and $8.52: 0.37¢ buy nothing. That is no trade left out.
    expect(trade(EVERY_TURN, [sixty()], account)).toMatchObject({
      end: 100 * DOLLAR + won(16.52) + won(0.51) + won(0.01),
      fees: feeOf(16.52) + feeOf(0.51) + feeOf(0.01),
      trades: 1,
      skipped: 0,
      trimmed: 0,
    })
  })

  describe("whose stake follows the edge that its trades brought in", () => {
    /** Half of the Kelly stake. The tests count as ten orders and no trade fades, unless told otherwise. */
    const following = (
      changes: Partial<EdgeFollowing> = {},
      account: Partial<AccountSettings> = {}
    ): AccountSettings =>
      money(
        { kind: "kelly", fraction: 0.5 },
        {
          money: {
            sizing: { kind: "kelly", fraction: 0.5 },
            minTrade: 0,
            maxTrade: null,
            edge: {
              follows: true,
              priorOrders: 10,
              halfLifeDays: 0,
              ...changes,
            },
          },
          ...account,
        }
      )
    /** One market a day with our odds at 60%, and these results. */
    const days = (...results: ("yes" | "no")[]): MarketBars[] =>
      results.map((result, day) =>
        sixty({ ticker: `TEST-${day}`, openTs: OPEN + day * DAY, result })
      )
    /** What the rule expects of a contract that costs 51.75¢ and that our odds put at 60%. */
    const EXPECTED = 82_500

    it("sizes every trade by the share that arrived until then", () => {
      // Ten orders of the tests stand for an edge of 82.5¢ that arrived. A trade that wins makes 48.25¢ a contract.
      // Day 1: 8.549% of $100 buy 16.52 contracts, as without any trade. They lose 51.75¢ each.
      // Day 2: (82.5 - 51.75) / (82.5 + 8.25) = 33.9% of 8.549% of $91.45 are $2.649: 5.11 contracts, and they win.
      // Day 3: (82.5 - 3.5) / (82.5 + 16.5) = 79.8% of 8.549% of $93.92 are $6.407: 12.38 contracts, and they win.
      // Day 4: more than the whole edge has arrived, and more than the whole stake is never bet: 16.50 contracts, and they lose.
      const result = trade(BY_ODDS, days("no", "yes", "yes", "no"), following())
      const made = won(5.11) + won(12.38) - paid(16.52) - paid(16.5)
      expect(result.end).toBe(100 * DOLLAR + made)
      expect(result.end).toBe(91_350_900)
      const { lowest = NaN, reading } = result.edge ?? {}
      expect(lowest).toBeCloseTo((82.5 - 51.75) / (82.5 + 8.25), 9)
      expect(reading).toMatchObject({
        orders: 4,
        expected: Math.round(50.51 * EXPECTED),
        // 17.49 won and 33.02 lost. The account paid 0.0175¢ more, because the balance is rounded down.
        made: 17.49 * WIN + 33.02 * LOSS,
      })
      expect(made).toBe(17.49 * WIN + 33.02 * LOSS - 175)
      expect(reading?.contracts).toBeCloseTo(50.51, 9)
      expect(reading?.measured).toBeCloseTo((82.5 - 7) / (82.5 + 33), 9)
      expect(reading?.share).toBe(reading?.measured)
    })

    it("lets a trade count less as the days go by", () => {
      // With a half-life of a day the loss counts for 50.4% by the full hour before the next trade, a quarter
      // of an hour less than a day later. The share is 65.1% then, and buys 9.83 contracts instead of 5.11.
      const account = following({ halfLifeDays: 1 })
      expect(trade(BY_ODDS, days("no", "yes"), account).end).toBe(
        100 * DOLLAR - paid(16.52) + won(9.83)
      )
    })

    it("knows a result once the market is over, and not before", () => {
      // Without the tests a single loss says that nothing of the edge arrives, and then a signal buys a hundredth of a contract.
      const account = following({ priorOrders: 0 })
      const [first, second, third] = [0, 0, 15].map((after, i) =>
        sixty({
          ticker: `TEST-${i}`,
          openTs: OPEN + after * MINUTE,
          result: i < 2 ? "no" : "yes",
        })
      ) as [MarketBars, MarketBars, MarketBars]
      // The second one buys while the first is open: 16.52 contracts as well. The third one opens when both are over.
      expect(trade(BY_ODDS, [first, second, third], account)).toMatchObject({
        end: 100 * DOLLAR - 2 * paid(16.52) + won(0.01),
        edge: { lowest: 0 },
      })
    })

    it("measures all that a market bought, on both sides, against all that it made", () => {
      const odds = new Uint16Array(15).fill(2_500)
      odds[0] = 6_000
      const turning = calm({ odds, result: "no" })
      const twice = { ...EVERY_TURN, maxEntries: 2 }
      // Minute 1: 16.52 YES at an edge of 8.25¢, with a fee of 28.91¢. Minute 2: NO costs 52¢ and a fee of
      // 1.7472¢, and our odds put it at 75%, so its edge is 21.2528¢. Half of the Kelly stake on $99.71 is
      // $22.908 and buys 42.62 of them, with a fee of 74.47¢. 16.52 set off what is held, and 26.10 are held to
      // the result. So the 16.52 YES are sold for 2¢ less than they cost, and the 26.10 NO win 48¢ each.
      const result = trade(twice, [turning], following())
      const made = 26.1 * 480_000 - 16.52 * 20_000 - 289_100 - 744_700
      expect(made).toBeCloseTo(11_163_800, 3)
      expect(result.end).toBe(111_163_800)
      expect(result.edge?.reading).toMatchObject({
        orders: 2,
        contracts: 59.14,
        // 16.52 times 8.25¢ and 42.62 times 21.2528¢.
        expected: 1_362_900 + 9_057_943,
        // The fee of the NO is 74.4657¢ before rounding.
        made: 11_163_843,
      })
    })

    it("counts a signal that the cash could not pay for as one contract, so that the measure goes on", () => {
      // Half a cent does not pay for a hundredth of a contract: that takes 0.5175¢ and a hundredth of a cent for rounding.
      const poor = following({}, { start: 5_000 })
      // Every turn is a signal of its own.
      expect(trade(EVERY_TURN, [sixty()], poor)).toMatchObject({
        trades: 0,
        skipped: 13,
        edge: {
          reading: {
            orders: 13,
            contracts: 13,
            expected: 13 * EXPECTED,
            made: 13 * WIN,
          },
        },
      })
      // One that bids first has as many, at the same price.
      const bidsFirst: Rule = {
        ...EVERY_TURN,
        order: { kind: "take", maxSlippage: 0, bidFirst: 5 },
      }
      expect(trade(bidsFirst, [sixty()], poor)).toMatchObject({
        trades: 0,
        skipped: 13,
        edge: trade(EVERY_TURN, [sixty()], poor).edge,
      })
      // A rule that asks again at every look has one signal.
      expect(
        trade(BY_ODDS, [sixty({ result: "no" })], poor).edge?.reading
      ).toMatchObject({ orders: 1, expected: EXPECTED, made: LOSS })
      // And none beside its order, when it can buy in the end: a hundredth at 40¢ takes 0.42¢ of the balance,
      // and its edge is a hundredth of 60 less 41.68¢.
      const cheaper = barsFrom(
        Array.from({ length: 15 }, (_, bar): Row =>
          bar < 7 ? [48, 50] : [38, 40]
        ),
        { odds: new Uint16Array(15).fill(6_000) }
      )
      expect(trade(BY_ODDS, [cheaper], poor)).toMatchObject({
        end: 5_000 + 5_800,
        trades: 1,
        edge: {
          reading: {
            orders: 1,
            contracts: 0.01,
            expected: 1_832,
            // It costs 0.4168¢ before rounding.
            made: 5_832,
          },
        },
      })
    })

    it("does so unless its owner turns it off, with the start values of the bot", () => {
      const sizing = { kind: "kelly", fraction: 0.5 } as const
      const unsaid = trade(BY_ODDS, days("no", "yes"), money(sizing))
      expect(unsaid.settings.money.edge).toEqual(DEFAULT_EDGE)
      expect(unsaid.edge?.reading.orders).toBeCloseTo(2, 1)
      expect(unsaid).toEqual(
        trade(BY_ODDS, days("no", "yes"), following(DEFAULT_EDGE))
      )
      const off = following({ follows: false })
      const full = trade(BY_ODDS, days("no", "yes"), off)
      // 8.549% of $91.45 buy 15.10 contracts.
      expect(full.end).toBe(100 * DOLLAR - paid(16.52) + won(15.1))
      expect(full).not.toHaveProperty("edge")
    })

    it("leaves every other size as its owner typed it", () => {
      const sizing = { kind: "contracts", contracts: 3 } as const
      const account = following()
      const result = trade(BY_ODDS, days("no", "yes"), {
        ...account,
        money: { ...account.money, sizing },
      })
      expect(result.end).toBe(100 * DOLLAR + 3 * LOSS + 3 * WIN)
      expect(result).not.toHaveProperty("edge")
    })
  })

  it("raises a small stake to the smallest trade and cuts a large one to the largest", () => {
    const small = { kind: "dollars", dollars: 300_000 } as const
    // 30¢ buy 0.57 of a contract. Raised to $2 they buy 3.87: 3.86 cost $1.99755, too little.
    const raised = money(small, {
      money: { sizing: small, minTrade: 2 * DOLLAR, maxTrade: null },
    })
    expect(trade(BUY, [calm()], raised)).toMatchObject({ fees: feeOf(3.87) })

    const large = { kind: "percent", percent: 50 } as const
    // Half of $100 would buy 96.61. Cut to $5 it buys 9.66, for $4.9991.
    const cut = money(large, {
      money: { sizing: large, minTrade: 0, maxTrade: 5 * DOLLAR },
    })
    expect(trade(BUY, [calm()], cut)).toMatchObject({ fees: feeOf(9.66) })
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

  it("bounds an order only where the dollars that it pays out can no longer be counted", () => {
    const start = 1_000_000_000 * DOLLAR
    const account = money({ kind: "percent", percent: 100 }, { start })
    // All of a billion dollars, less the cent for rounding, buy 1,932,367,149.73 contracts at 50¢.
    // They cost $966,183,574.865 and a fee of $33,816,425.1203, up to the next hundredth of a cent.
    expect(trade(BUY, [calm()], account)).toMatchObject({
      end: start + 932_367_149_744_700,
      fees: 33_816_425_120_300,
      capped: 0,
      trimmed: 0,
    })
    // At a cent they would buy ten times what can be counted, which is 9,007,199,254.74 contracts.
    // Those cost $90,071,992.5474 and a fee of $6,241,989.0836.
    const cheap = barsFrom(
      Array.from({ length: 15 }, (): Row => [0.5, 1]),
      { result: "no" }
    )
    const atAnyPrice = ruleWith({ filters: { price: { min: 1, max: 99 } } })
    expect(trade(atAnyPrice, [cheap], account)).toMatchObject({
      end: start - 96_313_981_631_000,
      fees: 6_241_989_083_600,
      // Nobody set a largest order, so none was cut to it.
      capped: 0,
      trimmed: 0,
    })
  })

  it("takes a part of a contract for the largest order", () => {
    // 0.29 times 100 is a little less than 29 to a computer. The order still buys all of the 29 hundredths.
    const account = money(
      { kind: "contracts", contracts: 3 },
      { mostContracts: 0.29 }
    )
    expect(trade(BUY, [calm()], account)).toMatchObject({
      end: 100 * DOLLAR + won(0.29),
      trades: 1,
      capped: 1,
    })
  })

  it("never pays more than the cash at hand, and counts the trades it made smaller", () => {
    // $5 pay for 9.64 contracts at 51.75¢ and the cent that is kept for rounding, not for the 20 that were asked for.
    const account = money(
      { kind: "contracts", contracts: 20 },
      { start: 5 * DOLLAR }
    )
    expect(paid(9.64)).toBe(4_988_700)
    expect(trade(BUY, [calm()], account)).toMatchObject({
      end: 5 * DOLLAR + won(9.64),
      fees: feeOf(9.64),
      trades: 1,
      capped: 0,
      trimmed: 1,
      skipped: 0,
    })
    // An order for less than a contract keeps a hundredth of a cent for each hundredth of a contract.
    // 50¢ pay for 0.94 (48.645¢ and 0.94¢), and not for 0.95 (49.1625¢ and 0.95¢).
    const half = money({ kind: "contracts", contracts: 1 }, { start: 500_000 })
    expect(trade(BUY, [calm()], half)).toMatchObject({
      end: 500_000 + won(0.94),
      trimmed: 1,
      skipped: 0,
    })
  })

  it("does not call an order cut that only made room for rounding, as the bot does not", () => {
    // $100 buy 193.23 contracts at 51.75¢. With a cent kept for rounding they pay for 193.21.
    const account = money({ kind: "percent", percent: 100 })
    expect(trade(BUY, [calm()], account)).toMatchObject({
      end: 100 * DOLLAR + won(193.21),
      trades: 1,
      trimmed: 0,
    })
  })

  it("leaves a trade out when the cash does not pay for a hundredth of a contract", () => {
    // A hundredth costs 0.5175¢, and a hundredth of a cent is kept for rounding.
    const account = money({ kind: "contracts", contracts: 1 }, { start: 5_200 })
    const result = trade(BUY, daily(2), account)
    // The rule looks fourteen times in each market. That is one trade left out in each.
    expect(result).toMatchObject({
      end: 5_200,
      lowest: 5_200,
      highest: 5_200,
      worstFall: 0,
      worstFallShare: 0,
      trades: 0,
      tradingDays: 0,
      skipped: 2,
      fees: 0,
      monthlyGrowth: 0,
    })
    expect(result.curve).toEqual([
      { ts: OPEN, worth: 5_200 },
      { ts: OPEN + DAY + 15 * MINUTE, worth: 5_200 },
    ])
  })

  it("leaves a trade out when the sum for a trade does not buy a hundredth of a contract", () => {
    // That is the owner's number, and not the cash: it is counted by itself.
    const account = money({ kind: "dollars", dollars: 5_000 })
    expect(trade(BUY, daily(2), account)).toMatchObject({
      end: 100 * DOLLAR,
      trades: 0,
      skipped: 0,
      unstaked: 2,
    })
  })

  it("leaves a trade out when the odds do not beat the price, with a stake by the edge", () => {
    // Our odds say 50%, and a contract costs 51.75¢: the Kelly stake is nothing.
    const even = calm({ odds: new Uint16Array(15).fill(5_000) })
    const account = money({ kind: "kelly", fraction: 0.5 })
    expect(trade(BUY, [even], account)).toMatchObject({
      end: 100 * DOLLAR,
      trades: 0,
      skipped: 0,
      unstaked: 1,
    })
  })

  it("buys a hundredth of a contract when the stake is too small for one, as the bot does", () => {
    // One percent of 40¢ is 0.4¢, and a hundredth of a contract costs 0.5175¢: 0.52¢ of the balance.
    const account = money({ kind: "percent", percent: 1 }, { start: 400_000 })
    expect(won(0.01)).toBe(4_800)
    expect(trade(BUY, [calm()], account)).toMatchObject({
      end: 400_000 + won(0.01),
      trades: 1,
      skipped: 0,
      unstaked: 0,
    })
  })

  it("counts every turn that it leaves out of a rule that buys in turns", () => {
    const account = money({ kind: "contracts", contracts: 1 }, { start: 5_000 })
    // Thirteen turns, and half a cent pays for none of them.
    expect(trade(EVERY_TURN, [sixty()], account)).toMatchObject({
      end: 5_000,
      trades: 0,
      orders: 0,
      skipped: 13,
    })
  })

  describe("whose turns bid first", () => {
    /** Buys in every minute, up to 10 cents above the price it saw. */
    const AT_ONCE: Rule = {
      ...EVERY_TURN,
      order: { kind: "take", maxSlippage: 10 },
    }
    /** The same, and it waits at the best bid for five seconds first. */
    const BID_FIRST: Rule = {
      ...AT_ONCE,
      order: { kind: "take", maxSlippage: 10, bidFirst: 5 },
    }
    const once = { ...BID_FIRST, maxEntries: 1 }
    /** 48 to 50 cents in bars of a second, with our odds at 60%, and a trade at 47 cents in the third second after each of these minutes. */
    const dips = (...after: number[]): MarketBars =>
      barsFrom(
        Array.from({ length: 900 }, (_, bar): Row =>
          after.some((minute) => bar === minute * 60 + 2)
            ? [48, 50, 47, 50]
            : [48, 50]
        ),
        { stepMs: 1_000, odds: new Uint16Array(900).fill(6_000) }
      )

    it.each<[string, AccountSettings]>([
      ["a fixed size", money({ kind: "contracts", contracts: 3 })],
      ["a share of the account", money({ kind: "percent", percent: 5 })],
      ["a stake by the edge", money({ kind: "kelly", fraction: 0.5 })],
      [
        "less cash than its stakes cost",
        money({ kind: "contracts", contracts: 30 }),
      ],
      [
        "a largest order",
        money({ kind: "percent", percent: 10 }, { mostContracts: 4 }),
      ],
      [
        "money for a part of a contract",
        money({ kind: "contracts", contracts: 1 }, { start: 400_000 }),
      ],
      [
        "no money for a hundredth of a contract",
        money({ kind: "contracts", contracts: 1 }, { start: 5_000 }),
      ],
    ])(
      "make of it on bars of a minute what the same turns make without the bid, with %s",
      (_what, account) => {
        const markets = Array.from({ length: 24 }, (_, day) =>
          sixty({
            ticker: `TEST-${day}`,
            openTs: OPEN + day * DAY,
            result: day % 3 === 0 ? "no" : "yes",
          })
        )
        const { curve, ...plain } = trade(AT_ONCE, markets, account)
        const { curve: later, ...bids } = trade(BID_FIRST, markets, account)
        // The range as well: the second order of a turn grows with the account just like the first.
        expect(bids).toEqual(plain)
        expect(later.map(({ worth }) => worth)).toEqual(
          curve.map(({ worth }) => worth)
        )
      }
    )

    it("pay the price of the bid, and no fee, when it fills", () => {
      const account = money({ kind: "contracts", contracts: 3 })
      // Three contracts at 48¢ that win 52¢ each.
      expect(trade(once, [dips(1)], account)).toMatchObject({
        end: 100 * DOLLAR + 3 * 520_000,
        lowest: 100 * DOLLAR,
        trades: 1,
        fees: 0,
      })
    })

    it("buy with what the bid left when the cash cut it", () => {
      // The check counts a bid of 48¢ with a fee of 1.7472¢, so $10 let 20.08 of the thirty contracts go out.
      // They fill without a fee, for $9.6384. The other order may pay 60¢, where a contract costs 61.68¢:
      // the 36.16¢ that are left let 0.57 more go out, and they are bought at 50¢. The cash cut both orders.
      const account = money(
        { kind: "contracts", contracts: 30 },
        { start: 10 * DOLLAR }
      )
      expect(trade(once, [dips(1)], account)).toMatchObject({
        end: 10 * DOLLAR + 10_441_600 + won(0.57),
        fees: feeOf(0.57),
        trades: 1,
        trimmed: 2,
        skipped: 0,
      })
    })

    it("count as one trade that the cash cut when their bid filled and nothing is left for the rest", () => {
      // 0.51¢ pay for a bid of a hundredth of a contract: 0.4975¢ and 0.01¢ for rounding.
      // It fills for 0.48¢ and wins 0.52¢. The 0.03¢ that are left buy nothing.
      const account = money(
        { kind: "contracts", contracts: 30 },
        { start: 5_100 }
      )
      expect(trade(once, [dips(1)], account)).toMatchObject({
        end: 5_100 + 5_200,
        trades: 1,
        trimmed: 1,
        skipped: 0,
      })
    })

    it("buy the rest at once when the largest order cut their bid", () => {
      const account = money(
        { kind: "contracts", contracts: 5 },
        { mostContracts: 3 }
      )
      // Three at 48¢ without a fee, and the other two at 50¢ with a fee of 1.75¢ each.
      expect(trade(once, [dips(1)], account)).toMatchObject({
        end: 100 * DOLLAR + 3 * 520_000 + 2 * WIN,
        trades: 1,
        capped: 1,
        fees: 2 * FEE,
      })
    })

    it("are left out once when the cash pays for neither of their orders", () => {
      const account = money(
        { kind: "contracts", contracts: 1 },
        { start: 5_000 }
      )
      // Bars of a second, so that the rule is asked again while its turn still has time for the second order.
      expect(trade(BID_FIRST, [dips()], account)).toMatchObject({
        end: 5_000,
        trades: 0,
        skipped: 13,
      })
    })
  })

  it("gets in later when the money is there by then", () => {
    const account = money(
      { kind: "contracts", contracts: 0.01 },
      { start: 5_200 }
    )
    // 0.52¢ do not pay for a hundredth at 50¢: 0.5175¢ and 0.01¢ for rounding. From the eighth minute on YES costs 40¢.
    const cheaper = barsFrom(
      Array.from({ length: 15 }, (_, bar): Row =>
        bar < 7 ? [48, 50] : [38, 40]
      )
    )
    // The fee at 40¢ is 7% of 40¢ × 60¢ = 1.68¢ a contract, so a hundredth takes 0.42¢ of the balance and wins 0.58¢.
    expect(trade(BUY, [cheaper], account)).toMatchObject({
      end: 5_200 + 5_800,
      trades: 1,
      skipped: 1,
    })
  })

  /** Fifteen minutes in bars of a second. YES costs 48 to 50 cents in the first one, and then what is given. */
  const secondsOf = (then: (bar: number) => Row): MarketBars =>
    barsFrom(
      Array.from({ length: 900 }, (_, bar): Row =>
        bar === 0 ? [48, 50] : then(bar)
      ),
      { stepMs: 1_000 }
    )
  /**
   * Calm for a second, then YES jumps to 88 to 90 cents. The bars show what an order
   * finds a second after the rule decided: 90 cents.
   */
  const jumping = secondsOf(() => [88, 90])
  /** The same, and after one second up there YES costs 8 to 10 cents. */
  const back = secondsOf((bar) => (bar === 1 ? [88, 90] : [8, 10]))
  /**
   * The jump in bars of a minute. The bar that shows it ends after an order is priced,
   * so the order meets the 50 cents that the rule saw.
   */
  const drifting = barsFrom(
    Array.from({ length: 15 }, (_, bar): Row =>
      bar === 0 ? [48, 50] : [88, 90]
    )
  )
  /** May pay up to 5 cents more than the price it saw. */
  const WITH_ROOM = ruleWith({ order: { kind: "take", maxSlippage: 5 } })

  it("does not count an order that went out and found its price gone", () => {
    // 200 contracts are asked for. $100 pay for 193.21 at 50¢, and that order finds 90¢ and buys nothing.
    // Three seconds later YES costs 10¢, and all 200 are bought for $20 and a fee of $1.26.
    const account = money({ kind: "contracts", contracts: 200 })
    expect(trade(BUY, [back], account)).toMatchObject({
      end: 100 * DOLLAR + 200 * 900_000 - 1_260_000,
      fees: 1_260_000,
      trades: 1,
      capped: 0,
      // The order that the cash cut never traded.
      trimmed: 0,
      skipped: 0,
      missed: 1,
    })
  })

  it("counts the order that trades after one that found its price gone", () => {
    // The first order finds 90¢ and buys nothing. At 90¢ a contract costs 90.63¢ with its fee, and $100
    // pay for 110.32 and the cent for rounding: $99.288 and a fee of 69.5016¢, which takes 69.51¢.
    const account = money({ kind: "contracts", contracts: 200 })
    expect(trade(BUY, [jumping], account)).toMatchObject({
      end: 100 * DOLLAR + 11_032_000 - 695_100,
      fees: 695_100,
      trades: 1,
      capped: 0,
      trimmed: 1,
      skipped: 0,
      missed: 1,
    })
  })

  it("counts an order as cut to the cash when the largest order cut it first", () => {
    const account = money(
      { kind: "contracts", contracts: 200 },
      { mostContracts: 195 }
    )
    // $100 pay for 193.21 contracts at 51.75¢ and the cent for rounding.
    expect(trade(BUY, [calm()], account)).toMatchObject({
      end: 100 * DOLLAR + won(193.21),
      fees: feeOf(193.21),
      trades: 1,
      capped: 0,
      trimmed: 1,
      skipped: 0,
    })
  })

  it("leaves a trade out when the price has run to more than the account has", () => {
    // 0.53¢ pay for a hundredth of a contract at 50¢, with its fee and 0.01¢ for rounding: 0.5275¢.
    // That order finds 90¢ and buys nothing. The next one would need 0.9163¢.
    const account = money({ kind: "contracts", contracts: 2 }, { start: 5_300 })
    expect(trade(BUY, [jumping], account)).toMatchObject({
      end: 5_300,
      trades: 0,
      capped: 0,
      trimmed: 0,
      skipped: 1,
      missed: 1,
    })
  })

  it("keeps the cash for the most that an order can cost, and pays the price that the order finds", () => {
    // All of $100 goes in: 193.23 contracts at the 50¢ that the rule saw. The order may pay 55¢, where
    // a contract costs 56.7325¢ with its fee, so the cash lets 176.24 of them go out.
    const account = money({ kind: "percent", percent: 100 })
    // A second later the bars show 53¢: $93.4072 and a fee of $3.073097, which takes $3.0731 of the balance.
    const fees = 3_073_100
    expect(
      trade(WITH_ROOM, [secondsOf(() => [51, 53])], account)
    ).toMatchObject({
      end: 100 * DOLLAR + 17_624 * 4_700 - fees,
      lowest: 100 * DOLLAR - fees,
      fees,
      trades: 1,
      trimmed: 1,
      missed: 0,
    })
    // In bars of a minute the order meets the 50¢ that the rule saw: $88.12 and a fee of $3.0842.
    expect(trade(WITH_ROOM, [drifting], account)).toMatchObject({
      end: 100 * DOLLAR + won(176.24),
      lowest: 100 * DOLLAR - 3_084_200,
      fees: 3_084_200,
      trades: 1,
      trimmed: 1,
      missed: 0,
    })
  })

  describe("with an order that is larger than the best price offers", () => {
    /** Everything goes into one trade: $5,000 buy 9,661.81 contracts at 51.75¢ and keep a cent for rounding. */
    const all = (changes: Partial<AccountSettings> = {}): AccountSettings =>
      money(
        { kind: "percent", percent: 100 },
        { start: 5_000 * DOLLAR, ...changes }
      )

    it("has no largest order unless its owner sets one", () => {
      expect(DEFAULT_ACCOUNT.mostContracts).toBeNull()
      expect(trade(BUY, [calm()], all())).toMatchObject({
        end: 5_000 * DOLLAR + won(9_661.81),
        trades: 1,
        capped: 0,
        trimmed: 0,
      })
    })

    it("fills it whole and counts it, by the size in the settings or else by 2,000 contracts", () => {
      expect(USUAL_OFFER).toBe(2_000)
      const result = trade(BUY, [calm()], all())
      expect(result.settings.usualOffer).toBe(2_000)
      expect(result.beyondOffer).toBe(1)
      // An order of just that size is not larger. One that is a hundredth of a contract larger is.
      const of = (contracts: number): AccountSettings =>
        money(
          { kind: "contracts", contracts },
          { start: 5_000 * DOLLAR, usualOffer: 3_000 }
        )
      expect(trade(BUY, [calm()], of(3_000))).toMatchObject({
        end: 5_000 * DOLLAR + 3_000 * WIN,
        beyondOffer: 0,
      })
      expect(trade(BUY, [calm()], of(3_000.01))).toMatchObject({
        end: 5_000 * DOLLAR + won(3_000.01),
        beyondOffer: 1,
      })
      // 0.29 times 100 is a little less than 29 to a computer. An order for 0.29 is still no larger than an offer of 0.29.
      const part = money(
        { kind: "contracts", contracts: 0.29 },
        { usualOffer: 0.29 }
      )
      expect(trade(BUY, [calm()], part)).toMatchObject({
        end: 100 * DOLLAR + won(0.29),
        beyondOffer: 0,
      })
    })

    it("counts nothing when the settings say so", () => {
      const result = trade(BUY, [calm()], all({ usualOffer: null }))
      expect(result.settings.usualOffer).toBeNull()
      expect(result).not.toHaveProperty("beyondOffer")
    })

    it("counts it also when the largest order cut it, as long as it is still larger", () => {
      expect(trade(BUY, [calm()], all({ mostContracts: 3_000 }))).toMatchObject(
        { end: 5_000 * DOLLAR + 3_000 * WIN, capped: 1, beyondOffer: 1 }
      )
      expect(trade(BUY, [calm()], all({ mostContracts: 1_500 }))).toMatchObject(
        { end: 5_000 * DOLLAR + 1_500 * WIN, capped: 1, beyondOffer: 0 }
      )
    })

    describe("and looks at its order book said what that is", () => {
      const seen = (...contracts: number[]) => ({
        offers: { TEST: contracts.map((one) => one * CONTRACT) },
      })
      /** Every market wins. With all of the account as the stake it nearly doubles every day, unless something bounds an order. */
      const winning = Array.from({ length: 30 }, (_, day) =>
        calm({ ticker: `TEST-${day}`, openTs: OPEN + day * DAY })
      )

      it("buys what a look showed and counts the order as cut to the book", () => {
        const result = trade(BUY, [calm()], all(seen(500)))
        expect(result).toMatchObject({
          end: 5_000 * DOLLAR + 500 * WIN,
          orders: 1,
          cutToBook: 1,
          capped: 0,
          trimmed: 0,
          beyondOffer: 0,
        })
        // The looks are what others saw, and no setting of this account.
        expect(result.settings).not.toHaveProperty("offers")
      })

      it("leaves an order alone that is no larger, and lets a smaller largest order count", () => {
        expect(trade(BUY, [calm()], all(seen(20_000)))).toMatchObject({
          end: 5_000 * DOLLAR + won(9_661.81),
          cutToBook: 0,
        })
        const { capped, cutToBook } = trade(
          BUY,
          [calm()],
          all({ ...seen(500), mostContracts: 100 })
        )
        expect([capped, cutToBook]).toEqual([1, 0])
      })

      it("meets one of the looks with every order, the same ones with the same seed", () => {
        const account = all({
          ...seen(1, 1_000),
          money: {
            sizing: { kind: "contracts", contracts: 1_000 },
            minTrade: 0,
            maxTrade: null,
          },
        })
        const run = (seed: number) => trade(BUY, daily(40), account, { seed })
        const { cutToBook = 0, orders } = run(1)
        expect(orders).toBe(40)
        expect(cutToBook).toBeGreaterThan(10)
        expect(cutToBook).toBeLessThan(30)
        expect(run(1)).toEqual(run(1))
        expect(run(2).end).not.toBe(run(1).end)
      })

      it("holds the days that are drawn again to the same looks, however large the account gets", () => {
        const { kScores } = trade(BUY, winning, all(seen(500)))
        // Every day buys 500 contracts at most, so 90 days make no more than 90 times what those make.
        expect(kScores?.high).toBeLessThanOrEqual(
          5_000 * DOLLAR + 90 * 500 * WIN + 1
        )
        expect(kScores?.basis?.looks).toBe(1)
      })

      it("says nothing about a series whose books nobody looked at", () => {
        const other = { offers: { OTHER: [500 * CONTRACT] } }
        const result = trade(BUY, winning, all(other))
        expect(result).not.toHaveProperty("cutToBook")
        expect(result.beyondOffer).toBeGreaterThan(0)
        expect(result.kScores?.basis?.looks).toBeNull()
      })
    })

    it("counts it when it trades, and not when it found its price gone", () => {
      // All of $100 goes in. The 193.21 contracts at 50¢ find 90¢ and buy nothing. At 90¢ the $100 buy 110.32.
      const account = (usualOffer: number): AccountSettings =>
        money({ kind: "percent", percent: 100 }, { usualOffer })
      expect(trade(BUY, [jumping], account(150))).toMatchObject({
        end: 100 * DOLLAR + 11_032_000 - 695_100,
        beyondOffer: 0,
        missed: 1,
      })
      expect(trade(BUY, [jumping], account(100))).toMatchObject({
        orders: 1,
        beyondOffer: 1,
        missed: 1,
      })
    })

    it("counts every turn of a rule that buys in turns, and says how many orders there were", () => {
      const three = (changes: Partial<AccountSettings>) =>
        trade(
          EVERY_TURN,
          [sixty()],
          money({ kind: "contracts", contracts: 3 }, changes)
        )
      expect(three({ usualOffer: 2 })).toMatchObject({
        trades: 1,
        orders: 13,
        beyondOffer: 13,
      })
      expect(three({ mostContracts: 1 })).toMatchObject({
        trades: 1,
        orders: 13,
        capped: 13,
      })
    })

    it("does not count it when it buys nothing at all", () => {
      // YES costs 1¢, and two contracts go out for it, more than the one that is usual. A second later
      // the price has run to 99¢. The order buys nothing, and the rule buys at no more than 50¢.
      const cheap = barsFrom(
        Array.from({ length: 900 }, (_, bar): Row =>
          bar === 0 ? [0.5, 1] : [97, 99]
        ),
        { stepMs: 1_000 }
      )
      const whileCheap = ruleWith({
        filters: { price: { min: 1, max: 50 }, maxSpread: 100 },
      })
      const account = money(
        { kind: "contracts", contracts: 2 },
        { start: DOLLAR, usualOffer: 1 }
      )
      expect(trade(whileCheap, [cheap], account)).toMatchObject({
        end: DOLLAR,
        trades: 0,
        orders: 0,
        beyondOffer: 0,
        missed: 1,
      })
      // Where the price stays, the two contracts are bought at 1¢.
      const calmCheap = barsFrom(
        Array.from({ length: 15 }, (): Row => [0.5, 1])
      )
      expect(trade(whileCheap, [calmCheap], account)).toMatchObject({
        trades: 1,
        beyondOffer: 1,
        missed: 0,
      })
    })
  })
})

describe("the cash check of an account", () => {
  /** How much of an order an account that starts with `start` lets go out, when its owner wants no trade below `minTrade`. */
  function sizeOf(
    { start, minTrade = 0 }: { start: number; minTrade?: number },
    ...asked: Parameters<Fit>
  ): number {
    const [, ts, held] = asked
    const has = Math.abs(held.qty)
    const each = has === 0 ? 0 : Math.floor(held.cost / has)
    let qty = -1
    let isOver = false
    const sizing = { kind: "contracts", contracts: 1 } as const
    runAccount({
      rule: BUY,
      markets: [calm()],
      from: OPEN,
      to: OPEN + 15 * MINUTE,
      settings: money(sizing, {
        start,
        money: { sizing, minTrade, maxTrade: null },
      }),
      fees: STANDARD_FEES,
      seed: 1,
      // A market with one step: only the account is asked. It knows what is held from the trade that paid for it.
      start: (_market, { fit }) => ({
        nextTs: () => (isOver ? null : ts),
        step: () => {
          qty = fit(...asked)
          isOver = true
        },
        positions: () => [],
        entries: () => [],
        fills: () =>
          has === 0
            ? []
            : [
                {
                  clientId: "held",
                  ticker: held.ticker,
                  book: held.qty > 0 ? "bid" : "ask",
                  price: held.qty > 0 ? each : PRICE_ONE - each,
                  qty: has,
                  // What does not divide into whole prices, so that all of it is paid.
                  fee: held.cost - each * has,
                },
              ],
        traded: () => [],
        rounding: () => 0,
        result: () => ({ trades: [], unfilled: 0, missed: 0 }),
      }),
    })
    return qty
  }

  it("cuts an order to the same hundredth of a contract as the bot's last check does", () => {
    const random = createRandom(23)
    const between = (low: number, high: number): number =>
      low + Math.floor(random.uniform() * (high - low + 1))
    const { spec } = viewWith()
    const seen = { whole: 0, smaller: 0, nothing: 0, below: 0 }
    for (let round = 0; round < 4_000; round++) {
      // From a tenth of a cent to a thousand dollars, and from a hundredth of a contract to a thousand of them.
      const start = Math.round(10 ** (3 + 6 * random.uniform()))
      const side = random.uniform() < 0.5 ? 1 : -1
      const order = orderWith({
        ticker: spec.ticker,
        book: side === 1 ? "bid" : "ask",
        price: between(1, 99) * 100,
        qty: Math.ceil(10 ** (5 * random.uniform())),
        postOnly: random.uniform() < 0.3,
      })
      // Half of the time something is held, on this side or on the other one, and what it cost is not cash any more.
      const qty = random.uniform() < 0.5 ? between(1, 2_000) : 0
      const cost = Math.min(qty * between(1, 9_900), Math.floor(start / 2))
      const held: Position = {
        ...flatPosition(spec.ticker),
        qty: (random.uniform() < 0.5 ? side : -side) * qty,
        cost,
      }
      // And a third of the time another order on the same side waits.
      const waits =
        random.uniform() < 0.33
          ? [
              orderWith({
                clientId: "other",
                ticker: spec.ticker,
                book: order.book,
                price: between(1, 99) * 100,
                qty: between(1, 50),
                postOnly: true,
              }),
            ]
          : []
      // The bot counts what an order can lose with either result. With a cent in cash only one of them matters.
      if (start - cost < 10_000 && held.qty * side < 0) continue

      const bot = fitOrder(order, {
        now: OPEN + MINUTE,
        spec,
        quoteAgeMs: 0,
        account: openAccount(start - cost, {
          positions: { [spec.ticker]: held },
        }),
        orders: waits,
        sentTimes: [],
        limits: PAPER_LIMITS,
      })
      const fits = bot.ok ? bot.qty : 0
      const asked = [order, OPEN + MINUTE, held, waits, false] as const
      expect(sizeOf({ start }, ...asked)).toBe(fits)
      if (fits === 0) seen.nothing++
      else if (fits < order.qty) seen.smaller++
      else seen.whole++

      // The bot sends nothing when a limit left less than the smallest trade (`fit` in apps/bot/src/trader.ts).
      const minTrade = Math.round(10 ** (3 + 6 * random.uniform()))
      const costs = stakeOf({ ...order, qty: fits }, spec.fees)
      const isBelow = bot.ok && bot.cut !== null && costs < minTrade
      if (isBelow) seen.below++
      expect(sizeOf({ start, minTrade }, ...asked)).toBe(isBelow ? 0 : fits)
    }
    // All four happen often enough to count for something.
    expect(Math.min(...Object.values(seen))).toBeGreaterThan(100)
  })
})

describe("an account of one dollar", () => {
  /** A favourite: YES costs 80¢ to buy, our own odds say 90%, and it wins unless told otherwise. */
  const favourite = (changes: Partial<MarketBars> = {}): MarketBars =>
    barsFrom(
      Array.from({ length: 15 }, (): Row => [78, 80]),
      { odds: new Uint16Array(15).fill(9_000), ...changes }
    )
  /** A contract at 80¢ costs a fee of 1.12¢: 81.12¢ in all, and the balance is rounded down to a hundredth of a cent. */
  const costs = (contracts: number): number =>
    Math.ceil(contracts * 8_112 - 1e-6) * 100
  const one = (sizing: MoneySizing): AccountSettings =>
    money(sizing, { start: DOLLAR })

  it.each<[string, MoneySizing, number]>([
    // The edge is 8.88¢ of the 18.88¢ that can be won, 47.03%. Half of that share of a dollar is 23.5169¢.
    ["half of the Kelly stake", DEFAULT_ACCOUNT.money.sizing, 0.28],
    ["a percent of the account", { kind: "percent", percent: 1 }, 0.01],
    ["one contract", { kind: "contracts", contracts: 1 }, 1],
    ["50¢ a trade", { kind: "dollars", dollars: DOLLAR / 2 }, 0.61],
  ])(
    "buys what %s pays for, to the hundredth of a contract, as the bot does",
    (_name, sizing, contracts) => {
      const account = one(sizing)
      const qty = Math.round(contracts * CONTRACT)
      // The bot's own sizer, asked about the same market with the same dollar.
      const bot = moneySizer(
        { ...DEFAULT_MONEY, ...account.money },
        account.start
      )
      const seen = viewWith({ bid: 7_800, ask: 8_000, model: 0.9 })
      expect(bot(BY_ODDS, "yes", 8_000, seen)).toBe(qty)

      const fees = costs(contracts) - qty * 8_000
      expect(trade(BY_ODDS, [favourite()], account)).toMatchObject({
        end: DOLLAR + qty * 10_000 - costs(contracts),
        lowest: DOLLAR - fees,
        fees,
        trades: 1,
        capped: 0,
        trimmed: 0,
        skipped: 0,
        unstaked: 0,
      })
    }
  )

  it("buys nothing with a sum for a trade that pays for no hundredth of a contract, as the bot does", () => {
    // A hundredth costs 0.8112¢.
    const account = one({ kind: "dollars", dollars: 8_000 })
    const bot = moneySizer(
      { ...DEFAULT_MONEY, ...account.money },
      account.start
    )
    const seen = viewWith({ bid: 7_800, ask: 8_000, model: 0.9 })
    expect(bot(BY_ODDS, "yes", 8_000, seen)).toBe(0)
    expect(trade(BY_ODDS, [favourite()], account)).toMatchObject({
      end: DOLLAR,
      trades: 0,
      unstaked: 1,
      skipped: 0,
    })
  })

  it("still holds most of its dollar after a trade loses, and goes on with a smaller one", () => {
    const days = [
      favourite({ ticker: "TEST-0", result: "no" }),
      favourite({ ticker: "TEST-1", openTs: OPEN + DAY }),
    ]
    // The first day costs 22.72¢: 0.28 contracts for 22.4¢ and a fee of 0.32¢.
    const left = DOLLAR - costs(0.28)
    expect(left).toBe(772_800)
    // 23.5169% of 77.28¢ are 18.1739¢, which buy 0.22 contracts for 17.85¢. They win 4.15¢.
    expect(costs(0.22)).toBe(178_500)
    const result = trade(BY_ODDS, days, one(DEFAULT_ACCOUNT.money.sizing))
    expect(result).toMatchObject({
      end: left + 220_000 - costs(0.22),
      trades: 2,
      skipped: 0,
      unstaked: 0,
    })
    expect(result.end).toBe(814_300)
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
    // $8 buy 15.45 contracts ($7.9954). A comes first and gets them. Its order is out with a cent for
    // rounding when B asks, so $1.9946 are left. They buy 3.83 for B.
    expect(trade(BUY, hour, eight)).toMatchObject({
      end: TEN + won(15.45) - paid(3.83),
      fees: feeOf(15.45) + feeOf(3.83),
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
      end: TEN + won(15.45) - paid(3.83) + won(15.45),
      trades: 3,
      trimmed: 1,
    })
  })

  it("share it also when one opens while the other is held", () => {
    const markets = [
      calm({ ticker: "TEST-A" }),
      calm({ ticker: "TEST-B", openTs: OPEN + 5 * MINUTE, result: "no" }),
    ]
    // A has its contracts by then, and the cent for rounding is there again: $2.0046 buy 3.85 for B.
    expect(trade(BUY, markets, eight)).toMatchObject({
      end: TEN + won(15.45) - paid(3.85),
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
    // A: half of $10 buys 9.66 contracts. $5.0009 are in cash then, and the account is worth $9.8309.
    // B: half of $9.8309 buys 9.49. Half of the cash alone would buy 4.83.
    expect(trade(BUY, markets, half)).toMatchObject({
      end: TEN + won(9.66) + won(9.49),
      fees: feeOf(9.66) + feeOf(9.49),
      trimmed: 0,
    })
  })

  it("set cash aside for an order that waits, before it fills", () => {
    const waits = ruleWith({
      order: { kind: "wait", offset: 0, cancelAfter: 600, cancelOnMove: null },
    })
    // Both bid 48¢ and pay no fee. $8 buy 16.66 contracts ($7.9968). Nobody ever sells to A, but its order
    // holds that money all the same, with the 29.11¢ that the bot's check counts as its fee and the cent
    // for rounding. $1.7021 are left for B. At 49.7472¢ they let 3.40 go out, and those fill.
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
      end: TEN + 340 * 5_200,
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
    const [yes, no] = [
      trade(BUY, pair("yes"), half),
      trade(BUY, pair("no"), half),
    ]
    // B bought while A was open. So it bought the same, however A ended.
    const fees = feeOf(9.66) + feeOf(9.49)
    expect(yes.fees).toBe(fees)
    expect(no.fees).toBe(fees)
    expect(yes.end - no.end).toBe(9_660_000)
  })
})

describe("a rule that buys only in the last minute of a market", () => {
  const lastMinute = ruleWith({ filters: { secondsLeft: { min: 0, max: 60 } } })
  const all = money({ kind: "percent", percent: 100 })
  /** One market after the other. Each opens at the moment the one before it closes. */
  const inARow = (results: readonly ("yes" | "no")[]): MarketBars[] =>
    results.map((result, i) =>
      calm({ ticker: `TEST-${i}`, openTs: OPEN + i * 15 * MINUTE, result })
    )

  it("has the money of each market again for the next one", () => {
    // $100 buy 193.21 contracts a minute before the close. They win, and the $193.2238 buy 373.36 in the last
    // minute of the next market. Those lose. The cent that was kept for rounding buys 0.01, which wins, and
    // the 1.48¢ of then buy 0.02, which lose.
    const markets = inARow(["yes", "no", "yes", "no"])
    expect(trade(lastMinute, markets, all)).toMatchObject({
      end: 100 * DOLLAR + won(193.21) - paid(373.36) + won(0.01) - paid(0.02),
      trades: 4,
      skipped: 0,
      missed: 0,
    })
  })

  it("buys nothing where its order would arrive at the close, and holds no money for it", () => {
    const late = { reaction: { kind: "hand", delayMs: MINUTE } } as const
    const result = trade(lastMinute, inARow(["yes", "yes"]), all, late)
    expect(result).toMatchObject({
      end: 100 * DOLLAR,
      trades: 0,
      skipped: 0,
      unstaked: 0,
      missed: 0,
    })
    // One moment earlier it arrives, and all of the money is there both times.
    const inTime = { reaction: { kind: "hand", delayMs: MINUTE - 1 } } as const
    expect(trade(lastMinute, inARow(["yes", "no"]), all, inTime)).toMatchObject(
      {
        end: 100 * DOLLAR + won(193.21) - paid(373.36),
        trades: 2,
      }
    )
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

  it.each<[string, AccountSettings]>([
    ["a share of the account", money({ kind: "percent", percent: 50 })],
    [
      "a stake that follows the edge",
      money(
        { kind: "kelly", fraction: 1 },
        {
          money: {
            sizing: { kind: "kelly", fraction: 1 },
            minTrade: 0,
            maxTrade: null,
            edge: { ...DEFAULT_EDGE, priorOrders: 10 },
          },
        }
      ),
    ],
  ])("does not know what comes later, with %s", (_what, account) => {
    const odds = new Uint16Array(15).fill(6_500)
    const days = daily(10).map((bars) => ({ ...bars, odds }))
    const sixth = OPEN + 5 * DAY + 15 * MINUTE
    /** The line of the account up to the result of the sixth day, without that result. */
    const before = ({ curve }: AccountResult): AccountResult["curve"] =>
      curve.filter(({ ts }) => ts < sixth)
    const as = trade(BY_ODDS, days, account)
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
            {
              ticker: bars.ticker,
              openTs: bars.openTs,
              result: bars.result,
              odds,
            }
          )
    )
    for (const later of [turned, dearer]) {
      const other = trade(BY_ODDS, later, account)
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
    for (const mostContracts of [0, 0.004, Number.NaN])
      expect(accountProblem(money(one, { mostContracts }))).toBe(
        "The largest order has to be a hundredth of a contract or more."
      )
    expect(accountProblem(money(one, { mostContracts: 0.01 }))).toBeNull()
    expect(accountProblem(money(one, { usualOffer: 0 }))).toBe(
      "What the best price offers has to be more than nothing."
    )
    expect(accountProblem(money(one, { usualOffer: null }))).toBeNull()
    expect(accountProblem(money(one, { usualOffer: 0.5 }))).toBeNull()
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

/**
 * A run over a year of windows once took minutes: what every market cost grew with the
 * number of markets before it. Counted in processor time, because a clock would also
 * count what other programs take.
 */
describe("the cost of an account", () => {
  const cpuTime = (): number => {
    const { process } = globalThis as unknown as {
      process: { cpuUsage(): { user: number; system: number } }
    }
    const { user, system } = process.cpuUsage()
    return (user + system) / 1_000
  }
  /** One window after the other. The odds are right as often as they say, so the stakes stay. */
  const windows = (count: number): MarketBars[] =>
    Array.from({ length: count }, (_, i) =>
      sixty({
        ticker: `TEST-${i}`,
        openTs: OPEN + i * 15 * MINUTE,
        result: i % 5 < 3 ? "yes" : "no",
      })
    )
  const costOf = (count: number): number => {
    const markets = windows(count)
    const from = cpuTime()
    const { trades } = trade(EVERY_TURN, markets, {
      ...DEFAULT_ACCOUNT,
      mostContracts: 100,
    })
    const cost = cpuTime() - from
    // Every window trades, or the test says nothing.
    expect(trades).toBe(count)
    return cost / count
  }

  it("costs at most three times as much for each market of a run that is eight times as long", () => {
    // The first run also pays for getting the code ready, so the cheaper of two counts.
    const short = Math.min(costOf(2_500), costOf(2_500))
    expect(costOf(20_000)).toBeLessThan(3 * short)
  }, 120_000)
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

describe("an order in an account of another size", () => {
  const contracts = (scaling: Scaling, scale: number): number =>
    sizeAt(scaling, scale) / CONTRACT
  /** The sizer wanted 10.4 contracts. The cash paid for 193.7, and an order stops at 2,000. */
  const free: Scaling = {
    raw: 10.4 * CONTRACT,
    least: 0,
    most: Infinity,
    cap: 2_000 * CONTRACT,
    cash: 193.7 * CONTRACT,
    floor: 0,
  }

  it("grows with the account until it reaches the largest order", () => {
    expect(contracts(free, 1)).toBe(10.4)
    expect(contracts(free, 100)).toBe(1_040)
    expect(contracts(free, 1_000)).toBe(2_000)
    expect(contracts(free, 1_000_000)).toBe(2_000)
  })

  it("buys to the hundredth of a contract, and nothing where the account is too small for one", () => {
    expect(contracts(free, 0.5)).toBe(5.2)
    // A third of the account wants 3.4667 contracts.
    expect(contracts(free, 1 / 3)).toBe(3.46)
    // A thousandth of it wants 0.0104 contracts. A little less than that wants less than a hundredth.
    expect(contracts(free, 0.001)).toBe(0.01)
    expect(contracts(free, 0.000_9)).toBe(0)
    // What is as good as a hundredth is one: three times a third of a hundredth.
    expect(sizeAt({ ...free, raw: 1 / 3 }, 3)).toBe(1)
  })

  it("is cut to the cash in every size of account when it was cut to the cash", () => {
    // The sizer wanted 250, and the cash paid for 193.7.
    const short = { ...free, raw: 250 * CONTRACT }
    expect(contracts(short, 1)).toBe(193.7)
    expect(contracts(short, 2)).toBe(387.4)
    expect(contracts(short, 20)).toBe(2_000)
  })

  it("stays as it is when its size is fixed, as long as the cash pays for it", () => {
    const fixed = { ...free, raw: 0, least: 10 * CONTRACT }
    expect(contracts(fixed, 1)).toBe(10)
    expect(contracts(fixed, 1_000)).toBe(10)
    expect(contracts(fixed, 0.1)).toBe(10)
    // A hundredth of the cash pays for 1.937 contracts. A twenty-thousandth of it pays for less than a hundredth of one.
    expect(contracts(fixed, 0.01)).toBe(1.93)
    expect(contracts(fixed, 0.000_05)).toBe(0)
  })

  it("stays between the smallest and the largest trade", () => {
    // The sizer wanted 3 contracts. The smallest trade raised that to 20, and the largest trade buys 500.
    const bound = {
      ...free,
      raw: 3 * CONTRACT,
      least: 20 * CONTRACT,
      most: 500 * CONTRACT,
    }
    expect(contracts(bound, 1)).toBe(20)
    expect(contracts(bound, 5)).toBe(20)
    expect(contracts(bound, 10)).toBe(30)
    expect(contracts(bound, 1_000)).toBe(500)
    // A twentieth of the cash pays for 9.685 contracts.
    expect(contracts(bound, 0.05)).toBe(9.68)
  })

  it("does not go out where the cash leaves less than the smallest trade", () => {
    const bound = {
      ...free,
      raw: 3 * CONTRACT,
      least: 20 * CONTRACT,
      floor: 20 * CONTRACT,
    }
    expect(contracts(bound, 1)).toBe(20)
    // Eleven hundredths of the cash pay for 21.3 contracts, and a tenth of it for 19.37.
    expect(contracts(bound, 0.11)).toBe(20)
    expect(contracts(bound, 0.1)).toBe(0)
  })
})

describe("the account in which an order gets so large", () => {
  /** The sizer wanted 10.4 contracts. The cash paid for 193.7, and an order stops at 2,000. */
  const free: Scaling = {
    raw: 10.4 * CONTRACT,
    least: 0,
    most: Infinity,
    cap: 2_000 * CONTRACT,
    cash: 193.7 * CONTRACT,
    floor: 0,
  }
  const scaleOf = (scaling: Scaling, contracts: number): number =>
    scaleFor(scaling, Math.round(contracts * CONTRACT))

  it("is the smallest one in which the sizer asks for as much", () => {
    // The first hundredth of 10.4 contracts comes in an account 1/1,040 as large, and the tenth contract in one 10/10.4 as large.
    expect(scaleOf(free, 0.01)).toBeCloseTo(1 / 1_040, 10)
    expect(scaleOf(free, 10)).toBeCloseTo(10 / 10.4, 8)
    expect(scaleOf(free, 11)).toBeCloseTo(11 / 10.4, 8)
    expect(sizeAt(free, 1 / 1_040)).toBe(1)
    expect(sizeAt(free, 0.999 / 1_040)).toBe(0)
  })

  it("waits for the cash where the cash is what holds the order back", () => {
    // The sizer wanted 250 and the cash paid for 193.7: the cash pays for the 100th in an account 100/193.7 as large.
    const short = { ...free, raw: 250 * CONTRACT }
    expect(scaleOf(short, 100)).toBeCloseTo(100 / 193.7, 8)
    expect(scaleOf(short, 193.69)).toBeLessThan(1)
    expect(scaleOf(short, 193.71)).toBeGreaterThan(1)
  })

  it("is never beyond the largest order or the largest trade", () => {
    expect(scaleOf(free, 2_000)).toBeCloseTo(2_000 / 10.4, 6)
    expect(scaleOf(free, 2_000.01)).toBe(Infinity)
    const bound = { ...free, most: 500 * CONTRACT }
    expect(scaleOf(bound, 500)).toBeCloseTo(500 / 10.4, 6)
    expect(scaleOf(bound, 500.01)).toBe(Infinity)
  })

  it("is any account that pays for it while the least that the sizer buys covers it", () => {
    // The sizer wanted 3 contracts, and the smallest trade made 20 of them.
    const least = { ...free, raw: 3 * CONTRACT, least: 20 * CONTRACT }
    expect(scaleOf(least, 1)).toBeCloseTo(1 / 193.7, 8)
    expect(scaleOf(least, 20)).toBeCloseTo(20 / 193.7, 8)
    // What is more than that has to be asked for: 3 contracts make 21 in an account seven times as large.
    expect(scaleOf(least, 21)).toBeCloseTo(7, 8)
    // A size that is fixed never grows beyond itself.
    const fixed = { ...free, raw: 0, least: 10 * CONTRACT }
    expect(scaleOf(fixed, 10)).toBeCloseTo(10 / 193.7, 8)
    expect(scaleOf(fixed, 10.01)).toBe(Infinity)
  })

  it("says the same as the size of the order in every account", () => {
    const random = createRandom(11)
    for (let round = 0; round < 2_000; round++) {
      // Orders of every kind: with and without a least, a largest trade, a largest order, and short of cash or not.
      const least =
        random.uniform() < 0.5 ? Math.floor(random.uniform() * 4 * CONTRACT) : 0
      const most =
        random.uniform() < 0.3 ? random.uniform() * 60 * CONTRACT : Infinity
      const scaling: Scaling = {
        raw: random.uniform() < 0.2 ? 0 : random.uniform() * 40 * CONTRACT,
        least,
        most,
        cap:
          random.uniform() < 0.3
            ? Math.ceil(random.uniform() * 50 * CONTRACT)
            : Infinity,
        cash: random.uniform() * 80 * CONTRACT,
        // A smallest trade is never more than the least that the sizer asks for.
        floor:
          random.uniform() < 0.5
            ? Math.floor(random.uniform() * Math.min(least, most))
            : 0,
      }
      const scale = 10 ** (random.uniform() * 4 - 2)
      const has = sizeAt(scaling, scale)
      // It is this large in this account, so the account is large enough for the last hundredth and too small for the next.
      if (has > 0) expect(scaleFor(scaling, has)).toBeLessThanOrEqual(scale)
      expect(scaleFor(scaling, has + 1)).toBeGreaterThan(scale)
    }
  })
})

describe("a day in an account of another size", () => {
  /** A hundred contracts for 50 dollars. The cash paid for 193, and an order stops at 2,000. */
  const hundred: Sized = {
    stake: 50 * DOLLAR,
    scaling: {
      raw: 100 * CONTRACT,
      least: 0,
      most: Infinity,
      cap: 2_000 * CONTRACT,
      cash: 193 * CONTRACT,
      floor: 0,
    },
  }
  /** Ten contracts, whatever the account is worth. They cost 5.175 dollars, and the cash paid for 212. */
  const ten: Sized = {
    stake: 5_175_000,
    scaling: {
      raw: 0,
      least: 10 * CONTRACT,
      most: Infinity,
      cap: 2_000 * CONTRACT,
      cash: 212 * CONTRACT,
      floor: 0,
    },
  }
  /** Three days of an account that began with 100 dollars: it made 10, then nothing, then lost the ten contracts. */
  const three = (): DayOutcome[] => {
    const book = dayBook(3)
    book.add(0, 10 * DOLLAR, [hundred])
    book.add(2, -5_175_000, [ten])
    return book.outcomes(100 * DOLLAR)
  }
  const dollars = (day: DayOutcome | undefined, worth: number): number =>
    (day?.(worth * DOLLAR) ?? NaN) / DOLLAR

  it("ends where it did in the account as it was", () => {
    const [first, second, third] = three()
    expect(first?.(100 * DOLLAR)).toBe(110 * DOLLAR)
    expect(second?.(110 * DOLLAR)).toBe(110 * DOLLAR)
    // The third day began with the 110 dollars that the first one left.
    expect(third?.(110 * DOLLAR)).toBe(104_825_000)
  })

  it("makes as many times more as its orders are larger", () => {
    const [first] = three()
    // Ten times the account wants a thousand contracts, and the cash pays for them.
    expect(dollars(first, 1_000)).toBeCloseTo(1_100, 9)
    expect(dollars(first, 10)).toBeCloseTo(11, 9)
    // A hundredth of the account buys one contract, which makes 10 cents. A tenth of that makes one.
    expect(dollars(first, 1)).toBeCloseTo(1.1, 9)
    expect(dollars(first, 0.1)).toBeCloseTo(0.11, 9)
  })

  it("makes nothing where the account is too small for a hundredth of a contract", () => {
    const [first] = three()
    // A hundred-thousandth of the account wants a tenth of a hundredth. It stays where it is.
    expect(dollars(first, 0.001)).toBe(0.001)
    expect(dollars(first, 0.000_001)).toBe(0.000_001)
  })

  it("counts every hundredth of a contract of a day that buys few of them", () => {
    const [first] = three()
    // Each contract made 10 cents. $12.34 are 0.1234 times the account and buy 12.34 of them, and $5 buy 5.
    for (const [worth, made] of [
      [12.34, 1.234],
      [5, 0.5],
      [0.3, 0.03],
      // 1.99 cents want 0.0199 contracts and buy a hundredth. 0.99 cents buy nothing.
      [0.0199, 0.001],
      [0.0099, 0],
    ] as const)
      expect(dollars(first, worth) - worth).toBeCloseTo(made, 9)
  })

  it("does not trade less than a hundredth of a contract", () => {
    // A hundredth of a contract that made a dollar: the sizer wanted half of that and bought the hundredth
    // that it buys at least. The cash paid for two and a half.
    const one: Sized = {
      stake: 5_175,
      scaling: {
        raw: 0.5,
        least: 1,
        most: Infinity,
        cap: Infinity,
        cash: 2.5,
        floor: 0,
      },
    }
    const book = dayBook(1)
    book.add(0, DOLLAR, [one])
    const [day] = book.outcomes(100 * DOLLAR)
    // Four tenths of the cash pay for one. A little less pays for none, and no part of the dollar comes.
    expect(dollars(day, 39.9)).toBe(39.9)
    expect(dollars(day, 30)).toBe(30)
    expect(dollars(day, 40.1)).toBeCloseTo(41.1, 9)
    expect(dollars(day, 57)).toBeCloseTo(58, 9)
    // It stays a hundredth until the sizer wants two: in an account four times as large.
    expect(dollars(day, 399)).toBeCloseTo(400, 9)
    expect(dollars(day, 401)).toBeCloseTo(403, 9)
  })

  it("reads a day that buys more than ten contracts from the sizes worked out, at most a hundredth off", () => {
    // Twenty contracts that made 10 cents each. The cash paid for thirty.
    const large: Sized = {
      stake: 10 * DOLLAR,
      scaling: {
        raw: 20 * CONTRACT,
        least: 0,
        most: Infinity,
        cap: Infinity,
        cash: 30 * CONTRACT,
        floor: 0,
      },
    }
    const book = dayBook(1)
    book.add(0, 2 * DOLLAR, [large])
    const [day] = book.outcomes(100 * DOLLAR)
    expect(dollars(day, 100)).toBeCloseTo(102, 9)
    // 1.37 times the account buys 27.40 contracts, 0.61 times buys 12.20, and 7.3 times buys 146.
    for (const [times, contracts] of [
      [1.37, 27.4],
      [0.61, 12.2],
      [7.3, 146],
      [1.001, 20.02],
    ] as const) {
      const made = dollars(day, 100 * times) - 100 * times
      expect(Math.abs(made - contracts / 10)).toBeLessThanOrEqual(0.001)
    }
    // Below ten contracts the day is counted again: 0.25 times the account buys 5 of them, and 0.2505 times 5.01.
    expect(dollars(day, 25) - 25).toBeCloseTo(0.5, 9)
    expect(dollars(day, 25.04) - 25.04).toBeCloseTo(0.5, 9)
    expect(dollars(day, 25.05) - 25.05).toBeCloseTo(0.501, 9)
  })

  it("makes no more than the largest order does, however large the account", () => {
    const [first] = three()
    // Two thousand contracts are twenty times the hundred that made 10 dollars.
    expect(dollars(first, 10_000)).toBeCloseTo(10_200, 9)
    expect(dollars(first, 123_456)).toBeCloseTo(123_656, 9)
    // Fifty billion dollars are larger than any size that was worked out ahead of time.
    expect(dollars(first, 50_000_000_000)).toBeCloseTo(50_000_000_200, 4)
    // Right where the order reaches its bound, the line between two sizes is a little low.
    const atBound = dollars(first, 2_000) - 2_000
    expect(atBound).toBeGreaterThan(185)
    expect(atBound).toBeLessThanOrEqual(200)
  })

  it("loses the same with a fixed size, until the cash no longer pays for it", () => {
    const [, , third] = three()
    expect(dollars(third, 1_100)).toBeCloseTo(1_100 - 5.175, 9)
    expect(dollars(third, 11)).toBeCloseTo(11 - 5.175, 9)
    // A hundredth of the account pays for 2.12 contracts of the ten, and a thousandth for 0.21.
    expect(dollars(third, 1.1)).toBeCloseTo(1.1 - 0.212 * 5.175, 9)
    expect(dollars(third, 0.11)).toBeCloseTo(0.11 - 0.021 * 5.175, 9)
    // A hundred-thousandth of it pays for less than a hundredth of a contract.
    expect(dollars(third, 0.0011)).toBe(0.0011)
  })

  it("leaves an account alone on a day without a trade, and one that is empty on any day", () => {
    const [first, second] = three()
    expect(second?.(123)).toBe(123)
    expect(first?.(0)).toBe(0)
  })

  it("shares what a market made among its orders by what they cost", () => {
    // Three quarters of 8 dollars belong to the order that can still grow, and a quarter to the one at its bound.
    const atBound: Sized = {
      stake: 10 * DOLLAR,
      scaling: {
        raw: 5_000 * CONTRACT,
        least: 0,
        most: Infinity,
        cap: 2_000 * CONTRACT,
        cash: 9_000 * CONTRACT,
        floor: 0,
      },
    }
    const book = dayBook(1)
    book.add(0, 8 * DOLLAR, [{ ...hundred, stake: 30 * DOLLAR }, atBound])
    const [day] = book.outcomes(100 * DOLLAR)
    expect(dollars(day, 100)).toBeCloseTo(108, 9)
    // Ten times the account: 60 dollars from the one, and still 2 from the other.
    expect(dollars(day, 1_000)).toBeCloseTo(1_062, 9)
    // A tenth of it: 60 cents, and a quarter of the 2 dollars, because 500 contracts are a quarter of 2,000.
    expect(dollars(day, 10)).toBeCloseTo(11.1, 9)
  })

  it("knows no account that is too large or too small for it", () => {
    const [first] = three()
    /** The same order without a largest one, as an account has it whose owner set none. */
    const free: Sized = {
      ...hundred,
      scaling: { ...hundred.scaling, cap: Infinity },
    }
    const book = dayBook(1)
    book.add(0, 10 * DOLLAR, [free])
    const [day] = book.outcomes(100 * DOLLAR)
    // A hundred contracts for each hundred dollars, and every contract makes 10 cents: a tenth of any account.
    for (const worth of [1e10, 2e10, 3e11, 5e14])
      expect(dollars(day, worth) / (1.1 * worth)).toBeCloseTo(1, 9)
    // With a largest order of 2,000 contracts a day makes 200 dollars, and no more in any account.
    expect(dollars(first, 1e11) - 1e11).toBeCloseTo(200, 3)
    // An account far below a cent buys nothing, however the day went.
    expect(day?.(1e-9)).toBe(1e-9)
  })

  describe("with a weaker edge", () => {
    /** What days make of an account of 100 dollars, one after the other, each from 100 dollars again. */
    const made = (days: readonly DayOutcome[], worths: readonly number[]) =>
      days.map((day, i) => dollars(day, worths[i] ?? 100) - (worths[i] ?? 100))

    it("takes half of what a contract made on average off every contract, or all of it and the fee", () => {
      const book = dayBook(2)
      const by = { part: 0, fees: 2 * DOLLAR }
      // A hundred contracts made 30 cents each, and a hundred lost 10: 10 cents on average, after 2 cents of fee.
      book.add(0, 30 * DOLLAR, [hundred], by)
      book.add(
        1,
        -10 * DOLLAR,
        [{ ...hundred, scaling: { ...hundred.scaling, raw: 10_000 } }],
        by
      )
      // The second day began with 130 dollars, in the test as in every reading of its edge.
      const ends = (edge?: "half" | "none") =>
        made(book.outcomes(100 * DOLLAR, edge), [100, 130])
      const [whole, half, none] = [ends(), ends("half"), ends("none")]
      expect(whole[0]).toBeCloseTo(30, 6)
      expect(whole[1]).toBeCloseTo(-10, 6)
      expect(half[0]).toBeCloseTo(25, 6)
      expect(half[1]).toBeCloseTo(-15, 6)
      // Ten cents and the two of the fee: the two days together lose the fee and no more.
      expect(none[0]).toBeCloseTo(18, 6)
      expect(none[1]).toBeCloseTo(-22, 6)
    })

    it("goes by the average of each strategy of a set", () => {
      const book = dayBook(2)
      book.add(0, 20 * DOLLAR, [hundred], { part: 0, fees: 0 })
      book.add(1, 2 * DOLLAR, [hundred], { part: 1, fees: 0 })
      const half = made(book.outcomes(100 * DOLLAR, "half"), [100, 120])
      expect(half[0]).toBeCloseTo(10, 6)
      expect(half[1]).toBeCloseTo(1, 6)
    })

    it("takes nothing off a strategy that lost more than its fee", () => {
      const book = dayBook(1)
      book.add(0, -10 * DOLLAR, [hundred], { part: 0, fees: 2 * DOLLAR })
      for (const edge of ["half", "none"] as const)
        expect(made(book.outcomes(100 * DOLLAR, edge), [])[0]).toBeCloseTo(
          -10,
          6
        )
    })
  })

  it("adds up the markets of a day", () => {
    const book = dayBook(1)
    book.add(0, 10 * DOLLAR, [hundred])
    book.add(0, -5_175_000, [ten])
    book.add(0, 0, [ten])
    const [day] = book.outcomes(100 * DOLLAR)
    expect(day?.(100 * DOLLAR)).toBe(104_825_000)
    expect(dollars(day, 1_000)).toBeCloseTo(1_000 + 100 - 5.175, 9)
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

  it("draws as many days as are wanted, out of the days there are", () => {
    expect(drawDays(3, saying(0.4), 5)).toEqual([1, 2, 0, 1, 2])
    expect(drawDays(10, saying(0.55), 2)).toEqual([5, 6])
  })

  /** A day that makes the account this many times what it was, whatever it was. */
  const grows =
    (times: number): DayOutcome =>
    (worth) =>
      worth * times

  it("ends where the account did when every day grew alike", () => {
    const growth = Array.from({ length: 30 }, () => grows(1.01))
    const end = Math.round(100 * DOLLAR * 1.01 ** 30)
    expect(rangeOf(100 * DOLLAR, growth, createRandom(1))).toEqual({
      paths: PATHS,
      low: end,
      middle: end,
      high: end,
      profitable: 1,
    })
  })

  it("lets each day it draws work on what the days before it left", () => {
    // Seven days are always all drawn once, whichever comes first: twice as much and half as much is the start.
    const week = [2, 0.5, 1, 1, 1, 1, 1].map(grows)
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
    const growth = [2, 1, 1, 1, 1, 1, 1, 1].map(grows)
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
    expect(first.kScores).not.toBeNull()
    expect(again.kScores).toEqual(first.kScores)
    expect(first.kScores?.start).toBe(account.start)
    // Without a seed the run uses the same one every time.
    const [plain, same] = [trade(BUY, days, account), trade(BUY, days, account)]
    expect(plain.range).toEqual(same.range)
    // Nothing else depends on the seed.
    const undrawn = { range: null, kScores: null }
    expect({ ...other, ...undrawn }).toEqual({ ...first, ...undrawn })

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

  it("gives a day another outcome in another account, not the same growth", () => {
    // Every day adds a dollar, whatever the account is worth: thirty of them add thirty.
    const adds = Array.from(
      { length: 30 },
      (): DayOutcome => (worth) => worth + DOLLAR
    )
    expect(rangeOf(DOLLAR, adds, createRandom(3))).toMatchObject({
      low: 31 * DOLLAR,
      middle: 31 * DOLLAR,
      high: 31 * DOLLAR,
    })
  })

  describe("in an account whose orders stop at a thousand contracts", () => {
    // Everything goes into each trade, from 5 dollars on.
    const account = money(
      { kind: "percent", percent: 100 },
      { start: 5 * DOLLAR, mostContracts: 1_000 }
    )
    const forty = (loses: (day: number) => boolean): MarketBars[] =>
      Array.from({ length: 40 }, (_, day) =>
        calm({
          ticker: `TEST-${day}`,
          openTs: OPEN + day * DAY,
          result: loses(day) ? "no" : "yes",
        })
      )
    // Eight days nearly double the account. Each day buys what the cash pays for, and the contracts win.
    const small = [
      9.64, 18.63, 36, 69.56, 134.42, 259.74, 501.92, 969.89,
    ].reduce((worth, contracts) => worth + won(contracts), 5 * DOLLAR)
    const noRange = { low: -1, middle: -1, high: Infinity, profitable: -1 }

    it("ends close to where the account did when every day won", () => {
      const result = trade(
        BUY,
        forty(() => false),
        account
      )
      expect(small).toBe(969_903_300)
      // After the eight days every order is cut to a thousand contracts, and each wins 482.50 dollars.
      expect(result).toMatchObject({
        end: small + 32 * 1_000 * WIN,
        capped: 32,
        trimmed: 0,
      })
      expect(result.end).toBe(16_409_903_300)
      // In any order the account needs about eight days to get there, and then adds 482.50 dollars a day.
      // The slowest day made it 1.9303 times what it was, and no day can make it more than 1.9324 times.
      const { low, middle, high, profitable } = result.range ?? noRange
      expect(low).toBeGreaterThan(16_000 * DOLLAR)
      expect(high).toBeLessThan(16_500 * DOLLAR)
      expect(middle).toBeGreaterThanOrEqual(low)
      expect(middle).toBeLessThanOrEqual(high)
      expect(profitable).toBe(1)
    })

    it("never lets a day make more than the largest order allows, however large the account is by then", () => {
      // The first ten days win, and after that every third one loses.
      const result = trade(
        BUY,
        forty((day) => day >= 10 && (day - 10) % 3 === 2),
        account
      )
      // From the ninth day on every order is cut to a thousand: 22 of them win and 10 lose.
      expect(result).toMatchObject({
        end: small + 22 * 1_000 * WIN + 10 * 1_000 * LOSS,
        capped: 32,
        trimmed: 0,
      })
      expect(result.end).toBe(6_409_903_300)

      const { low, high, profitable } = result.range ?? noRange
      // Whatever the order of the days, none of them makes more than a thousand contracts that win.
      expect(high).toBeLessThanOrEqual(5 * DOLLAR + 40 * 1_000 * WIN)
      // A day that loses takes nearly all of a small account with it, and what is left
      // hardly pays for a contract any more. That happens in many an order of these days.
      expect(low).toBeLessThan(-LOSS)
      expect(low).toBeGreaterThan(0)
      expect(profitable).toBeGreaterThan(0)
      expect(profitable).toBeLessThan(1)
    })
  })

  describe("with sizes that do not follow the account", () => {
    /** Forty days, one market a day, and YES wins every time. */
    const winners = Array.from({ length: 40 }, (_, day) =>
      calm({ ticker: `TEST-${day}`, openTs: OPEN + day * DAY })
    )
    const noRange = { low: -1, middle: -1, high: Infinity, profitable: -1 }

    it("keeps to the smallest trade in every order of the days", () => {
      // One percent of the account is a dollar or two. The smallest trade is $5, which takes 9.67 contracts.
      const sizing = { kind: "percent", percent: 1 } as const
      const account = money(sizing, {
        money: { sizing, minTrade: 5 * DOLLAR, maxTrade: null },
      })
      const result = trade(BUY, winners, account)
      const end = 100 * DOLLAR + 40 * won(9.67)
      expect(result.end).toBe(end)
      // Every day adds what 9.67 contracts win, wherever it comes. Days that grew
      // the account by a share of it would add more and more, and the paths would differ.
      expect(result.range).toMatchObject({
        low: end,
        middle: end,
        high: end,
        profitable: 1,
      })
    })

    it("stops where the money leaves less than the smallest trade, in every order of the days, as the bot does", () => {
      // One percent of the account is less than the smallest trade of $5. That takes 9.67 contracts for $5.0043.
      const sizing = { kind: "percent", percent: 1 } as const
      const atLeast = (
        start: number,
        changes: Partial<AccountSettings> = {}
      ): AccountSettings =>
        money(sizing, {
          start,
          money: { sizing, minTrade: 5 * DOLLAR, maxTrade: null },
          ...changes,
        })
      const losers = winners.map(
        (market) => ({ ...market, result: "no" }) as const
      )
      // $112 pay for 22 of them. The $1.9054 that are left pay for 3.66 contracts, and that is too small a trade.
      const start = 112 * DOLLAR
      const result = trade(BUY, losers, atLeast(start), { seed: 7 })
      expect(result).toMatchObject({
        end: 1_905_400,
        trades: 22,
        trimmed: 0,
        skipped: 18,
      })
      // The same draws, played by hand. The days without a trade have none in another order either.
      const random = createRandom(7)
      const ends = Array.from({ length: PATHS }, () => {
        let worth = start
        for (const day of drawDays(40, random))
          if (day < 22 && worth >= 5 * DOLLAR) worth -= 5_004_300
        return worth
      }).sort((a, b) => a - b)
      expect(result.range).toMatchObject({
        low: ends[99],
        middle: ends[999],
        high: ends[1_899],
      })
      expect(ends[99]).toBe(1_905_400)

      // $5 pay for 9.64 contracts and the cent for rounding. That is 1.5¢ less than was asked for, which is
      // what room for rounding takes, so the order goes out. $4.99 pay for 9.62, which is 2.5¢ less.
      expect(trade(BUY, [calm()], atLeast(5 * DOLLAR))).toMatchObject({
        end: 5 * DOLLAR + won(9.64),
        trades: 1,
        skipped: 0,
      })
      expect(trade(BUY, [calm()], atLeast(4.99 * DOLLAR))).toMatchObject({
        end: 4.99 * DOLLAR,
        trades: 0,
        skipped: 1,
      })
      // The largest order can leave too little as well.
      const small = atLeast(100 * DOLLAR, { mostContracts: 5 })
      expect(trade(BUY, [calm()], small)).toMatchObject({
        end: 100 * DOLLAR,
        trades: 0,
        capped: 0,
        skipped: 1,
      })
    })

    it("grows an account of a billion dollars by the same share every day, in every order of the days", () => {
      // One percent of it buys 19 million contracts on the first day, and each day wins 48.25¢ for every 51.75¢.
      const start = 1_000_000_000 * DOLLAR
      const account = money({ kind: "percent", percent: 1 }, { start })
      const { end, range } = trade(BUY, winners, account)
      expect(end / start).toBeCloseTo((1 + (0.01 * 0.4825) / 0.5175) ** 40, 6)
      const { low, high } = range ?? noRange
      expect(low / end).toBeCloseTo(1, 6)
      expect(high / end).toBeCloseTo(1, 6)
    })

    it("buys a hundredth of a contract where the stake is too small for one, in every order of the days", () => {
      // One percent of 10¢ to 30¢ never pays for a hundredth, which costs 0.5175¢. So each day buys one.
      const account = money({ kind: "percent", percent: 1 }, { start: 100_000 })
      const result = trade(BUY, winners, account)
      const end = 100_000 + 40 * won(0.01)
      expect(result.end).toBe(end)
      expect(result.range).toMatchObject({ low: end, middle: end, high: end })
    })

    it("keeps to the largest trade in every order of the days", () => {
      // Everything goes in, up to the largest trade of $20, which buys 38.64 contracts.
      const sizing = { kind: "percent", percent: 100 } as const
      const account = money(sizing, {
        start: 5 * DOLLAR,
        money: { sizing, minTrade: 0, maxTrade: 20 * DOLLAR },
      })
      const result = trade(BUY, winners, account)
      // 9.64, 18.63 and 36 contracts, and 38.64 on each of the other 37 days. That is the sizer's bound, not the largest order.
      const end =
        5 * DOLLAR + won(9.64) + won(18.63) + won(36) + 37 * won(38.64)
      expect(result).toMatchObject({ end, capped: 0 })
      expect(end).toBe(725_830_800)
      const { low, high } = result.range ?? noRange
      expect(high).toBeLessThanOrEqual(5 * DOLLAR + 40 * won(38.64))
      // Any order of these days needs about three of them to reach the largest trade.
      expect(low).toBeGreaterThan(end - 3 * won(38.64))
    })
  })

  it("leaves an account where it is once it cannot pay for a hundredth of a contract", () => {
    // 0.6¢ and a percent of them a trade: every trade is the hundredth that the sizer buys at least.
    // It takes 0.52¢ of the balance. Two days in three win 0.48¢, and the third loses the 0.52¢.
    const loses = (day: number): boolean => day % 3 === 2
    const days = Array.from({ length: 40 }, (_, day) =>
      calm({
        ticker: `TEST-${day}`,
        openTs: OPEN + day * DAY,
        result: loses(day) ? "no" : "yes",
      })
    )
    const account = money({ kind: "percent", percent: 1 }, { start: 6_000 })
    const result = trade(BUY, days, account, { seed: 7 })
    expect(result).toMatchObject({
      end: 6_000 + 27 * 4_800 - 13 * 5_200,
      trades: 40,
      skipped: 0,
    })
    // The same draws, played by the rule itself: a day trades a hundredth while the account pays for
    // it, with the hundredth of a cent that is kept for rounding.
    const random = createRandom(7)
    const ends = Array.from({ length: PATHS }, () => {
      let worth = 6_000
      for (const day of drawDays(40, random))
        if (worth >= 5_275) worth += loses(day) ? -5_200 : 4_800
      return worth
    }).sort((a, b) => a - b)
    // The 100th, the 1,000th, and the 1,900th of the 2,000 ends.
    expect(result.range).toEqual({
      paths: PATHS,
      low: ends[99],
      middle: ends[999],
      high: ends[1_899],
      profitable: ends.filter((end) => end > 6_000).length / PATHS,
    })
    // A path whose first day loses holds 0.08¢ from then on. A third of the paths begin that way.
    expect(result.range?.low).toBe(800)
    expect(result.range?.profitable).toBeLessThan(0.7)
    expect(result.range?.profitable).toBeGreaterThan(0.6)
  })

  it("is left out while fewer than twenty days traded", () => {
    const account = money({ kind: "contracts", contracts: 1 })
    expect(trade(BUY, daily(19), account).range).toBeNull()
    expect(trade(BUY, daily(20), account).range).not.toBeNull()
  })
})
