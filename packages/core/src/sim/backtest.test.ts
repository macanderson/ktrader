import { describe, expect, it } from "vitest"

import { DEFAULT_ACCOUNT } from "../account"
import type {
  BacktestStats,
  BacktestTrade,
  CalendarDay,
  MarketBars,
} from "../backtest"
import type { KnownEvent } from "../news"
import { STANDARD_FEES } from "../risk/account"
import { BOT_REACTION, HAND_REACTION } from "../rule"
import type { Reaction, Rule } from "../rule"
import {
  ENTRIES_BY_CHANGE,
  ENTRIES_BY_TURN,
  EXITS_BY_CHANGE,
  EXITS_BY_TURN,
} from "../rules/pace-test"
import { findVersion, STRATEGY_VERSIONS } from "../strategy/catalog"
import { SAMPLE_RULES } from "../testing/sample-rules"
import { createRandom } from "../testing/random"
import { FINE_TAILS, WHOLE_CENTS } from "../ticks"
import { CONTRACT } from "../units"
import {
  backtestProblem,
  barsProblem,
  savedDaysProblem,
  replayRun,
  runBacktest,
  runSettings,
} from "./backtest"
import type { BacktestInput } from "./backtest"
import { barsFrom, fairMarkets, OPEN, ruleWith } from "./testing"
import type { Row } from "./testing"

const DAY = 86_400_000
const NEVER = Number.MAX_SAFE_INTEGER

