/**
 * An hour of a ladder rule in a backtest, in the checks of its result, and in an account:
 * everywhere it is one market. The hour itself is made in `ladder-hour.ts` and replayed in
 * `ladder-replay.ts`, each with a test of its own.
 */
import { describe, expect, it } from "vitest"

import { DEFAULT_ACCOUNT } from "../account"
import type { AccountSettings } from "../account"
import type { BacktestTrade, TestMarket } from "../backtest"
import { feePerContract } from "../fees"
import { STANDARD_FEES } from "../risk/account"
import { BOT_REACTION } from "../rule"
import type { Rule } from "../rule"
import { LADDER_ABOVE_98 } from "../rules/ladder-above-98"
import { bitcoinDays } from "../testing/bitcoin-days"
import { DOLLAR, PRICE_ONE } from "../units"
import type { Micros, Price } from "../units"
import {
  backtestProblem,
  marketsFor,
  replayRun,
  runBacktest,
  runSetBacktest,
} from "./backtest"
import type { BacktestInput, SetBacktestPart } from "./backtest"
import { withWindowStrikes } from "./ladder-hour"
import { runChecks } from "./robust"
import { summarize } from "./stats"
import {
  barsFrom,
  ladderHour,
  ladderStrike as strike,
  ruleWith,
  yesAt99 as yes,
} from "./testing"

const DAYS = bitcoinDays({ seed: 11, days: 30, levels: 20 })
const WINDOWS = DAYS.flatMap(({ windows }) => windows)
/** Levels as the history job saves them, with the strike of the window that closes with their hour. */
const LEVELS = withWindowStrikes(
  DAYS.flatMap(({ hourly }) => hourly),
  WINDOWS
)
const dataset = { id: "btc-hourly", version: "1", lockedFrom: Infinity }

const inputOf = (
  changes: Partial<BacktestInput> = {},
  markets: readonly TestMarket[] = LEVELS
): BacktestInput => ({
  ...{ rule: LADDER_ABOVE_98, markets, reaction: BOT_REACTION, dataset },
  ...{ locked: false, tried: 1, ...changes },
})
const hourOf = ({ exitTs }: BacktestTrade): number => exitTs

describe("a backtest of a ladder rule", () => {
  const { markets, trades } = replayRun(inputOf())
  const result = runBacktest(inputOf())

  it("counts an hour as one market, whatever strike was bought", () => {
    expect(markets.length).toBeGreaterThan(600)
    expect(markets.every(({ kind }) => kind === "ladder")).toBe(true)
    expect(trades.length).toBeGreaterThan(100)
    expect(new Set(trades.map(hourOf)).size).toBe(trades.length)
    expect(result.all).toMatchObject({
      trades: trades.length,
      markets: trades.length,
    })
    // Two strikes of one hour are two trades on one market.
    const twice: Rule = { ...LADDER_ABOVE_98, maxEntries: 2 }
    const { all } = runBacktest(inputOf({ rule: twice }))
    expect(all.trades).toBeGreaterThan(all.markets)
    expect(all.markets).toBe(result.all.markets)
  })

  it("breaks the last quarter down by the minute", () => {
    const from = result.bySecondsLeft.map((one) => one.from)
    // The first look is 14 minutes before the close, and its order gets there a moment later.
    expect(from).toEqual(Array.from({ length: 13 }, (_, i) => 60 + 60 * i))
    for (const { from, to } of result.bySecondsLeft) expect(to - from).toBe(60)
  })

  it("takes hours that are made already as they are", () => {
    const once = marketsFor(LADDER_ABOVE_98, LEVELS)
    const again = marketsFor(LADDER_ABOVE_98, once)
    expect(again.every((hour, i) => hour === once[i])).toBe(true)
    expect(replayRun(inputOf({}, once)).trades).toEqual(trades)
    // They are no markets of a rule for single levels.
    expect(marketsFor(ruleWith({ market: "above" }), once)).toEqual([])
  })

  it("says what is missing, and that nothing has to be done about it", () => {
    const problem = (all: readonly TestMarket[]): string | null =>
      backtestProblem(LADDER_ABOVE_98, all)
    expect(problem(LEVELS)).toBeNull()
    const without = LEVELS.map(({ windowStrike: _, ...one }) => one)
    const why =
      "This data does not say yet which levels of an hour this rule looks at. The data job adds that by itself."
    expect(problem(without)).toBe(why)
    // A run says the same, although no market of the rule is left in it.
    expect(() => runBacktest(inputOf({}, without))).toThrow(why)
    expect(problem(WINDOWS)).toBe("There is no data for this kind of market.")
    expect(problem(LEVELS.map(({ nightly: _, ...one }) => one))).toBe(
      "This rule needs ktrader's own odds, and this data comes without them."
    )
  })
})

