import { describe, expect, it } from "vitest"

import { DEFAULT_ACCOUNT, USUAL_OFFER } from "../account"
import type { AccountResult, AccountSettings } from "../account"
import type { MarketBars } from "../backtest"
import { createRandom } from "../math/random"
import type { Random } from "../math/random"
import { DEFAULT_MONEY, moneySizer } from "../money"
import type { MoneySizing } from "../money"
import { BOT_REACTION } from "../rule"
import type { Rule } from "../rule"
import { EVERY_MINUTE } from "../rules/learned-odds"
import { SAMPLE_RULES } from "../testing/sample-rules"
import { CONTRACT, DOLLAR } from "../units"
import {
  accountProblem,
  dayBook,
  drawDays,
  monthlyGrowth,
  pathOf,
  PATHS,
  rangeOf,
  scaleFor,
  sizeAt,
} from "./account"
import type { DayOutcome, Scaling, Sized } from "./account"
import { backtestProblem, replayRun, runBacktest } from "./backtest"
import type { BacktestInput } from "./backtest"
import { barsFrom, fairMarkets, OPEN, ruleWith, viewWith } from "./testing"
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
      // The settings as the run used them: what the best price offers is filled in.
      settings: { ...account, usualOffer: USUAL_OFFER },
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

  it("leaves a trade out when the sum for a trade does not buy one contract", () => {
    // That is the owner's number, and not the cash: it is counted by itself.
    const account = money({ kind: "dollars", dollars: 300_000 })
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

  it("buys one contract when the stake is too small for one, as the bot does", () => {
    // One percent of $10 is 10¢, and a contract costs 51.75¢.
    const account = money(
      { kind: "percent", percent: 1 },
      { start: 10 * DOLLAR }
    )
    expect(trade(BUY, [calm()], account)).toMatchObject({
      end: 10 * DOLLAR + WIN,
      trades: 1,
      skipped: 0,
      unstaked: 0,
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
        "no money for a contract",
        money({ kind: "contracts", contracts: 1 }, { start: 400_000 }),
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

    it("count as one trade that the cash cut when their bid filled and nothing is left for the rest", () => {
      // Thirty contracts at 48¢ cost $14.40. Ten dollars pay for 20 of them, and 40¢ for no other one.
      const account = money(
        { kind: "contracts", contracts: 30 },
        { start: 10 * DOLLAR }
      )
      expect(trade(once, [dips(1)], account)).toMatchObject({
        end: 10 * DOLLAR + 20 * 520_000,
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
        { start: 400_000 }
      )
      // Bars of a second, so that the rule is asked again while its turn still has time for the second order.
      expect(trade(BID_FIRST, [dips()], account)).toMatchObject({
        end: 400_000,
        trades: 0,
        skipped: 13,
      })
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
    // 200 contracts are asked for. $100 pay for 193 at 50¢, and that order finds 90¢ and buys nothing.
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
    // The first order finds 90¢ and buys nothing. At 90¢ a contract costs 90.63¢ with its fee, and $100 pay for 110.
    const account = money({ kind: "contracts", contracts: 200 })
    expect(trade(BUY, [jumping], account)).toMatchObject({
      end: 100 * DOLLAR + 110 * 100_000 - 693_000,
      fees: 693_000,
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
    // $100 pay for 193 contracts at 51.75¢.
    expect(trade(BUY, [calm()], account)).toMatchObject({
      end: 100 * DOLLAR + 193 * WIN,
      fees: 193 * FEE,
      trades: 1,
      capped: 0,
      trimmed: 1,
      skipped: 0,
    })
  })

  it("leaves a trade out when the price has run to more than the account has", () => {
    // 52¢ pay for one contract at 50¢ with its fee of 1.75¢. That order finds 90¢ and buys nothing.
    // The next one would cost 90.63¢.
    const account = money(
      { kind: "contracts", contracts: 2 },
      { start: 520_000 }
    )
    expect(trade(BUY, [jumping], account)).toMatchObject({
      end: 520_000,
      trades: 0,
      capped: 0,
      trimmed: 0,
      skipped: 1,
      missed: 1,
    })
  })

  it("keeps the cash for the most that an order can cost, and pays the price that the order finds", () => {
    // All of $100 goes in: 193 contracts at the 50¢ that the rule saw. The order may pay 55¢, where
    // a contract costs 56.7325¢ with its fee, so the cash lets 176 of them go out.
    const account = money({ kind: "percent", percent: 100 })
    // A second later the bars show 53¢: $93.28 and a fee of $3.068912, which the balance rounds up to $3.069.
    const fees = 3_069_000
    expect(
      trade(WITH_ROOM, [secondsOf(() => [51, 53])], account)
    ).toMatchObject({
      end: 100 * DOLLAR + 176 * 470_000 - fees,
      lowest: 100 * DOLLAR - fees,
      fees,
      trades: 1,
      trimmed: 1,
      missed: 0,
    })
    // In bars of a minute the order meets the 50¢ that the rule saw: $88 and a fee of $3.08.
    expect(trade(WITH_ROOM, [drifting], account)).toMatchObject({
      end: 100 * DOLLAR + 176 * 500_000 - 3_080_000,
      lowest: 100 * DOLLAR - 3_080_000,
      fees: 3_080_000,
      trades: 1,
      trimmed: 1,
      missed: 0,
    })
  })

  describe("with an order that is larger than the best price offers", () => {
    /** Everything goes into one trade: $5,000 buy 9,661 contracts at 51.75¢. */
    const all = (changes: Partial<AccountSettings> = {}): AccountSettings =>
      money(
        { kind: "percent", percent: 100 },
        { start: 5_000 * DOLLAR, ...changes }
      )

    it("has no largest order unless its owner sets one", () => {
      expect(DEFAULT_ACCOUNT.mostContracts).toBeNull()
      expect(trade(BUY, [calm()], all())).toMatchObject({
        end: 5_000 * DOLLAR + 9_661 * WIN,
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
      // An order of just that size is not larger.
      expect(trade(BUY, [calm()], all({ usualOffer: 9_661 }))).toMatchObject({
        end: 5_000 * DOLLAR + 9_661 * WIN,
        beyondOffer: 0,
      })
      expect(trade(BUY, [calm()], all({ usualOffer: 9_660 }))).toMatchObject({
        end: 5_000 * DOLLAR + 9_661 * WIN,
        beyondOffer: 1,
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

    it("counts it when it trades, and not when it found its price gone", () => {
      // All of $100 goes in. The 193 contracts at 50¢ find 90¢ and buy nothing. At 90¢ the $100 buy 110.
      const account = (usualOffer: number): AccountSettings =>
        money({ kind: "percent", percent: 100 }, { usualOffer })
      expect(trade(BUY, [jumping], account(150))).toMatchObject({
        end: 100 * DOLLAR + 110 * 100_000 - 693_000,
        beyondOffer: 0,
        missed: 1,
      })
      expect(trade(BUY, [jumping], account(100))).toMatchObject({
        beyondOffer: 1,
        missed: 1,
      })
    })

    it("does not count it when it buys nothing at all", () => {
      // YES costs 1¢, and two contracts with their fee cost 2.14¢. The account has 2.15¢. A second
      // later the price has run away, and the order buys nothing. After that one contract costs 99.07¢.
      const cheap = barsFrom(
        Array.from({ length: 900 }, (_, bar): Row =>
          bar === 0 ? [0.5, 1] : [97, 99]
        ),
        { stepMs: 1_000 }
      )
      const atAnyPrice = ruleWith({
        filters: { price: { min: 1, max: 99 }, maxSpread: 100 },
      })
      const account = money(
        { kind: "contracts", contracts: 2 },
        { start: 21_500, usualOffer: 1 }
      )
      expect(trade(atAnyPrice, [cheap], account)).toMatchObject({
        end: 21_500,
        trades: 0,
        skipped: 1,
        beyondOffer: 0,
        missed: 1,
      })
      // With a little more money the two contracts are bought at 1¢, and they are more than one.
      const calmCheap = barsFrom(
        Array.from({ length: 15 }, (): Row => [0.5, 1])
      )
      expect(trade(atAnyPrice, [calmCheap], account)).toMatchObject({
        trades: 1,
        skipped: 0,
        beyondOffer: 1,
      })
    })
  })
})

describe("an account of one dollar", () => {
  /** A favourite: YES costs 80¢ to buy, our own odds say 90%, and it wins unless told otherwise. */
  const favourite = (changes: Partial<MarketBars> = {}): MarketBars =>
    barsFrom(
      Array.from({ length: 15 }, (): Row => [78, 80]),
      { odds: new Uint16Array(15).fill(9_000), ...changes }
    )
  /** A contract at 80¢ costs a fee of 1.12¢: 81.12¢ in all. When it wins it makes 18.88¢. */
  const COST = 811_200
  const WON = 188_800
  const one = (sizing: MoneySizing): AccountSettings =>
    money(sizing, { start: DOLLAR })

  it.each<[string, MoneySizing]>([
    // Half of the Kelly stake is 23.5¢ here, a percent is 1¢, and 50¢ pay for no contract at 81.12¢.
    ["half of the Kelly stake", DEFAULT_ACCOUNT.money.sizing],
    ["a percent of the account", { kind: "percent", percent: 1 }],
    ["one contract", { kind: "contracts", contracts: 1 }],
  ])(
    "buys one contract of a favourite with %s, as the bot does",
    (_name, sizing) => {
      const account = one(sizing)
      // The bot's own sizer, asked about the same market with the same dollar.
      const bot = moneySizer(
        { ...DEFAULT_MONEY, ...account.money },
        account.start
      )
      const seen = viewWith({ bid: 7_800, ask: 8_000, model: 0.9 })
      expect(bot(BY_ODDS, "yes", 8_000, seen)).toBe(CONTRACT)

      const result = trade(BY_ODDS, [favourite()], account)
      expect(result).toMatchObject({
        end: DOLLAR + WON,
        lowest: DOLLAR - 11_200,
        fees: 11_200,
        trades: 1,
        capped: 0,
        trimmed: 0,
        skipped: 0,
        unstaked: 0,
      })
    }
  )

  it("buys nothing with a sum for a trade that pays for no contract, as the bot does", () => {
    const account = one({ kind: "dollars", dollars: DOLLAR / 2 })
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

  it("goes on with one contract a day while the cash pays for one, and stays where it is after that", () => {
    // It wins on the first day and loses on the second. What is left, 37.76¢, pays for no contract on the third.
    const days = [
      favourite({ ticker: "TEST-0" }),
      favourite({ ticker: "TEST-1", openTs: OPEN + DAY, result: "no" }),
      favourite({ ticker: "TEST-2", openTs: OPEN + 2 * DAY }),
    ]
    const result = trade(BY_ODDS, days, one(DEFAULT_ACCOUNT.money.sizing))
    expect(result).toMatchObject({
      end: DOLLAR + WON - COST,
      lowest: DOLLAR + WON - COST,
      highest: DOLLAR + WON,
      trades: 2,
      skipped: 1,
      unstaked: 0,
    })
    expect(result.end).toBe(377_600)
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
    expect(accountProblem(money(one, { usualOffer: 0 }))).toBe(
      "What the best price offers has to be one contract or more."
    )
    expect(accountProblem(money(one, { usualOffer: null }))).toBeNull()
    expect(accountProblem(money(one, { usualOffer: 1 }))).toBeNull()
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
  }

  it("grows with the account until it reaches the largest order", () => {
    expect(contracts(free, 1)).toBe(10)
    expect(contracts(free, 100)).toBe(1_040)
    expect(contracts(free, 1_000)).toBe(2_000)
    expect(contracts(free, 1_000_000)).toBe(2_000)
  })

  it("buys whole contracts, and none where the account is too small for one", () => {
    // Half the account wants 5.2 contracts and buys 5.
    expect(contracts(free, 0.5)).toBe(5)
    expect(contracts(free, 0.25)).toBe(2)
    // A tenth of it wants 1.04 contracts. A little less than that wants less than one.
    expect(contracts(free, 0.1)).toBe(1)
    expect(contracts(free, 0.09)).toBe(0)
    // What is as good as a whole contract is one: three times a third of a contract.
    expect(contracts({ ...free, raw: CONTRACT / 3 }, 3)).toBe(1)
  })

  it("is cut to the cash in every size of account when it was cut to the cash", () => {
    // The sizer wanted 250, and the cash paid for 193.7.
    const short = { ...free, raw: 250 * CONTRACT }
    expect(contracts(short, 1)).toBe(193)
    expect(contracts(short, 2)).toBe(387)
    expect(contracts(short, 20)).toBe(2_000)
  })

  it("stays as it is when its size is fixed, as long as the cash pays for it", () => {
    const fixed = { ...free, raw: 0, least: 10 * CONTRACT }
    expect(contracts(fixed, 1)).toBe(10)
    expect(contracts(fixed, 1_000)).toBe(10)
    expect(contracts(fixed, 0.1)).toBe(10)
    // A hundredth of the cash pays for 1.937 contracts: one. A thousandth of it pays for none.
    expect(contracts(fixed, 0.01)).toBe(1)
    expect(contracts(fixed, 0.001)).toBe(0)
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
    expect(contracts(bound, 0.05)).toBe(9)
  })
})

describe("the account in which an order gets a contract", () => {
  /** The sizer wanted 10.4 contracts. The cash paid for 193.7, and an order stops at 2,000. */
  const free: Scaling = {
    raw: 10.4 * CONTRACT,
    least: 0,
    most: Infinity,
    cap: 2_000 * CONTRACT,
    cash: 193.7 * CONTRACT,
  }

  it("is the smallest one in which the sizer asks for the contract", () => {
    // The first contract of 10.4 comes in an account 1/10.4 as large, and the tenth in one 10/10.4 as large.
    expect(scaleFor(free, 1)).toBeCloseTo(1 / 10.4, 8)
    expect(scaleFor(free, 10)).toBeCloseTo(10 / 10.4, 8)
    expect(scaleFor(free, 11)).toBeCloseTo(11 / 10.4, 8)
    expect(sizeAt(free, 1 / 10.4)).toBe(CONTRACT)
    expect(sizeAt(free, 0.999 / 10.4)).toBe(0)
  })

  it("waits for the cash where the cash is what holds the order back", () => {
    // The sizer wanted 250 and the cash paid for 193.7: the cash pays for the 100th in an account 100/193.7 as large.
    const short = { ...free, raw: 250 * CONTRACT }
    expect(scaleFor(short, 100)).toBeCloseTo(100 / 193.7, 8)
    expect(scaleFor(short, 193)).toBeLessThan(1)
    expect(scaleFor(short, 194)).toBeGreaterThan(1)
  })

  it("is never for a contract beyond the largest order or the largest trade", () => {
    expect(scaleFor(free, 2_000)).toBeCloseTo(2_000 / 10.4, 6)
    expect(scaleFor(free, 2_001)).toBe(Infinity)
    const bound = { ...free, most: 500 * CONTRACT }
    expect(scaleFor(bound, 500)).toBeCloseTo(500 / 10.4, 6)
    expect(scaleFor(bound, 501)).toBe(Infinity)
  })

  it("is any account that pays for the contract while the least that the sizer buys covers it", () => {
    // The sizer wanted 3 contracts, and the smallest trade made 20 of them.
    const least = { ...free, raw: 3 * CONTRACT, least: 20 * CONTRACT }
    expect(scaleFor(least, 1)).toBeCloseTo(1 / 193.7, 8)
    expect(scaleFor(least, 20)).toBeCloseTo(20 / 193.7, 8)
    // The 21st has to be asked for: 3 contracts make 21 in an account seven times as large.
    expect(scaleFor(least, 21)).toBeCloseTo(7, 8)
    // A size that is fixed never grows beyond itself.
    const fixed = { ...free, raw: 0, least: 10 * CONTRACT }
    expect(scaleFor(fixed, 10)).toBeCloseTo(10 / 193.7, 8)
    expect(scaleFor(fixed, 11)).toBe(Infinity)
  })

  it("says the same as the size of the order in every account", () => {
    const random = createRandom(11)
    for (let round = 0; round < 2_000; round++) {
      // Orders of every kind: with and without a least, a largest trade, a largest order, and short of cash or not.
      const scaling: Scaling = {
        raw: random.uniform() < 0.2 ? 0 : random.uniform() * 40 * CONTRACT,
        least:
          random.uniform() < 0.5
            ? Math.floor(random.uniform() * 4) * CONTRACT
            : 0,
        most:
          random.uniform() < 0.3 ? random.uniform() * 60 * CONTRACT : Infinity,
        cap:
          random.uniform() < 0.3
            ? Math.ceil(random.uniform() * 50) * CONTRACT
            : Infinity,
        cash: random.uniform() * 80 * CONTRACT,
      }
      const scale = 10 ** (random.uniform() * 4 - 2)
      const has = sizeAt(scaling, scale) / CONTRACT
      // It has this many in this account, so the account is large enough for the last of them and too small for the next.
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
    // A hundredth of the account buys one contract, which makes 10 cents.
    expect(dollars(first, 1)).toBeCloseTo(1.1, 9)
  })

  it("makes nothing where the account is too small for one contract", () => {
    const [first] = three()
    // A thousandth of the account wants a tenth of a contract. It stays where it is.
    expect(dollars(first, 0.1)).toBe(0.1)
    expect(dollars(first, 0.000_001)).toBe(0.000_001)
  })

  it("counts every contract of a day that buys few of them", () => {
    const [first] = three()
    // Each contract made 10 cents. Twice the account buys 200 of them, 1.37 times buys 137, half of it 50.
    for (const [worth, made] of [
      [200, 20],
      [137, 13.7],
      [50, 5],
      [3, 0.3],
      // 1.99 dollars want 1.99 contracts and buy one. 99 cents buy none.
      [1.99, 0.1],
      [0.99, 0],
    ] as const)
      expect(dollars(first, worth) - worth).toBeCloseTo(made, 9)
  })

  it("does not trade a part of a contract", () => {
    // One contract that made 10 cents: the sizer wanted half of one and bought the one it buys at least.
    // The cash paid for two and a half.
    const one: Sized = {
      stake: 517_500,
      scaling: {
        raw: 0.5 * CONTRACT,
        least: CONTRACT,
        most: Infinity,
        cap: Infinity,
        cash: 2.5 * CONTRACT,
      },
    }
    const book = dayBook(1)
    book.add(0, DOLLAR / 10, [one])
    const [day] = book.outcomes(100 * DOLLAR)
    // Four tenths of the cash pay for one contract. A little less pays for none, and no part of the 10 cents comes.
    expect(dollars(day, 39.9)).toBe(39.9)
    expect(dollars(day, 30)).toBe(30)
    expect(dollars(day, 40.1)).toBeCloseTo(40.2, 9)
    expect(dollars(day, 57)).toBeCloseTo(57.1, 9)
    // It stays one contract until the sizer wants two: in an account four times as large.
    expect(dollars(day, 399)).toBeCloseTo(399.1, 9)
    expect(dollars(day, 401)).toBeCloseTo(401.2, 9)
  })

  it("reads a day that buys more than a thousand contracts from the sizes worked out, at most a contract off", () => {
    // Two thousand contracts that made 10 cents each. The cash paid for three thousand.
    const large: Sized = {
      stake: 1_000 * DOLLAR,
      scaling: {
        raw: 2_000 * CONTRACT,
        least: 0,
        most: Infinity,
        cap: Infinity,
        cash: 3_000 * CONTRACT,
      },
    }
    const book = dayBook(1)
    book.add(0, 200 * DOLLAR, [large])
    const [day] = book.outcomes(10_000 * DOLLAR)
    expect(dollars(day, 10_000)).toBeCloseTo(10_200, 9)
    // 1.37 times the account buys 2,740 contracts, 0.61 times buys 1,220, and 7.3 times buys 14,600.
    for (const [times, contracts] of [
      [1.37, 2_740],
      [0.61, 1_220],
      [7.3, 14_600],
      [1.001, 2_002],
    ] as const) {
      const made = dollars(day, 10_000 * times) - 10_000 * times
      expect(Math.abs(made - contracts / 10)).toBeLessThanOrEqual(0.1)
    }
    // Below a thousand contracts the day is counted again: 0.25 times the account buys 500 of them.
    expect(dollars(day, 2_500) - 2_500).toBeCloseTo(50, 9)
    expect(dollars(day, 2_504) - 2_504).toBeCloseTo(50, 9)
    expect(dollars(day, 2_505) - 2_505).toBeCloseTo(50.1, 9)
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
    // A hundredth of the account pays for 2.12 contracts, so it buys two and loses a fifth as much.
    expect(dollars(third, 1.1)).toBeCloseTo(1.1 - 0.2 * 5.175, 9)
    // A thousandth of it pays for none.
    expect(dollars(third, 0.11)).toBe(0.11)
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
    // Eight days nearly double the account: 9, 18, 34, 66, 128, 247, 477 and 922 contracts win.
    const small = 5 * DOLLAR + (9 + 18 + 34 + 66 + 128 + 247 + 477 + 922) * WIN
    const noRange = { low: -1, middle: -1, high: Infinity, profitable: -1 }

    it("ends close to where the account did when every day won", () => {
      const result = trade(
        BUY,
        forty(() => false),
        account
      )
      expect(small).toBe(922_232_500)
      // After the eight days every order is cut to a thousand contracts, and each wins 482.50 dollars.
      expect(result).toMatchObject({
        end: small + 32 * 1_000 * WIN,
        capped: 32,
        trimmed: 0,
      })
      expect(result.end).toBe(16_362_232_500)
      // In any order the account needs about eight days to get there, and then adds 482.50 dollars a day.
      // The slowest day made it 1.8685 times what it was, and no day can make it more than 1.9324 times.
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
      expect(result.end).toBe(6_362_232_500)

      const { low, high, profitable } = result.range ?? noRange
      // Whatever the order of the days, none of them makes more than a thousand contracts that win.
      expect(high).toBeLessThanOrEqual(5 * DOLLAR + 40 * 1_000 * WIN)
      // A day that loses takes nearly all of a small account with it, and what is left
      // no longer pays for one contract. That happens in many an order of these days.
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
      // One percent of the account is a dollar or two. The smallest trade is $5, which takes 10 contracts.
      const sizing = { kind: "percent", percent: 1 } as const
      const account = money(sizing, {
        money: { sizing, minTrade: 5 * DOLLAR, maxTrade: null },
      })
      const result = trade(BUY, winners, account)
      const end = 100 * DOLLAR + 40 * 10 * WIN
      expect(result.end).toBe(end)
      // Every day adds what ten contracts win, wherever it comes. Days that grew
      // the account by a share of it would add more and more, and the paths would differ.
      expect(result.range).toMatchObject({
        low: end,
        middle: end,
        high: end,
        profitable: 1,
      })
    })

    it("buys one contract where the stake is too small for one, in every order of the days", () => {
      // One percent of $10 to $30 never pays for a contract, so each day buys one.
      const account = money(
        { kind: "percent", percent: 1 },
        { start: 10 * DOLLAR }
      )
      const result = trade(BUY, winners, account)
      const end = 10 * DOLLAR + 40 * WIN
      expect(result.end).toBe(end)
      expect(result.range).toMatchObject({ low: end, middle: end, high: end })
    })

    it("keeps to the largest trade in every order of the days", () => {
      // Everything goes in, up to the largest trade of $20, which buys 38 contracts.
      const sizing = { kind: "percent", percent: 100 } as const
      const account = money(sizing, {
        start: 5 * DOLLAR,
        money: { sizing, minTrade: 0, maxTrade: 20 * DOLLAR },
      })
      const result = trade(BUY, winners, account)
      // 9, 18 and 34 contracts, and 38 on each of the other 37 days. That is the sizer's bound, not the largest order.
      const end = 5 * DOLLAR + (9 + 18 + 34 + 37 * 38) * WIN
      expect(result).toMatchObject({ end, capped: 0 })
      expect(end).toBe(712_827_500)
      const { low, high } = result.range ?? noRange
      expect(high).toBeLessThanOrEqual(5 * DOLLAR + 40 * 38 * WIN)
      // Any order of these days needs about three of them to reach the largest trade.
      expect(low).toBeGreaterThan(end - 3 * 38 * WIN)
    })
  })

  it("leaves an account where it is once it cannot pay for one contract", () => {
    // 60¢ and a percent of them a trade: every trade is the one contract that the sizer buys at least.
    // Two days in three win 48.25¢, and the third loses 51.75¢.
    const lost = (day: number): boolean => day % 3 === 2
    const days = Array.from({ length: 40 }, (_, day) =>
      calm({
        ticker: `TEST-${day}`,
        openTs: OPEN + day * DAY,
        result: lost(day) ? "no" : "yes",
      })
    )
    const account = money({ kind: "percent", percent: 1 }, { start: 600_000 })
    const result = trade(BUY, days, account, { seed: 7 })
    expect(result).toMatchObject({
      end: 600_000 + 27 * WIN + 13 * LOSS,
      trades: 40,
      skipped: 0,
    })
    // The same draws, played by the rule itself: a day trades one contract while the account pays for it.
    const random = createRandom(7)
    const ends = Array.from({ length: PATHS }, () => {
      let worth = 600_000
      for (const day of drawDays(40, random))
        if (worth >= -LOSS) worth += lost(day) ? LOSS : WIN
      return worth
    }).sort((a, b) => a - b)
    // The 100th, the 1,000th, and the 1,900th of the 2,000 ends.
    expect(result.range).toEqual({
      paths: PATHS,
      low: ends[99],
      middle: ends[999],
      high: ends[1_899],
      profitable: ends.filter((end) => end > 600_000).length / PATHS,
    })
    // A path whose first day loses holds 8.25¢ from then on. A third of the paths begin that way.
    expect(result.range?.low).toBe(600_000 + LOSS)
    expect(result.range?.profitable).toBeLessThan(0.7)
    expect(result.range?.profitable).toBeGreaterThan(0.6)
  })

  it("is left out while fewer than twenty days traded", () => {
    const account = money({ kind: "contracts", contracts: 1 })
    expect(trade(BUY, daily(19), account).range).toBeNull()
    expect(trade(BUY, daily(20), account).range).not.toBeNull()
  })
})