const inputOf = (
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
const test = (...asked: Parameters<typeof inputOf>) =>
  runBacktest(inputOf(...asked))

/** One market a day in which YES costs 50¢ after the first bar. Every third one loses. */
const daily = Array.from({ length: 60 }, (_, day) =>
  barsFrom(
    Array.from({ length: 15 }, () => [48, 50] as const),
    {
      ticker: `TEST-${day}`,
      openTs: OPEN + day * DAY,
      result: day % 3 === 0 ? "no" : "yes",
    }
  )
)
/** 48.25¢ after the fee when it wins, and -51.75¢ when it loses. */
const WIN = 482_500
const LOSS = -517_500

describe("runBacktest", () => {
  it("counts the money of a market that was settled at $0.40", () => {
    const odd = daily.map((one, day) =>
      day === 0 ? { ...one, result: 4_000 } : one
    )
    const pnlOf = (markets: readonly MarketBars[]): number =>
      test(ruleWith(), markets).all.pnl
    // The first market paid nothing before. Now each contract gets 40¢ back.
    expect(pnlOf(odd) - pnlOf(daily)).toBe(400_000)
    expect(test(ruleWith(), odd).all.trades).toBe(daily.length)
  })

  it("adds up every market", () => {
    const result = test(ruleWith(), daily)
    expect(result).toMatchObject({
      datasetId: "test",
      datasetVersion: "1",
      rule: ruleWith(),
      reaction: BOT_REACTION,
      locked: false,
      tried: 1,
      unfilled: 0,
    })
    const pnl = 40 * WIN + 20 * LOSS
    expect(result.all).toMatchObject({
      trades: 60,
      markets: 60,
      days: 60,
      pnl,
      net: pnl / 6_000,
      fees: 60 * 17_500,
      avgPaid: 5_000,
      winRate: 40 / 60,
      worstDay: LOSS,
      bestDay: WIN,
    })
    expect(result.trades).toHaveLength(60)
    expect(result.equity[0]).toEqual({ ts: OPEN, pnl: 0 })
    expect(result.equity).toHaveLength(61)
    expect(result.equity.at(-1)?.pnl).toBe(pnl)
  })

  it("breaks the result down without losing a trade", () => {
    const markets = fairMarkets({
      seed: 3,
      count: 2_000,
      bars: 15,
      stepMs: 60_000,
    })
    const rule = ruleWith({
      entry: { kind: "leader", pick: "leader" },
      exit: { after: 120 },
      maxEntries: 3,
    })
    const result = test(rule, markets)
    const { all, firstHalf, secondHalf, byMonth, byPrice, bySecondsLeft } =
      result
    for (const parts of [
      [firstHalf, secondHalf],
      byMonth.map(({ stats }) => stats),
      byPrice.map(({ stats }) => stats),
      bySecondsLeft.map(({ stats }) => stats),
    ])
      for (const key of ["trades", "pnl", "fees"] as const)
        expect(
          parts.reduce(
            (sum: number, stats: BacktestStats) => sum + stats[key],
            0
          )
        ).toBe(all[key])
    // No day is in both halves.
    expect(firstHalf.days + secondHalf.days).toBe(all.days)
    expect(Math.abs(firstHalf.days - secondHalf.days)).toBeLessThanOrEqual(1)

    expect(byMonth.map(({ month }) => month)).toEqual(["2026-12", "2027-01"])
    expect(byPrice.map(({ from, to }) => [from, to])).toEqual(
      [5, 6, 7, 8, 9].map((n) => [n * 1_000, (n + 1) * 1_000])
    )
    expect(bySecondsLeft[0]?.from).toBe(0)
    expect(bySecondsLeft.at(-1)?.to).toBe(840)
    for (const { from, to, stats } of byPrice)
      expect(stats.avgPaid >= from && stats.avgPaid < to).toBe(true)

    expect(result.trades).toHaveLength(200)
    expect(result.equity.length).toBeLessThanOrEqual(401)
    expect(result.equity.at(-1)?.pnl).toBe(all.pnl)
    const times = result.equity.map(({ ts }) => ts)
    expect(times).toEqual(times.toSorted((a, b) => a - b))
  })

  it("has no trouble with half a year of hourly markets", () => {
    // 200,000 of them, all with the same bars. Nobody pays 50¢, so there is nothing to work out.
    const [one] = daily
    if (!one) throw new Error("There is no market.")
    const markets = Array.from({ length: 200_000 }, (_, i): MarketBars => {
      const openTs = OPEN + Math.floor(i / 50) * 3_600_000
      return {
        ...one,
        ticker: `TEST-${i}`,
        kind: "above",
        openTs,
        closeTs: openTs + 15 * 60_000,
      }
    })
    const rule = ruleWith({
      market: "above",
      filters: { price: { min: 1, max: 2 } },
    })
    const result = test(rule, markets)
    expect(result.all.trades).toBe(0)
    expect(result.equity).toEqual([{ ts: OPEN, pnl: 0 }])
  })

  it("leaves the locked weeks alone until the one run that may use them", () => {
    const lockedFrom = daily[40]?.closeTs ?? 0
    const dataset = { id: "test", version: "1", lockedFrom }
    // What closes at that very moment is not locked yet.
    expect(test(ruleWith(), daily, { dataset }).all.trades).toBe(41)
    const last = test(ruleWith(), daily, { dataset, locked: true })
    expect(last.all.trades).toBe(19)
    expect(last.locked).toBe(true)
    const all = daily.slice(0, 41)
    expect(() => test(ruleWith(), all, { dataset, locked: true })).toThrow(
      "There is no data for this kind of market."
    )
  })

  it("asks more of a rule the more were tried before it", () => {
    // Wins two of three times at 50¢, on 180 days.
    const markets = Array.from({ length: 180 }, (_, day) => ({
      ...(daily[day % 60] ?? barsFrom([])),
      ticker: `TEST-${day}`,
      openTs: OPEN + day * DAY,
      closeTs: OPEN + day * DAY + 900_000,
    }))
    const once = test(ruleWith(), markets)
    expect(once.verdict).toBe("promising")
    expect(once.all.t).toBeGreaterThan(3)
    const often = test(ruleWith(), markets, { tried: 1_000 })
    expect(often.all.t).toBe(once.all.t)
    expect(often.neededT).toBeGreaterThan(often.all.t)
    expect(often.verdict).toBe("could_be_luck")
  })

  /** An event that keeps a rule out from `quietFrom` to `quietTo`, and was known long before. */
  const eventAt = (
    quietFrom: number,
    quietTo: number,
    known: Partial<KnownEvent> = {}
  ): KnownEvent => ({
    id: `test-${quietFrom}`,
    quietFrom,
    quietTo,
    knownFrom: quietFrom - 14 * DAY,
    ...known,
  })
  /** One calendar day for each market, with nothing in it but what is given. */
  const calendarOf = (
    events: Record<number, KnownEvent[]> = {}
  ): CalendarDay[] =>
    daily.map(({ openTs, closeTs }, day) => ({
      from: openTs,
      to: closeTs,
      events: events[day] ?? [],
    }))
  const careful = ruleWith({ filters: { skipNews: true } })

  it("stays out around the news of a day, and trades the same day without it", () => {
    const calendar = calendarOf({ 3: [eventAt(OPEN + 3 * DAY, NEVER)] })
    const quiet = calendarOf({
      3: [eventAt(OPEN + 3 * DAY, OPEN + 4 * DAY - 1)],
    })
    const free = test(careful, daily, { calendar: calendarOf() })
    expect(free.all.trades).toBe(60)
    const busy = test(careful, daily, { calendar: quiet })
    expect(busy.all.trades).toBe(59)
    expect(busy.trades.some(({ ticker }) => ticker === "TEST-3")).toBe(false)
    expect(busy.all.pnl).not.toBe(free.all.pnl)
    // Quiet for good from the fourth day on.
    expect(test(careful, daily, { calendar }).all.trades).toBe(3)
    // A rule that does not mind the news is left alone.
    expect(test(ruleWith(), daily, { calendar: quiet }).all.trades).toBe(60)
    for (const { ignored } of [free, busy]) expect(ignored).toEqual([])
  })

  it("comes back in when the quiet time is over", () => {
    // Quiet until five minutes after the open, by an event of the day before.
    const until = OPEN + DAY + 5 * 60_000
    const calendar = calendarOf({ 0: [eventAt(OPEN + DAY - 60_000, until)] })
    const { trades } = test(careful, daily, { calendar })
    const [, second, third] = trades
    expect(second?.entryTs).toBeGreaterThanOrEqual(until)
    expect((third?.entryTs ?? 0) - OPEN - 2 * DAY).toBeLessThan(5 * 60_000)
  })

  it("goes by an event only while the calendar had it", () => {
    /** When the rule bought in the fourth market. Its quiet time is that whole day. */
    const boughtAt = (known: Partial<KnownEvent>): number | undefined => {
      const open = OPEN + 3 * DAY
      const calendar = calendarOf({ 3: [eventAt(open, open + DAY, known)] })
      const { trades } = test(careful, daily, { calendar })
      expect(trades.length).toBeGreaterThanOrEqual(59)
      return trades.find(({ ticker }) => ticker === "TEST-3")?.entryTs
    }
    const bought = test(ruleWith(), daily).trades[3]?.entryTs ?? NaN
    const looked = bought - BOT_REACTION.delayMs
    expect(boughtAt({ knownFrom: looked })).toBeUndefined()
    // One moment later is too late for this look: nobody knew of the event yet.
    expect(boughtAt({ knownFrom: looked + 1 })).toBe(bought)
    // An office took it back before that look, or right after it.
    expect(boughtAt({ knownTo: looked })).toBe(bought)
    expect(boughtAt({ knownTo: looked + 1 })).toBe(bought + 60_000)
  })

  it("says that it did not know the news, when a rule asks for it", () => {
    const blind = test(careful, daily)
    expect(blind.ignored).toEqual(["skipNews"])
    expect(blind.all).toEqual(test(ruleWith(), daily).all)
    expect(test(ruleWith(), daily).ignored).toEqual([])
    // One day that nobody can speak for is enough.
    const calendar = calendarOf().slice(1)
    expect(test(careful, daily, { calendar }).ignored).toEqual(["skipNews"])
  })

  it("charges what the series charges", () => {
    const fees = { kind: "quadratic", multiplier: 0 } as const
    expect(test(ruleWith(), daily, { fees }).all.fees).toBe(0)
  })

  it("counts the orders that waited for nothing", () => {
    // Each market has room for three orders of three minutes, and one of four fills.
    const markets = daily.slice(0, 4).map((one, day) => {
      const low = one.bid.slice()
      if (day === 0) low[2] = 4_700
      return { ...one, low }
    })
    const rule = ruleWith({
      order: { kind: "wait", offset: 0, cancelAfter: 180, cancelOnMove: null },
    })
    const { all, unfilled } = test(rule, markets)
    expect([all.trades, unfilled]).toEqual([1, 9])
  })

  it("trades at the prices that a market takes", () => {
    const row: Row = [95.2, 95.5]
    const bars = Array.from({ length: 15 }, () => row)
    const paid = (
      kind: "updown" | "above",
      changes: Partial<BacktestInput> = {}
    ) => {
      const rule = ruleWith({
        market: kind,
        filters: { price: { min: 10, max: 99 } },
        order: { kind: "take", maxSlippage: 1 },
      })
      return test(rule, [barsFrom(bars, { kind })], changes).trades[0]
        ?.entryPrice
    }
    // Near the ends the 15-minute markets trade in tenths of a cent.
    expect(paid("updown")).toBe(9_550)
    expect(paid("above")).toBe(9_600)
    expect(paid("updown", { bands: WHOLE_CENTS })).toBe(9_600)
  })

  it("puts trades that end together in a fixed order", () => {
    const row = (ask: number): Row => [ask - 2, ask]
    /** Hourly markets of the same hour. Each costs 50¢ from a bar of its own on. */
    const hour = [3, 1, 2, 1].map((bar, i) =>
      barsFrom(
        Array.from({ length: 60 }, (_, at) => row(at < bar ? 90 : 50)),
        { kind: "above", ticker: `TEST-${i}` }
      )
    )
    const rule = ruleWith({
      market: "above",
      filters: {
        secondsLeft: { min: 0, max: 3_600 },
        price: { min: 40, max: 60 },
      },
    })
    for (const markets of [hour, hour.toReversed()]) {
      const { trades, bySecondsLeft } = test(rule, markets)
      expect(trades.map(({ ticker }) => ticker)).toEqual(
        [1, 3, 2, 0].map((i) => `TEST-${i}`)
      )
      // With an hour to go the steps are five minutes long.
      expect(bySecondsLeft).toMatchObject([
        { from: 3_300, to: 3_600, stats: { trades: 4 } },
      ])
    }
  })

  it("gets through ten thousand markets in a moment", () => {
    // Usually less than a second. Should this ever become slow, it runs into the time limit for tests.
    const markets = Array.from({ length: 10_000 }, (_, i) => ({
      ...(daily[i % 60] ?? barsFrom([])),
      ticker: `TEST-${i}`,
    }))
    const busy = ruleWith({
      exit: { target: 5, stop: 5, after: 60 },
      maxEntries: 5,
    })
    expect(test(busy, markets).all.trades).toBe(50_000)
  })

  it("gives the same answer every time, in whatever order the markets come", () => {
    const markets = fairMarkets({
      seed: 5,
      count: 300,
      bars: 15,
      stepMs: 60_000,
    })
    const rule = SAMPLE_RULES[0]?.rule ?? ruleWith()
    const first = test(rule, markets)
    expect(test(rule, markets)).toEqual(first)
    expect(test(rule, markets.toReversed())).toEqual(first)
  })
})

describe("a rule that no data can answer for", () => {
  const minutes = daily.slice(0, 2)
  const seconds = fairMarkets({ seed: 1, count: 2, bars: 900, stepMs: 1_000 })
  const withoutBitcoin = minutes.map((one) => ({
    ...one,
    index: new Float64Array(15),
  }))
  const WAIT = {
    kind: "wait",
    offset: 0,
    cancelAfter: 60,
    cancelOnMove: null,
  } as const

  it.each<[string, RegExp, Rule, readonly MarketBars[]]>([
    ["is not valid", /cannot fall/, ruleWith({ exit: { stop: 50 } }), minutes],
    ["is for other markets", /no data/, ruleWith({ market: "above" }), minutes],
    [
      "needs odds that were never known",
      /ktrader's own odds, and this data/,
      ruleWith({ entry: { kind: "edge", minEdge: 1, odds: "model" } }),
      minutes,
    ],
    [
      "sizes its orders by both odds combined",
      /ktrader's own odds, and this data/,
      ruleWith({ size: { kind: "kelly", fraction: 0.5, maxDollars: 100 } }),
      minutes,
    ],
    [
      "looks back less than a bar",
      /looks back 10 seconds/,
      ruleWith({
        entry: { kind: "bitcoin_move", bps: 5, seconds: 10, stance: "follow" },
      }),
      minutes,
    ],
    [
      "waits less than a bar",
      /orders wait 59 seconds/,
      ruleWith({ order: { ...WAIT, cancelAfter: 59 } }),
      minutes,
    ],
    [
      "sells within a bar",
      /after 30 seconds/,
      ruleWith({ exit: { after: 30 } }),
      minutes,
    ],
    [
      "sells within the last bar",
      /leaves itself 20 seconds/,
      ruleWith({
        filters: { secondsLeft: { min: 60, max: 900 } },
        exit: { beforeClose: 20 },
      }),
      minutes,
    ],
    [
      "takes turns that fall between two bars",
      /buys every 30 seconds/,
      ruleWith({ every: 30 }),
      minutes,
    ],
    [
      "takes every other turn between two bars",
      /buys every 90 seconds/,
      ruleWith({ every: 90 }),
      minutes,
    ],
    [
      "takes turns that no bar end comes soon after",
      /buys every 45 seconds/,
      ruleWith({ every: 45 }),
      minutes,
    ],
    [
      "buys only in a window that no bar ends in",
      /only between 5 and 45 seconds/,
      ruleWith({ filters: { secondsLeft: { min: 5, max: 45 } } }),
      minutes,
    ],
    [
      "buys only between two bar ends",
      /only between 70 and 110 seconds/,
      ruleWith({ filters: { secondsLeft: { min: 70, max: 110 } } }),
      minutes,
    ],
    [
      "buys only before the first bar of a 15-minute market has ended",
      /only between 841 and 900 seconds/,
      ruleWith({ filters: { secondsLeft: { min: 841, max: 900 } } }),
      minutes,
    ],
    [
      "takes its only turn at the open",
      /buys every 900 seconds.*only at the open/,
      ruleWith({ every: 900 }),
      minutes,
    ],
    [
      "has no turn in its window but the one at the open",
      /buys every 300 seconds.*only at the open/,
      ruleWith({
        every: 300,
        filters: { secondsLeft: { min: 601, max: 900 } },
      }),
      minutes,
    ],
    [
      "waits for a price where its only bar end is its least time left",
      /only between 60 and 100 seconds/,
      ruleWith({
        order: { ...WAIT, cancelAfter: 60 },
        filters: { secondsLeft: { min: 60, max: 100 } },
      }),
      minutes,
    ],
    [
      "quotes both sides on bars that are too long",
      /which of two quotes/,
      ruleWith({ entry: { kind: "always", side: "both" }, order: WAIT }),
      minutes,
    ],
    [
      "follows Bitcoin on data without it",
      /where Bitcoin was/,
      ruleWith({
        entry: { kind: "bitcoin_move", bps: 5, seconds: 60, stance: "follow" },
      }),
      withoutBitcoin,
    ],
    [
      "pulls its orders when Bitcoin moves, on data without it",
      /where Bitcoin was/,
      ruleWith({ order: { ...WAIT, cancelOnMove: 3 } }),
      withoutBitcoin,
    ],
    [
      "needs the window before",
      /back far enough/,
      ruleWith({ entry: { kind: "last_window", sd: 1, stance: "fade" } }),
      minutes,
    ],
    [
      "needs the size of orders",
      /how large orders were/,
      ruleWith({
        entry: {
          kind: "big_orders",
          dollars: 500,
          seconds: 60,
          stance: "fade",
        },
      }),
      minutes,
    ],
  ])("is refused when it %s", (_why, words, rule, markets) => {
    expect(() => test(rule, markets)).toThrow(words)
  })

  it("is told what is missing", () => {
    const rule = ruleWith({ exit: { after: 30 } })
    expect(backtestProblem(rule, minutes)).toBe(
      "This data has one price every 60 seconds, too few for this rule. It sells after 30 seconds."
    )
  })

  it("is fine when only some of the markets can answer", () => {
    const [first, ...others] = fairMarkets({
      seed: 1,
      count: 2,
      bars: 15,
      stepMs: 60_000,
    })
    if (!first) throw new Error("There is no market.")
    const bare = {
      ...first,
      lastWindowSd: null,
      bigNet: new Float32Array(15),
      index: new Float64Array(15),
    }
    // Some bars without big orders or without Bitcoin are nothing special.
    others[0]?.bigNet.fill(0, 0, 5)
    others[0]?.index.fill(0, 0, 5)
    for (const rule of [
      ruleWith({ entry: { kind: "last_window", sd: 1, stance: "fade" } }),
      ruleWith({
        entry: {
          kind: "big_orders",
          dollars: 500,
          seconds: 60,
          stance: "fade",
        },
      }),
      ruleWith({ order: { ...WAIT, cancelOnMove: 3 } }),
    ]) {
      expect(backtestProblem(rule, [bare])).toMatch(/This data does not/)
      expect(backtestProblem(rule, [bare, ...others])).toBeNull()
    }
  })

  it("is fine on data that is fine enough", () => {
    const both = ruleWith({
      entry: { kind: "always", side: "both" },
      order: { ...WAIT, cancelAfter: 5 },
      exit: { after: 5 },
    })
    expect(backtestProblem(both, seconds)).toBeNull()
    const fives = fairMarkets({ seed: 1, count: 1, bars: 180, stepMs: 5_000 })
    expect(backtestProblem(both, fives)).toBeNull()
    // Not every rule looks at Bitcoin.
    for (const rule of [ruleWith(), ruleWith({ order: WAIT })])
      expect(backtestProblem(rule, withoutBitcoin)).toBeNull()
    // One market with our own odds is enough.
    const kelly = ruleWith({
      size: { kind: "kelly", fraction: 0.5, maxDollars: 100 },
    })
    const known = minutes.map((one) => ({ ...one, odds: one.bid }))
    expect(
      backtestProblem(kelly, [...minutes, ...known.slice(0, 1)])
    ).toBeNull()
  })

  it("takes every turn that a bar ends at, or ends soon after", () => {
    for (const rule of [ruleWith({ every: 60 }), ruleWith({ every: 120 })])
      expect(backtestProblem(rule, minutes)).toBeNull()
    expect(backtestProblem(ruleWith({ every: 30 }), seconds)).toBeNull()
    // A turn that is seen under `TURN_MS` late is still taken.
    const fives = [
      barsFrom(
        Array.from({ length: 180 }, () => [48, 50] as const),
        { stepMs: 5_000 }
      ),
    ]
    expect(backtestProblem(ruleWith({ every: 32 }), fives)).toBeNull()
    const { trades } = test(ruleWith({ every: 32, maxEntries: 100 }), fives)
    expect(trades.reduce((sum, { qty }) => sum + qty, 0)).toBe(28 * CONTRACT)
    // A window without any turn leaves a bot nothing to buy either. A turn in it
    // that a bar ends at is enough, and short bars see the one at the open late.
    for (const rule of [
      ruleWith({ every: 180 }),
      ruleWith({
        every: 300,
        filters: { secondsLeft: { min: 100, max: 200 } },
      }),
      ruleWith({
        order: { ...WAIT, cancelAfter: 60 },
        filters: { secondsLeft: { min: 60, max: 120 } },
      }),
    ])
      expect(backtestProblem(rule, minutes)).toBeNull()
    expect(backtestProblem(ruleWith({ every: 900 }), fives)).toBeNull()
    expect(test(ruleWith({ every: 900 }), fives).trades).toHaveLength(1)
    // The quarter of an hour that a ladder rule trades begins like a market of 15 minutes.
    expect(barsProblem(ruleWith({ market: "ladder", every: 900 }), 60)).toMatch(
      /only at the open/
    )
    // One bar end is enough for a window.
    for (const secondsLeft of [
      { min: 60, max: 100 },
      { min: 800, max: 900 },
    ])
      expect(
        backtestProblem(ruleWith({ filters: { secondsLeft } }), minutes)
      ).toBeNull()
  })

  it("can go by the odds that the markets carry", () => {
    const rule = ruleWith({
      entry: { kind: "edge", minEdge: 5, odds: "model" },
    })
    const markets = daily.map((one, day) => ({
      ...one,
      // Every other day they say that YES is worth 60¢, only not right away.
      odds: new Uint16Array(15).fill(day % 2 ? 6_000 : 0, 3),
    }))
    expect(test(rule, markets).all).toMatchObject({ trades: 30, markets: 30 })
  })

  it("needs a reaction time and an honest count of tries", () => {
    for (const delayMs of [-1, NaN, Infinity]) {
      const reaction: Reaction = { kind: "bot", delayMs }
      expect(() => test(ruleWith(), daily, { reaction })).toThrow(/reaction/)
    }
    const reaction: Reaction = { kind: "bot", delayMs: 0 }
    expect(test(ruleWith(), daily, { reaction }).all.trades).toBe(60)
    expect(() => test(ruleWith(), daily, { tried: 0 })).toThrow(/at least one/)
  })
})

describe("a rule that goes by both odds combined", () => {
  const rule = ruleWith({
    entry: { kind: "edge", minEdge: 1, odds: "blended" },
  })
  const MIDNIGHT = OPEN - (OPEN % DAY)
  /** Four windows a day in which up costs 50¢. It wins seven times out of ten, and our own odds say so. */
  const markets = (() => {
    const random = createRandom(4)
    return Array.from({ length: 40 * 4 }, (_, i) =>
      barsFrom(
        Array.from({ length: 15 }, () => [49, 50] as const),
        {
          ticker: `TEST-${i}`,
          openTs: MIDNIGHT + (i * DAY) / 4,
          odds: new Uint16Array(15).fill(7_000),
          result: random.uniform() < 0.7 ? "yes" : "no",
        }
      )
    )
  })()
  const entriesOf = (trades: readonly BacktestTrade[]) =>
    trades.map(({ ticker, side, entryTs }) => ({ ticker, side, entryTs }))
  const { trades } = test(rule, markets)

  it("watches for two weeks, and then trades on what those taught", () => {
    expect(trades[0]).toMatchObject({ ticker: "TEST-56", side: "yes" })
    expect(trades).toHaveLength(markets.length - 56)
  })

  it("never knows a result before the day after", () => {
    // From the 20th day on everything goes against our own odds.
    const turned = markets.map((one, i) =>
      i < 20 * 4 ? one : { ...one, result: "no" as const }
    )
    const after = entriesOf(test(rule, turned).trades)
    const until = 21 * 4 - 56
    expect(after.slice(0, until)).toEqual(entriesOf(trades).slice(0, until))
    // After two weeks of that it no longer goes by them.
    expect(after.length).toBeLessThan(trades.length)
  })

  it("starts the locked weeks with what the open ones taught", () => {
    const lockedFrom = MIDNIGHT + 25 * DAY
    const dataset = { id: "test", version: "1", lockedFrom }
    const isLocked = ({ exitTs }: BacktestTrade) => exitTs > lockedFrom
    expect(test(rule, markets, { dataset }).trades).toEqual(
      trades.filter((trade) => !isLocked(trade))
    )
    expect(test(rule, markets, { dataset, locked: true }).trades).toEqual(
      trades.filter(isLocked)
    )
  })
})

describe("a rule that goes by the numbers of each night", () => {
  const edge = { kind: "edge", minEdge: 1, odds: "blended" } as const
  const fixed = ruleWith({ entry: edge })
  const nightly = ruleWith({ entry: { ...edge, numbers: "nightly" } })
  /**
   * Four windows a day in which up costs 50¢. It wins seven times out of ten. The
   * odds of the nights say so, and the usual ones say the opposite.
   */
  const markets = (() => {
    const random = createRandom(8)
    const odds = (value: number) => new Uint16Array(15).fill(value)
    return Array.from({ length: 40 * 4 }, (_, i) =>
      barsFrom(
        Array.from({ length: 15 }, () => [48, 50] as const),
        {
          ticker: `TEST-${i}`,
          openTs: OPEN - (OPEN % DAY) + (i * DAY) / 4,
          odds: odds(3_000),
          nightly: {
            odds: odds(7_000),
            expectedMove: 0.002,
            lastWindowSd: 0.5,
          },
          result: random.uniform() < 0.7 ? "yes" : "no",
        }
      )
    )
  })()
  /** The same markets when the odds of the nights are all there is. */
  const onlyNightly = markets.map(
    ({ nightly: known, ...bars }): MarketBars => ({ ...bars, ...known })
  )

  it("makes what its twin makes where these are the only odds", () => {
    const run = (rule: Rule, on: readonly MarketBars[]) => {
      const { rule: _, ...result } = test(rule, on, {
        account: DEFAULT_ACCOUNT,
      })
      return result
    }
    const found = run(nightly, markets)
    expect(found).toEqual(run(fixed, onlyNightly))
    // Two weeks of odds that were right have to come first.
    expect(found.all.trades).toBe(markets.length - 56)
    expect(found.trades.every(({ side }) => side === "yes")).toBe(true)
  })

  it("changes nothing for a rule that does not ask", () => {
    const bare = markets.map(({ nightly: _, ...bars }): MarketBars => bars)
    expect(test(fixed, markets)).toEqual(test(fixed, bare))
    expect(replayRun(inputOf(fixed, markets)).markets).toEqual(markets)
  })

  it("is not tested on odds from other numbers", () => {
    const bare = markets.map(({ nightly: _, ...bars }): MarketBars => bars)
    expect(backtestProblem(nightly, bare)).toMatch(/ktrader's own odds/)
    expect(backtestProblem(fixed, bare)).toBeNull()
    expect(backtestProblem(nightly, markets)).toBeNull()
    // Where only the usual odds are known, the rule buys nothing.
    const [from, to] = [80, 100]
    const holed = markets.map((one, i) =>
      i >= from && i < to ? (bare[i] ?? one) : one
    )
    const { trades } = replayRun(inputOf(nightly, holed))
    expect(trades).toHaveLength(markets.length - 56 - (to - from))
    const unknown = holed.slice(from, to).map(({ ticker }) => ticker)
    expect(trades.filter(({ ticker }) => unknown.includes(ticker))).toEqual([])
  })
})

describe("the strategies that buy in turns", () => {
  // Those that buy at the price and the edge of these markets. `rules/above-98.test.ts` has the one that wants another price, and the test of `learned-odds@13` below the one that wants a smaller edge.
  const inTurns = STRATEGY_VERSIONS.filter(
    ({ rule: { every, filters, entry, pace } }) =>
      every &&
      // Those with a pace buy once in a window, and have a test of their own below.
      pace === undefined &&
      filters.price.min <= 80 &&
      !(entry.kind === "edge" && entry.maxEdge !== undefined)
  )
  const named = (name: string): Rule => {
    const version = inTurns.find((one) => one.name === name)
    if (!version) throw new Error(`No version is called ${name}.`)
    return version.rule
  }
  /** Four windows a day in which up costs 80¢, 81.12¢ with its fee. It wins nineteen times out of twenty. Our own odds say `says`, whatever numbers they come from. */
  const marketsWith = (says: number) => {
    const random = createRandom(6)
    const odds = new Uint16Array(15).fill(says)
    return Array.from({ length: 40 * 4 }, (_, i) =>
      barsFrom(
        Array.from({ length: 15 }, () => [79, 80] as const),
        {
          ticker: `TEST-${i}`,
          openTs: OPEN - (OPEN % DAY) + (i * DAY) / 4,
          odds,
          nightly: { odds, expectedMove: null, lastWindowSd: null },
          result: random.uniform() < 0.95 ? "yes" : "no",
        }
      )
    )
  }
  const markets = marketsWith(9_500)

  it.each(inTurns.map(({ name, rule }) => [name, rule] as const))(
    "buy on bars of a minute: %s",
    (_name, rule) => {
      const { all, trades, missed } = test(rule, markets)
      expect(all.trades).toBe(markets.length - 56)
      // Thirteen turns in every window, one contract in each.
      expect(trades.every(({ qty }) => qty === 13 * CONTRACT)).toBe(true)
      expect(missed).toBe(0)
      expect(all.net).toBeGreaterThan(0)
    }
  )

  it("tests the pace of a minute on such bars, and refuses a pace that they cannot show", () => {
    for (const rule of [ENTRIES_BY_TURN, EXITS_BY_TURN]) {
      const { all, trades } = test(rule, markets)
      expect(all.trades).toBe(markets.length - 56)
      expect(trades.every(({ qty }) => qty === CONTRACT)).toBe(true)
    }
    for (const rule of [ENTRIES_BY_CHANGE, EXITS_BY_CHANGE]) {
      const words = /at every change of the market/
      expect(() => test(rule, markets)).toThrow(words)
      expect(savedDaysProblem(rule)).toMatch(words)
      // One price a second is as near to it as saved data gets.
      expect(barsProblem(rule, 1)).toBeNull()
    }
  })

  it("share the turns between learned-odds@12 and learned-odds@13: what a rule without a highest edge buys, one of them buys", () => {
    const [main, small] = ["learned-odds@12", "learned-odds@13"].map(
      (id) => findVersion(id)!.rule
    ) as [Rule, Rule]
    if (small.entry.kind !== "edge") throw new Error("No edge rule.")
    const open = { ...small, entry: { ...small.entry, maxEdge: undefined } }
    // The combined odds move toward our own as those prove right, so the edge grows past 1¢ within the test.
    const growing = marketsWith(8_475)
    const bought = (rule: Rule): Map<string, number> =>
      new Map(test(rule, growing).trades.map((one) => [one.ticker, one.qty]))
    const [all, large, little] = [bought(open), bought(main), bought(small)]
    expect(large.size).toBeGreaterThan(20)
    expect(little.size).toBeGreaterThan(20)
    for (const [ticker, qty] of all)
      expect((large.get(ticker) ?? 0) + (little.get(ticker) ?? 0)).toBe(qty)
    expect(new Set([...large.keys(), ...little.keys()]).size).toBe(all.size)
    // Where our own odds are far from the price, there is no small edge.
    expect(test(small, markets).all.trades).toBe(0)
  })

  it.each([
    ["Favorites, bid first", "Favorites, pays up to 10¢ more"],
    [
      "Favorites with edges above 0.5¢, bid first",
      "Favorites with edges above 0.5¢, pays up to 10¢ more",
    ],
  ])("make on bars of a minute with %s what they make with %s", (bid, take) => {
    const [first, atOnce] = [bid, take].map((name) =>
      test(named(name), markets)
    )
    // What a filled bid saves is not in it, and the result says so.
    expect(first?.all).toEqual(atOnce?.all)
    const sent = 13 * (markets.length - 56)
    expect(first?.bids).toEqual({ sent, filled: 0, unseen: sent })
    expect(atOnce).not.toHaveProperty("bids")
  })
})

describe("what a run sets alike in every market", () => {
  // YES costs 50¢ at the end of the first bar and 90¢ from the end of the second on.
  const away = (stepMs: number): MarketBars =>
    barsFrom(
      Array.from({ length: 900_000 / stepMs }, (_, bar): Row =>
        bar === 0 ? [48, 50] : [88, 90]
      ),
      { stepMs }
    )
  const upTo60 = ruleWith({ filters: { price: { min: 10, max: 60 } } })

  it("is the rule, the time on the way, the fees, and the steps of a price", () => {
    const input: BacktestInput = {
      rule: upTo60,
      markets: [away(60_000)],
      reaction: HAND_REACTION,
      dataset: { id: "test", version: "1", lockedFrom: NEVER },
      locked: false,
      tried: 1,
    }
    expect(runSettings(input)).toEqual({
      rule: upTo60,
      delayMs: 6_000,
      fees: STANDARD_FEES,
      bands: FINE_TAILS,
    })
    const other: Partial<BacktestInput> = {
      fees: { kind: "flat", multiplier: 2 },
      bands: WHOLE_CENTS,
    }
    expect(runSettings({ ...input, ...other })).toMatchObject(other)
  })

  it.each([
    ["a bot", BOT_REACTION],
    ["a person", HAND_REACTION],
  ] as const)(
    "lets an order by %s meet the price of the last bar that ended on its way",
    (_who, reaction) => {
      // No bar of a minute ends while the order is on its way, so it pays the 50¢ that the rule saw.
      const minutes = test(upTo60, [away(60_000)], { reaction })
      expect(minutes.trades.map(({ entryPrice }) => entryPrice)).toEqual([
        5_000,
      ])
      expect(minutes.missed).toBe(0)
      // Bars of a second show that YES costs 90¢ by then, which is past the order's limit.
      const seconds = test(upTo60, [away(1_000)], { reaction })
      expect(seconds.trades).toEqual([])
      expect(seconds.missed).toBe(1)
    }
  )
})

describe("in a market where every price is fair", () => {
  const markets = fairMarkets({
    seed: 11,
    count: 2_000,
    bars: 15,
    stepMs: 60_000,
  })
  const net = (rule: Rule, changes: Partial<BacktestInput> = {}): number =>
    test(rule, markets, changes).all.net
  const follow = ruleWith({
    entry: { kind: "bitcoin_move", bps: 2, seconds: 60, stance: "follow" },
    exit: { after: 60 },
    maxEntries: 5,
  })
  const fade = {
    ...follow,
    entry: { ...follow.entry, stance: "fade" },
  } as Rule

  // In cents per contract and before fees. Getting in costs half the spread, and so does getting out in a
  // hurry. A target only sells once the price is past it, which gives away what comes after.
  it.each<[string, Partial<Rule["exit"]>, cost: number, give: number]>([
    ["holds to the result", {}, 0.5, 0.06],
    ["sells after a while", { after: 120 }, 1, 0.12],
    ["has a stop", { stop: 5 }, 1, 1],
    [
      "sells into the bid at its target",
      { target: 5, targetStyle: "take" },
      1,
      1,
    ],
    ["waits at its target", { target: 5 }, 2, 1],
    ["has all of them", { target: 5, stop: 5, after: 180 }, 1.5, 1],
  ])(
    "a rule that %s loses what it costs, by bot or by hand",
    (_what, exit, cost, give) => {
      const loses = (reaction: Reaction): number => {
        const sides = (["yes", "no"] as const).map((side) =>
          test(ruleWith({ entry: { kind: "always", side }, exit }), markets, {
            reaction,
          })
        )
        const sum = (pick: (all: BacktestStats) => number): number =>
          sides.reduce((total, { all }) => total + pick(all), 0)
        const lost = -(sum(({ pnl }) => pnl) + sum(({ fees }) => fees)) / 10_000
        return lost / sum(({ trades }) => trades)
      }
      const byBot = loses(BOT_REACTION)
      expect(Math.abs(byBot - cost)).toBeLessThan(give)
      // Where there is nothing to gain, being late cannot help.
      const byHand = loses(HAND_REACTION) - byBot
      expect(byHand).toBeGreaterThan(-0.02)
      expect(byHand).toBeLessThan(0.2)
    }
  )

  it("an order at the price it saw buys just what one with room buys, near the ends too", () => {
    // Near 0¢ and 100¢ a price has steps of a tenth of a cent, and a minute often moves it by 30 of them.
    // Were an order to miss whenever the price is higher at the end of that minute, it would buy only
    // before a fall, and a fair market would look like a losing one. The bars show no price inside a
    // minute, so both orders meet the price that the rule saw.
    const made = (side: "yes" | "no", min: number, maxSlippage: number) => {
      const rule = ruleWith({
        entry: { kind: "always", side },
        filters: { price: { min, max: min + 8 } },
        order: { kind: "take", maxSlippage },
      })
      const { all, missed } = test(rule, markets)
      return { all, missed }
    }
    for (const side of ["yes", "no"] as const)
      for (const min of [2, 90]) {
        const exact = made(side, min, 0)
        expect(exact.all.trades).toBeGreaterThan(500)
        expect(exact.missed).toBe(0)
        expect(exact).toEqual(made(side, min, 10))
      }
  })

  it("nothing is gained by following Bitcoin or betting against it", () => {
    for (const rule of [follow, fade]) {
      expect(net(rule)).toBeLessThan(-200)
      expect(net(rule)).toBeGreaterThan(-600)
    }
  })

  it("a rule would gain a lot if it saw one bar ahead, so none of ours does", () => {
    // The same markets with Bitcoin's readings moved one bar to the front: now they give the future away.
    const leaky = markets.map((bars) => {
      const index = bars.index.slice()
      index.copyWithin(0, 1)
      return { ...bars, index }
    })
    expect(test(follow, leaky).all.net).toBeGreaterThan(100)
    expect(test(follow, leaky).verdict).toBe("promising")
    expect(net(follow)).toBeLessThan(-200)
  })

  it("a waiting order cannot pick the trades that suit it", () => {
    const waiting = ruleWith({
      order: { kind: "wait", offset: 0, cancelAfter: 120, cancelOnMove: null },
      exit: { target: 2, after: 120 },
      maxEntries: 5,
    })
    // It pays no fee and gets the spread. What passes its price takes all of that back.
    expect(net(waiting)).toBeLessThan(0)
  })

  it("a bid that goes first gains nothing either", () => {
    const fives = fairMarkets({
      seed: 12,
      count: 600,
      bars: 180,
      stepMs: 5_000,
    })
    /** What a contract costs before its fee, in cents, when both sides are bought once a minute. */
    const costs = (bidFirst?: number): number => {
      const trades = (["yes", "no"] as const).flatMap((side) => {
        const rule = ruleWith({
          entry: { kind: "always", side },
          every: 60,
          maxEntries: 13,
          filters: { secondsLeft: { min: 120, max: 840 } },
          order: {
            kind: "take",
            maxSlippage: 10,
            ...(bidFirst !== undefined && { bidFirst }),
          },
        })
        const run = replayRun({
          rule,
          markets: fives,
          reaction: BOT_REACTION,
          dataset: { id: "test", version: "1", lockedFrom: NEVER },
          locked: false,
          tried: 1,
        })
        if (bidFirst !== undefined) {
          const { sent = 0, filled = 0, unseen = NaN } = run.bids ?? {}
          // Both happened, often: bids that filled, and bids that did not.
          expect(filled / sent).toBeGreaterThan(0.1)
          expect(filled / sent).toBeLessThan(0.9)
          expect(unseen).toBe(0)
        }
        return run.trades
      })
      const sum = (of: (trade: BacktestTrade) => number): number =>
        trades.reduce((so, trade) => so + of(trade), 0)
      return (
        -sum(({ pnl, fees }) => pnl + fees) /
        sum(({ qty }) => qty / CONTRACT) /
        10_000
      )
    }
    // Half of the spread of a cent.
    expect(Math.abs(costs() - 0.5)).toBeLessThan(0.05)
    // A bid that fills pays less than the ask. It fills when the price has just fallen through it, and that takes it back.
    for (const seconds of [5, 20]) {
      expect(costs(seconds)).toBeGreaterThan(0)
      expect(costs(seconds)).toBeLessThan(3)
    }
  })

  it("hardly any rule looks promising", () => {
    const verdicts = SAMPLE_RULES.filter(
      ({ rule }) => backtestProblem(rule, markets) === null
    ).map(({ rule }) => test(rule, markets).verdict)
    expect(verdicts.length).toBeGreaterThanOrEqual(4)
    expect(verdicts).not.toContain("promising")
  })
})