describe("the checks of a ladder rule", () => {
  const input = inputOf()
  const { trades } = replayRun(input)
  const checks = runChecks(input, { runs: 200 })

  it("start from the run, hour by hour", () => {
    expect(checks.real).toEqual(summarize(trades))
    expect(checks.luck.early).toBe(0)
    expect(checks.luck.real).toBe(checks.real.pnl)
  })

  it("count an order that found its price gone at what its own strike paid", () => {
    const { stats, missed } = checks.later
    expect(missed.orders).toBeGreaterThan(10)
    // One order an hour: it trades, or it misses and the hour is over.
    expect(stats.trades + missed.orders).toBe(trades.length)
    expect(stats.pnl + missed.paper).toBe(checks.real.pnl)
  })

  it("give each strike the signals of the strike at its place in the hour a day before", () => {
    const [old] = checks.oldSignals ?? []
    expect(old?.stats.trades).toBeGreaterThan(50)
    expect(old?.stats.markets).toBe(old?.stats.trades)
    // The odds of the made-up days know more than the prices do. Those of another day know nothing.
    expect(checks.real.net).toBeGreaterThan(0)
    expect(old?.stats.net).toBeLessThan(checks.real.net)
  })
})

/** A hundred dollars and half of the Kelly stake. It follows what the trades bring in only when asked, and then no trade fades. */
const START = 100 * DOLLAR
const half = (follows = false): AccountSettings => ({
  ...DEFAULT_ACCOUNT,
  start: START,
  money: {
    ...DEFAULT_ACCOUNT.money,
    edge: { follows, priorOrders: 10, halfLifeDays: 0 },
  },
})
const HALF = half()

/** What a contract costs with its fee, in price units. */
const eachAt = (price: Price): number =>
  price + feePerContract(price, STANDARD_FEES, "taker")
/** How many hundredths of a contract half of the Kelly stake buys, when `used` of the stake is at work already. */
function halfKelly(
  worth: Micros,
  { price = 9_900, odds = 9_990, used = 0 } = {}
): number {
  const each = eachAt(price)
  const stake = (0.5 * worth * (odds - each)) / (PRICE_ONE - each)
  return Math.floor((stake - used) / each + 1e-9)
}
/** What so many hundredths cost with their fee. The balance is rounded down to a hundredth of a cent. */
const paid = (qty: number, price = 9_900): Micros =>
  Math.ceil((qty * eachAt(price)) / 100 - 1e-6) * 100
const won = (qty: number, price?: Price): Micros =>
  qty * PRICE_ONE - paid(qty, price)

describe("the account of a ladder rule", () => {
  it("has one stake an hour, of the size worked out by hand", () => {
    const { trades } = replayRun(inputOf())
    const strikes = new Map(
      marketsFor(LADDER_ABOVE_98, LEVELS).flatMap((hour) =>
        hour.kind === "ladder"
          ? hour.strikes.map((one) => [one.ticker, one] as const)
          : []
      )
    )
    let worth = START
    for (const { ticker, side, entryTs, entryPrice, exitPrice } of trades) {
      const bars = strikes.get(ticker)
      if (!bars) throw new Error(`${ticker} is no strike of an hour.`)
      const minute = Math.floor((entryTs - bars.openTs) / 60_000)
      const yesOdds = bars.odds[minute - 1] ?? NaN
      const odds = side === "yes" ? yesOdds : PRICE_ONE - yesOdds
      const qty = halfKelly(worth, { price: entryPrice, odds })
      worth += qty * exitPrice - paid(qty, entryPrice)
    }
    const { account } = runBacktest(inputOf({ account: HALF }))
    expect(account).toMatchObject({
      end: worth,
      trades: trades.length,
      skipped: 0,
      trimmed: 0,
    })
  })

  it("counts one order an hour in the measured edge", () => {
    const { account } = runBacktest(inputOf({ account: half(true) }))
    expect(account?.trades).toBeGreaterThan(100)
    expect(account?.edge?.reading.orders).toBe(account?.trades)
  })
})

describe("the stake of an hour", () => {
  const part = (
    rule: Rule,
    ...markets: readonly TestMarket[]
  ): SetBacktestPart => ({ rule, markets, dataset, share: 1 })
  const made = (
    parts: readonly SetBacktestPart[],
    account: AccountSettings = HALF
  ): number[] =>
    runSetBacktest({
      parts,
      account,
      reaction: BOT_REACTION,
      locked: false,
    }).account.parts.map((one) => one.made)

  const FIRST = halfKelly(START)
  /** What the account is worth once these are bought: the fee is gone. */
  const after = (qty: number): Micros => START - paid(qty) + qty * 9_900
  /** What the first purchase leaves of the stake. */
  const REST = halfKelly(after(FIRST), { used: FIRST * 9_900 })

  /** Looks from the fourth minute on. */
  const later: Rule = {
    ...LADDER_ABOVE_98,
    filters: {
      ...LADDER_ABOVE_98.filters,
      secondsLeft: { min: 120, max: 660 },
    },
  }
  /** Buys a contract by its own odds, once. */
  const single = (market: "above" | "updown"): Rule =>
    ruleWith({
      market,
      entry: { kind: "edge", minEdge: 0.25, odds: "model" },
      order: LADDER_ABOVE_98.order,
      filters: LADDER_ABOVE_98.filters,
    })
  const one = strike(0, { 2: yes(99.9) })
  const other = strike(1, { 5: yes(99.9) })

  it("is 45.04 contracts of the first hundred dollars, and a loss of them leaves a small rest", () => {
    // 99¢ and a fee of 0.0693¢. Odds of 99.9% make a Kelly share of 89.26%, and half of it is $44.63.
    expect([FIRST, REST]).toEqual([4_504, 2])
    expect(made([part(LADDER_ABOVE_98, ladderHour(one, other))])).toEqual([
      won(FIRST),
    ])
  })

  it("is one for all strikes, also where two strategies buy two of them", () => {
    const hour = ladderHour(one, other)
    expect(made([part(LADDER_ABOVE_98, hour), part(later, hour)])).toEqual([
      won(FIRST),
      won(REST),
    ])
  })

  it("counts an order that is still on its way to another strike", () => {
    // Both look at the same moment, and the second may not buy the first strike.
    const cheaper: Rule = {
      ...LADDER_ABOVE_98,
      filters: { ...LADDER_ABOVE_98.filters, price: { min: 90, max: 97.5 } },
    }
    const hour = ladderHour(
      strike(0, { 2: yes(99.9) }),
      strike(1, { 2: { ask: 97, odds: 99.7 } })
    )
    const rest = halfKelly(START, {
      ...{ price: 9_700, odds: 9_970, used: FIRST * 9_900 },
    })
    expect(rest).toBeGreaterThan(0)
    expect(made([part(LADDER_ABOVE_98, hour), part(cheaper, hour)])).toEqual([
      won(FIRST),
      won(rest, 9_700),
    ])
  })

  it("counts what the rule itself bought on another strike", () => {
    const twice: Rule = { ...LADDER_ABOVE_98, maxEntries: 2 }
    expect(made([part(twice, ladderHour(one, other))])).toEqual([
      won(FIRST) + won(REST),
    ])
  })

  it("is the share of a strategy for the whole hour too, in every order of the days", () => {
    const twice: Rule = { ...LADDER_ABOVE_98, maxEntries: 2 }
    const hours = Array.from({ length: 40 }, (_, day) => {
      const at = { openTs: one.openTs + day * 86_400_000 }
      return ladderHour(
        strike(0, { 2: yes(99.9) }, { ...at, ticker: `ONE-${day}` }),
        strike(1, { 5: yes(99.9) }, { ...at, ticker: `OTHER-${day}` })
      )
    })
    const { end, range } = runSetBacktest({
      parts: [{ ...part(twice, ...hours), share: 0.5 }],
      ...{ account: HALF, reaction: BOT_REACTION, locked: false },
    }).account
    let worth = START
    for (const _ of hours) {
      const first = Math.floor(halfKelly(worth) / 2)
      const now = worth - paid(first) + first * 9_900
      // Half of the stake is on the first strike. The other half is not for this strategy.
      const rest = halfKelly(now / 2, { used: first * 9_900 })
      expect(rest).toBeLessThan(first / 100)
      worth += won(first) + won(rest)
    }
    expect(end).toBe(worth)
    // Every day wins alike, so in every order of the days the account ends where it did.
    expect(range?.low).toBeGreaterThan(worth * 0.9999)
    expect(range?.high).toBeLessThan(worth * 1.0001)
  })

  it("counts what a rule for single levels holds on the hour, and not the other way round", () => {
    const above = single("above")
    // The level is none of the strikes that the ladder rule looks at.
    const far = strike(7, { 2: yes(99.9) })
    const hour = ladderHour(other, strike(2, {}))
    expect(made([part(above, far), part(LADDER_ABOVE_98, hour)])).toEqual([
      won(FIRST),
      won(REST),
    ])
    const late = strike(8, { 5: yes(99.9) })
    expect(
      made([part(LADDER_ABOVE_98, ladderHour(one)), part(above, late)])
    ).toEqual([won(FIRST), won(halfKelly(after(FIRST)))])
  })

  it("counts nothing that lies on another hour or on the 15-minute window", () => {
    const next = 3_600_000
    const tomorrow = strike(
      1,
      { 2: yes(99.9) },
      { ticker: "NEXT", openTs: other.openTs + next }
    )
    const window = barsFrom(
      Array.from({ length: 15 }, () => [98, 99] as const),
      { ticker: "WINDOW", odds: new Uint16Array(15).fill(9_990) }
    )
    // The window opens and closes with the last quarter of the hour, and its order is out first.
    expect(
      made([
        part(single("updown"), window),
        part(LADDER_ABOVE_98, ladderHour(other)),
        part(LADDER_ABOVE_98, ladderHour(tomorrow)),
      ])
    ).toEqual([
      won(FIRST),
      won(halfKelly(after(FIRST))),
      won(halfKelly(START + won(FIRST) + won(halfKelly(after(FIRST))))),
    ])
  })

  it("shares only the cash with the rest of the account", () => {
    const whole: AccountSettings = {
      ...HALF,
      money: { ...HALF.money, sizing: { kind: "kelly", fraction: 1 } },
    }
    const window = barsFrom(
      Array.from({ length: 15 }, () => [98, 99] as const),
      { ticker: "WINDOW", odds: new Uint16Array(15).fill(9_990) }
    )
    const { account } = runSetBacktest({
      parts: [
        part(single("updown"), window),
        part(LADDER_ABOVE_98, ladderHour(other)),
      ],
      ...{ account: whole, reaction: BOT_REACTION, locked: false },
    })
    // The first takes $89.25. The other one wants as much and gets what is left.
    expect(account).toMatchObject({ trades: 2, trimmed: 1, skipped: 0 })
    const [first, second] = account.parts
    expect(first?.made).toBe(won(9_009))
    expect(second?.made).toBeGreaterThan(won(1_000))
    expect(second?.made).toBeLessThan(won(1_100))
  })
})

describe("a set with a ladder rule", () => {
  const account = half(true)
  const alone = runBacktest(inputOf({ account })).account
  const ladder = {
    ...{ rule: LADDER_ABOVE_98, markets: LEVELS, dataset, share: 1 },
  }
  const play = (parts: readonly SetBacktestPart[]) =>
    runSetBacktest({
      ...{ parts, account, reaction: BOT_REACTION, locked: false },
    }).account

  it("makes what the rule makes alone when it is the only one", () => {
    if (!alone) throw new Error("The run has no account.")
    const { edge, ...rest } = alone
    const { parts, ...result } = play([ladder])
    expect(result).toEqual(rest)
    expect(parts).toMatchObject([
      { made: alone.end - START, trades: alone.trades, edge },
    ])
  })

  it("adds up to the last millionth with a rule for the windows that close with the hours", () => {
    const windows = {
      ...ladder,
      rule: { ...LADDER_ABOVE_98, market: "updown" as const },
      markets: WINDOWS,
    }
    const { parts, end, trades } = play([ladder, windows])
    expect(parts.reduce((so, { made }) => so + made, 0)).toBe(end - START)
    expect(parts.reduce((so, one) => so + one.trades, 0)).toBe(trades)
    for (const one of parts) expect(one.trades).toBeGreaterThan(100)
  })
})
