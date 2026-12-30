import { describe, expect, it, vi } from "vitest"

import type { BacktestTrade, MarketBars } from "../backtest"
import type { MarketView } from "../engine"
import { PARTS } from "../learning/trust"
import type { Trust } from "../learning/trust"
import type { Rule } from "../rule"
import { feeOnFill, STANDARD_FEES } from "../risk/account"
import { EVERY_MINUTE } from "../rules/learned-odds"
import { SAMPLE_RULES, sampleRule } from "../testing/sample-rules"
import { createRandom } from "../testing/random"
import { CONTRACT, DOLLAR, PRICE_ONE } from "../units"
import { replayMarket, startReplay } from "./replay"
import type { Fit, ReplaySettings } from "./replay"
import { barsFrom, CLOSE, fairMarkets, market, OPEN, ruleWith } from "./testing"
import type { Row } from "./testing"

const BOT = 250
const HAND = 6_000

/** Is told what the rule sees, every time it takes a look. */
const watcher = vi.hoisted(() => ({
  look: null as ((view: MarketView) => void) | null,
}))
vi.mock(import("./rule-engine"), async (load) => {
  const engine = await load()
  return {
    ...engine,
    stepRule: (rule, state, view, sizeOf) => {
      watcher.look?.(view)
      return engine.stepRule(rule, state, view, sizeOf)
    },
  }
})

const replay = (
  bars: MarketBars,
  rule: Rule,
  changes: Partial<ReplaySettings> = {}
) =>
  replayMarket(bars, {
    rule,
    delayMs: BOT,
    fees: STANDARD_FEES,
    bands: market().bands,
    trust: [],
    isQuiet: () => false,
    ...changes,
  })

const CALM: Row = [48, 50, 48, 50]
/** Fifteen bars of a minute at 48 to 50 cents, except for the ones given by number. */
const minutes = (
  special: Record<number, Row> = {},
  changes: Partial<MarketBars> = {}
): MarketBars =>
  barsFrom(
    Array.from({ length: 15 }, (_, bar) => special[bar] ?? CALM),
    changes
  )

/** The same in 900 bars of a second. */
const seconds = (
  special: Record<number, Row> = {},
  changes: Partial<MarketBars> = {}
): MarketBars =>
  barsFrom(
    Array.from({ length: 900 }, (_, bar) => special[bar] ?? CALM),
    { stepMs: 1_000, ...changes }
  )

/** Our own odds get this share of the say, whatever the minute. */
const trusting = (share: number): Trust =>
  PARTS.map(() => ({ share, error: 0 }))

/** The same market with odds of our own that make a lot of Bitcoin's last minute. */
function withOdds(bars: MarketBars): MarketBars {
  const readings = [...bars.history, ...bars.index]
  const minuteAgo = bars.history.length - 60_000 / bars.stepMs
  const odds = Uint16Array.from(bars.index, (index, bar) => {
    const rise = index / (readings[minuteAgo + bar] ?? NaN) - 1
    return 10_000 * Math.min(0.99, Math.max(0.01, 0.5 + 200 * rise))
  })
  return { ...bars, odds }
}

/** The same market for somebody who says NO where we say YES. */
function turnBars(bars: MarketBars): MarketBars {
  const turn = (column: Uint16Array) =>
    column.map((price) => (price === 0 ? 0 : 10_000 - price))
  return {
    ...bars,
    bid: turn(bars.ask),
    ask: turn(bars.bid),
    low: turn(bars.high),
    high: turn(bars.low),
    bigNet: bars.bigNet.map((dollars) => -dollars),
    result: bars.result === "yes" ? "no" : "yes",
  }
}

/** When bar number `bar` of a minute is over. */
const endOf = (bar: number): number => OPEN + (bar + 1) * 60_000

const NO = { kind: "always", side: "no" } as const
const LEADER = { kind: "leader", pick: "leader" } as const
const WAIT = {
  kind: "wait",
  offset: 0,
  cancelAfter: 180,
  cancelOnMove: null,
} as const

describe("one trade, worked out by hand", () => {
  // The rule buys at the end of the first bar. One contract at 50¢ costs a fee of 1.75¢.
  // Selling at 45¢ costs 1.7325¢, and the balance is rounded down to a hundredth of a cent.
  it.each<[string, Rule, MarketBars, Partial<BacktestTrade>]>([
    [
      "holds YES until it wins",
      ruleWith(),
      minutes(),
      {
        side: "yes",
        entryPrice: 5_000,
        exit: "result",
        exitPrice: 10_000,
        exitTs: CLOSE,
        fees: 17_500,
        pnl: 482_500,
      },
    ],
    [
      "holds YES until it loses",
      ruleWith(),
      minutes({}, { result: "no" }),
      { exit: "result", exitPrice: 0, fees: 17_500, pnl: -517_500 },
    ],
    [
      "holds NO until it wins",
      ruleWith({ entry: NO }),
      minutes({}, { result: "no" }),
      {
        side: "no",
        entryPrice: 5_200,
        exitPrice: 10_000,
        fees: 17_500,
        pnl: 462_500,
      },
    ],
    [
      "gets $0.40 for YES in a market that was settled there",
      ruleWith(),
      minutes({}, { result: 4_000 }),
      { exit: "result", exitPrice: 4_000, fees: 17_500, pnl: -117_500 },
    ],
    [
      "gets $0.60 for NO in that market",
      ruleWith({ entry: NO }),
      minutes({}, { result: 4_000 }),
      {
        side: "no",
        exit: "result",
        entryPrice: 5_200,
        exitPrice: 6_000,
        fees: 17_500,
        pnl: 62_500,
      },
    ],
    [
      "sells YES at its target, for free, once a trade was above it",
      ruleWith({ exit: { target: 4 } }),
      minutes({ 2: [52, 54, 50, 54], 3: [50, 52, 50, 55] }),
      {
        exit: "target",
        exitPrice: 5_400,
        exitTs: endOf(3),
        fees: 17_500,
        pnl: 22_500,
      },
    ],
    [
      "sells NO at its target",
      ruleWith({ entry: NO, exit: { target: 4 } }),
      minutes({ 2: [44, 46, 44, 50], 3: [44, 46, 43, 46] }),
      {
        side: "no",
        exit: "target",
        exitPrice: 5_600,
        exitTs: endOf(3),
        pnl: 22_500,
      },
    ],
    [
      "sells into the bid at its target when it does not wait",
      ruleWith({ exit: { target: 4, targetStyle: "take" } }),
      minutes({ 2: [53, 55, 50, 60], 3: [55, 57], 4: [55, 57] }),
      // It sees 55¢ at the end of bar 3 and gets it a moment later. The fee is 1.7325¢.
      {
        exit: "target",
        exitPrice: 5_500,
        exitTs: endOf(3) + BOT,
        fees: 34_900,
        pnl: 15_100,
      },
    ],
    [
      "sells YES at its stop",
      ruleWith({ exit: { stop: 5 } }),
      minutes({ 3: [46, 48], 4: [45, 47], 5: [45, 47] }),
      {
        exit: "stop",
        exitPrice: 4_500,
        exitTs: endOf(4) + BOT,
        fees: 34_900,
        pnl: -84_900,
      },
    ],
    [
      "sells NO at its stop",
      ruleWith({ entry: NO, exit: { stop: 5 } }),
      minutes({ 3: [50, 52], 4: [51, 53], 5: [51, 53] }),
      {
        side: "no",
        exit: "stop",
        exitPrice: 4_700,
        exitTs: endOf(4) + BOT,
        fees: 35_000,
        pnl: -85_000,
      },
    ],
    [
      "sells when its time is over",
      ruleWith({ exit: { after: 120 } }),
      minutes(),
      { exit: "time", exitPrice: 4_800, exitTs: endOf(2) + BOT, pnl: -55_000 },
    ],
    [
      "sells before the close",
      ruleWith({
        filters: { secondsLeft: { min: 121, max: 900 } },
        exit: { beforeClose: 120 },
      }),
      minutes(),
      { exit: "before_close", exitTs: CLOSE - 120_000 + BOT },
    ],
    [
      "sells when the other side takes the lead",
      ruleWith({ entry: LEADER, exit: { onReversal: true } }),
      minutes({ 0: [52, 54], 1: [49, 51], 2: [47, 49], 3: [47, 49] }),
      {
        side: "yes",
        entryPrice: 5_400,
        exit: "reversal",
        exitPrice: 4_700,
        exitTs: endOf(2) + BOT,
      },
    ],
    [
      "waits at the bid until a trade was below it, for free",
      ruleWith({ order: WAIT }),
      minutes({ 2: [48, 50, 47, 50] }),
      {
        waited: true,
        entryTs: endOf(2),
        entryPrice: 4_800,
        fees: 0,
        pnl: 520_000,
      },
    ],
  ])("%s", (_what, rule, bars, expected) => {
    const { trades } = replay(bars, rule)
    expect(trades).toMatchObject([{ ticker: "TEST-1", qty: 100, ...expected }])
    if (!expected.waited) expect(trades[0]?.entryTs).toBe(endOf(0) + BOT)
  })

  it("goes in again after its pause, and only as often as it may", () => {
    const rule = ruleWith({ exit: { after: 60 }, maxEntries: 3, cooldown: 90 })
    const entries = replay(minutes(), rule).trades.map(({ entryTs }) => entryTs)
    // Each trade takes one bar. The pause of 90 seconds ends in the middle of another one.
    expect(entries).toEqual([0, 3, 6].map((bar) => endOf(bar) + BOT))
  })
})

describe("the price an order gets", () => {
  const paid = (bars: MarketBars, rule: Rule, delayMs: number) =>
    replay(bars, rule, { delayMs }).trades[0]?.entryPrice

  it("is the one at the moment it arrives, not the one the rule saw", () => {
    const rule = ruleWith({ order: { kind: "take", maxSlippage: 5 } })
    const bars = minutes({ 1: [58, 60] })
    // From 50¢ to 60¢ in a minute: 0.17¢ further after one second, 1¢ after six.
    expect(paid(bars, rule, BOT)).toBe(5_000)
    expect(paid(bars, rule, HAND)).toBe(5_100)
    // Half a cent further it is the next whole one.
    expect(paid(minutes({ 1: [53, 55] }), rule, HAND)).toBe(5_100)
  })

  it("is no better than before when a target hangs on it", () => {
    // Up to 54¢ and then down to 40¢, all in the minute after the decision. A tenth of the way down is 1¢.
    const falling = minutes({ 1: [38, 40, 38, 54] }, { result: "no" })
    const sells = ruleWith({ exit: { target: 4, targetStyle: "take" } })
    expect(paid(falling, ruleWith(), HAND)).toBe(4_900)
    expect(paid(falling, sells, HAND)).toBe(4_900)
    // At 49¢ the target would be 53¢, and that minute would have reached it.
    const kept = [{ entryPrice: 5_000, exit: "result", exitPrice: 0 }]
    const slow = { delayMs: HAND }
    const yes = ruleWith({ exit: { target: 4 } })
    expect(replay(falling, yes, slow).trades).toMatchObject(kept)
    const no = ruleWith({ entry: NO, exit: { target: 4 } })
    expect(replay(turnBars(falling), no, slow).trades).toMatchObject(kept)

    // It can still be worse, for an order that may pay more.
    const rising = minutes({ 1: [58, 60] })
    const order = { kind: "take", maxSlippage: 5 } as const
    expect(paid(rising, { ...yes, order }, HAND)).toBe(5_100)
    expect(paid(turnBars(rising), { ...no, order }, HAND)).toBe(5_100)
  })

  it("is the one some bars later when bars are short", () => {
    const rising = Array.from({ length: 900 }, (_, second): Row => [
      48 + Math.min(second, 20),
      50 + Math.min(second, 20),
    ])
    const bars = barsFrom(rising, { stepMs: 1_000 })
    const rule = ruleWith({ order: { kind: "take", maxSlippage: 6 } })
    // Seen after the first second at 50¢.
    expect(paid(bars, rule, BOT)).toBe(5_100)
    expect(paid(bars, rule, HAND)).toBe(5_600)
    // One cent less and nobody sells to it any more. It goes on trying until the price stands still.
    const less = ruleWith({ order: { kind: "take", maxSlippage: 5 } })
    expect(paid(bars, less, HAND)).toBe(7_000)
  })

  it("is never more than the rule pays when a bar is as short as the delay", () => {
    const rule = ruleWith({ order: { kind: "take", maxSlippage: 5 } })
    // It jumps to 60¢ for one second, just when the order gets there. The next one goes out two seconds later.
    const { trades, missed } = replay(seconds({ 1: [58, 60] }), rule)
    expect(trades).toMatchObject([
      { entryPrice: 5_000, entryTs: OPEN + 4_000 + BOT },
    ])
    expect(missed).toBe(1)
  })

  /** From this bar on YES costs so much, in bars of a second. Before it, 48 to 50 cents. */
  const from = (bar: number, then: Row): MarketBars =>
    seconds(
      Object.fromEntries(
        Array.from({ length: 900 - bar }, (_, i): [number, Row] => [
          i + bar,
          then,
        ])
      )
    )
  const room = (cents: number): Rule =>
    ruleWith({ order: { kind: "take", maxSlippage: cents } })

  describe("when the bars show that it has passed the order's limit", () => {
    // The rule decides at the end of the first second. Its order is priced a second later: at the end of the next bar.
    const away = from(1, [88, 90])
    const oneUp = from(1, [49, 51])

    it("is not paid by an order at the price that the rule saw: that order buys nothing", () => {
      // One look sees that the order bought nothing, and the next one buys what is there by then.
      expect(replay(away, ruleWith())).toMatchObject({
        trades: [{ entryPrice: 9_000, entryTs: OPEN + 4_000 + BOT }],
        missed: 1,
      })
      // One cent is enough to miss.
      expect(replay(oneUp, ruleWith())).toMatchObject({
        trades: [{ entryPrice: 5_100, entryTs: OPEN + 4_000 + BOT }],
        missed: 1,
      })
      // When the price comes back, the next order gets the old one, three seconds late.
      expect(replay(seconds({ 1: [88, 90] }), ruleWith())).toMatchObject({
        trades: [{ entryPrice: 5_000, entryTs: OPEN + 4_000 + BOT }],
        missed: 1,
      })
    })

    it("is paid by an order that may pay that much, and by no order that may pay less", () => {
      expect(replay(oneUp, room(1))).toMatchObject({
        trades: [{ entryPrice: 5_100, entryTs: OPEN + 1_000 + BOT }],
        missed: 0,
      })
      // Ten cents of room are not enough for 40.
      expect(replay(away, room(10))).toMatchObject({
        trades: [{ entryPrice: 9_000, entryTs: OPEN + 4_000 + BOT }],
        missed: 1,
      })
      expect(replay(away, room(40))).toMatchObject({
        trades: [{ entryPrice: 9_000, entryTs: OPEN + 1_000 + BOT }],
        missed: 0,
      })
    })

    it("is the same for somebody who buys NO", () => {
      const no = (cents: number): Rule => ({ ...room(cents), entry: NO })
      // NO costs 50¢, and a second later 51¢.
      expect(replay(turnBars(oneUp), no(0))).toMatchObject({
        trades: [
          { side: "no", entryPrice: 5_100, entryTs: OPEN + 4_000 + BOT },
        ],
        missed: 1,
      })
      expect(replay(turnBars(oneUp), no(1))).toMatchObject({
        trades: [
          { side: "no", entryPrice: 5_100, entryTs: OPEN + 1_000 + BOT },
        ],
        missed: 0,
      })
    })

    it("is paid when it got better: the order pays less than its limit", () => {
      expect(replay(from(1, [45, 47]), ruleWith())).toMatchObject({
        trades: [{ entryPrice: 4_700, entryTs: OPEN + 1_000 + BOT }],
        missed: 0,
      })
    })

    it("is not paid by a slow order either, once a bar has ended with the price past its limit", () => {
      // Six seconds on its way: the bars of those seconds show 51¢, and the order may pay 50¢.
      const { trades, missed } = replay(oneUp, ruleWith(), { delayMs: HAND })
      expect(missed).toBeGreaterThan(0)
      expect(trades).toMatchObject([{ entryPrice: 5_100 }])
      expect(trades[0]?.entryTs).toBeGreaterThan(OPEN + 1_000 + HAND)
    })
  })

  describe("inside a bar, where nobody knows it", () => {
    /** Calm for a minute, and then YES costs 88 to 90 cents. */
    const away = minutes(
      Object.fromEntries(
        Array.from({ length: 14 }, (_, i): [number, Row] => [i + 1, [88, 90]])
      )
    )

    it("is the limit of the order at worst: the order does not miss by a guess", () => {
      // A second later the line is a sixtieth of the way from 50¢ to 90¢: 50.67¢, and the closest price is 51¢.
      // That is a guess that leans to where the minute ends. The order at 50¢ pays its 50¢.
      expect(replay(away, ruleWith())).toEqual({
        trades: [
          expect.objectContaining({
            entryPrice: 5_000,
            entryTs: endOf(0) + BOT,
          }),
        ],
        unfilled: 0,
        missed: 0,
      })
      // Six seconds on its way the line says 54¢. Three cents of room pay 53¢, and four pay the 54¢.
      expect(paid(away, room(3), HAND)).toBe(5_300)
      expect(paid(away, room(4), HAND)).toBe(5_400)
    })

    it("is the price on the line for an order that may pay it", () => {
      expect(replay(away, room(1))).toMatchObject({
        trades: [{ entryPrice: 5_100, entryTs: endOf(0) + BOT }],
        missed: 0,
      })
    })

    it("is the same for somebody who buys NO", () => {
      const no = (cents: number): Rule => ({ ...room(cents), entry: NO })
      // NO costs 50¢, and then 90¢. A second later the line says 50.67¢, so 51¢.
      expect(replay(turnBars(away), no(0))).toMatchObject({
        trades: [{ side: "no", entryPrice: 5_000, entryTs: endOf(0) + BOT }],
        missed: 0,
      })
      expect(replay(turnBars(away), no(1))).toMatchObject({
        trades: [{ side: "no", entryPrice: 5_100, entryTs: endOf(0) + BOT }],
        missed: 0,
      })
    })

    it("is the one the rule saw when the line has not moved a whole step", () => {
      // 29 cents in a minute are less than half a cent in a second.
      const { trades, missed } = replay(minutes({ 1: [77, 79] }), ruleWith())
      expect(trades).toMatchObject([
        { entryPrice: 5_000, entryTs: endOf(0) + BOT },
      ])
      expect(missed).toBe(0)
    })

    it("is no worse than the limit of a sale", () => {
      // Bought at 50¢, to be sold into the bid four cents up. The bid is 54¢ after the fourth minute and 44¢ after the fifth.
      const bars = minutes({ 3: [54, 56], 4: [44, 46] })
      const sells = ruleWith({ exit: { target: 4, targetStyle: "take" } })
      // A second later the line says 53.83¢, and the closest price is the 54¢ of the sale.
      expect(replay(bars, sells).trades).toMatchObject([
        { exit: "target", exitPrice: 5_400, exitTs: endOf(3) + BOT },
      ])
      // Six seconds later the line says 53¢. The sale takes no less than 54¢, and by a guess it does not miss.
      expect(replay(bars, sells, { delayMs: HAND }).trades).toMatchObject([
        { exit: "target", exitPrice: 5_400, exitTs: endOf(3) + HAND },
      ])
      // A person sells at the 53¢ that are there.
      const byHand = { delayMs: HAND, byHand: true }
      expect(replay(bars, sells, byHand).trades).toMatchObject([
        { exit: "target", exitPrice: 5_300, exitTs: endOf(3) + HAND },
      ])
    })
  })

  describe("for a sale, when the bars show the bid below its limit", () => {
    const sells = ruleWith({ exit: { target: 4, targetStyle: "take" } })

    it("is not taken: the sale sells nothing, and the rule keeps what it holds", () => {
      // The bid is 54¢ for one second and 48¢ again. The sale at 54¢ arrives a second too late.
      const { trades, missed } = replay(seconds({ 100: [54, 56] }), sells)
      expect(trades).toMatchObject([
        { entryPrice: 5_000, exit: "result", exitPrice: 10_000 },
      ])
      // Only an order to get in counts as one that missed.
      expect(missed).toBe(0)
    })

    it("is taken once the bid stays", () => {
      const stays = seconds({ 100: [54, 56], 101: [54, 56] })
      expect(replay(stays, sells).trades).toMatchObject([
        { exit: "target", exitPrice: 5_400, exitTs: OPEN + 101_000 + BOT },
      ])
    })
  })

  describe("in the hard case", () => {
    const hard = { gone: "by the next bar" } as const
    /** Calm for a minute, and then YES costs a cent more. */
    const oneUp = minutes(
      Object.fromEntries(
        Array.from({ length: 14 }, (_, i): [number, Row] => [i + 1, [49, 51]])
      )
    )

    it("is gone for an order at the price it saw wherever the next bar is worse at all", () => {
      // The line moves a sixtieth of a cent in a second, so without the hard case the order pays its 50¢.
      expect(replay(oneUp, ruleWith())).toMatchObject({
        trades: [{ entryPrice: 5_000, entryTs: endOf(0) + BOT }],
        missed: 0,
      })
      // In the hard case the cent came before the order. The rule looks again and pays 51¢, two minutes late.
      expect(replay(oneUp, ruleWith(), hard)).toMatchObject({
        trades: [{ entryPrice: 5_100, entryTs: endOf(2) + BOT }],
        missed: 1,
      })
    })

    it("is not gone for an order that may pay more, nor when the next bar is the same or better", () => {
      expect(replay(oneUp, room(1), hard)).toMatchObject({
        trades: [{ entryPrice: 5_000, entryTs: endOf(0) + BOT }],
        missed: 0,
      })
      expect(replay(minutes(), ruleWith(), hard)).toMatchObject({
        trades: [{ entryPrice: 5_000, entryTs: endOf(0) + BOT }],
        missed: 0,
      })
      expect(replay(minutes({ 1: [45, 47] }), ruleWith(), hard)).toMatchObject({
        trades: [{ entryPrice: 5_000, entryTs: endOf(0) + BOT }],
        missed: 0,
      })
    })

    it("is gone when nobody is left by the next bar", () => {
      const { trades, missed } = replay(
        minutes({ 1: [99, 0] }),
        ruleWith(),
        hard
      )
      expect(missed).toBe(1)
      expect(trades).toMatchObject([{ entryTs: endOf(2) + BOT }])
    })

    it("is never gone for a sale", () => {
      // The stop is seen at 30¢, and the next bar bids less. The sale goes through all the same.
      const bars = minutes({ 3: [30, 32], 4: [20, 22] })
      const rule = ruleWith({ exit: { stop: 5 } })
      const kind = replay(bars, rule)
      expect(kind.trades).toMatchObject([{ exit: "stop", exitPrice: 3_000 }])
      expect(replay(bars, rule, hard)).toEqual(kind)
    })

    it("does not touch a person's order", () => {
      const byHand = { delayMs: HAND, byHand: true } as const
      expect(replay(oneUp, ruleWith(), { ...byHand, ...hard })).toEqual(
        replay(oneUp, ruleWith(), byHand)
      )
    })
  })

  describe("for an order that a person makes", () => {
    const byHand = { delayMs: HAND, byHand: true } as const
    /** Calm for a minute, and then YES costs 88 to 90 cents. */
    const away = minutes(
      Object.fromEntries(
        Array.from({ length: 14 }, (_, i): [number, Row] => [i + 1, [88, 90]])
      )
    )

    it("is the one that is there when the person gets to it, whatever the rule would have paid", () => {
      // Six seconds later the line says 54¢. The person buys at that, with room or without.
      for (const cents of [0, 3, 10])
        expect(replay(away, room(cents), byHand)).toMatchObject({
          trades: [{ entryPrice: 5_400, entryTs: endOf(0) + HAND }],
          missed: 0,
        })
      // In bars of a second the seventh second shows 90¢, and the person buys at that.
      expect(replay(from(1, [88, 90]), ruleWith(), byHand)).toMatchObject({
        trades: [{ entryPrice: 9_000, entryTs: OPEN + 1_000 + HAND }],
        missed: 0,
      })
    })

    it("is the one of the bar that has ended when the person gets to it", () => {
      // YES costs a cent more every second: 50¢ after the first one, when the rule decides.
      const stairs = barsFrom(
        Array.from({ length: 900 }, (_, second): Row => [
          48 + Math.min(second, 20),
          50 + Math.min(second, 20),
        ]),
        { stepMs: 1_000 }
      )
      const paidBy = (delayMs: number) =>
        replay(stairs, ruleWith(), { delayMs, byHand: true }).trades[0]
          ?.entryPrice
      // Six seconds later the seventh second has just ended, at 56¢.
      expect(paidBy(6_000)).toBe(5_600)
      expect(paidBy(3_000)).toBe(5_300)
      // Half a second into the next one the price is halfway to 57¢, and halfway is the worse one.
      expect(paidBy(6_500)).toBe(5_700)
      expect(paidBy(6_400)).toBe(5_600)
    })

    it("is better as often as it is worse", () => {
      const down = minutes({ 1: [8, 10] })
      // From 50¢ to 10¢ in a minute: 46¢ after six seconds.
      expect(replay(down, ruleWith(), byHand)).toMatchObject({
        trades: [{ entryPrice: 4_600 }],
        missed: 0,
      })
    })

    it("is what the money is asked about", () => {
      const asked: [price: number, qty: number, ts: number][] = []
      const fit: Fit = ({ price, qty }, ts) => {
        asked.push([price, qty, ts])
        return qty
      }
      replay(away, ruleWith(), { ...byHand, fit })
      // The rule saw 50¢. The order that goes out is the person's, at 54¢.
      expect(asked).toEqual([[5_400, CONTRACT, endOf(0)]])
    })

    it("is not there when nobody sells: then the person buys nothing", () => {
      const { trades, missed } = replay(
        seconds({ 6: [99, 0] }),
        ruleWith(),
        byHand
      )
      expect(missed).toBe(1)
      expect(trades[0]?.entryTs).toBeGreaterThan(OPEN + 1_000 + HAND)
    })
  })

  it("is not there when nobody sells any more: the order buys nothing", () => {
    // Nobody offers YES in the second in which the order arrives.
    const { trades, missed } = replay(seconds({ 1: [99, 0] }), ruleWith())
    expect(trades).toMatchObject([
      { entryPrice: 5_000, entryTs: OPEN + 4_000 + BOT },
    ])
    expect(missed).toBe(1)
  })

  it("can be worse than the stop that sent it", () => {
    const rule = ruleWith({ exit: { stop: 5 } })
    // A tenth of the way is 1¢ or half a cent.
    for (const next of [20, 25]) {
      const bars = minutes({ 3: [30, 32], 4: [next, next + 2] })
      const [trade] = replay(bars, rule, { delayMs: HAND }).trades
      expect(trade).toMatchObject({ exit: "stop", exitPrice: 2_900 })
    }
  })

  it("does not matter any more when the target was hit on the way", () => {
    const rule = ruleWith({ exit: { target: 4, stop: 5 } })
    const low: Row = [44, 46, 44, 46]
    const bars = seconds({
      ...Object.fromEntries(
        Array.from({ length: 100 }, (_, i) => [i + 30, low])
      ),
      33: [44, 46, 44, 55],
    })
    // The stop is seen after second 30, and the sale would arrive six seconds later.
    expect(replay(bars, rule, { delayMs: HAND }).trades).toMatchObject([
      { exit: "target", exitPrice: 5_400, exitTs: OPEN + 34_000, qty: 100 },
    ])
    expect(replay(bars, rule, { delayMs: BOT }).trades).toMatchObject([
      { exit: "stop", exitPrice: 4_400 },
    ])
  })

  it("is not there for a sale when nobody bids, and that is no order to get in that missed", () => {
    const rule = ruleWith({ exit: { stop: 5 } })
    // The stop is seen after second 10, and nobody bids in the second in which the sale arrives.
    const bars = seconds({ 10: [44, 46], 11: [0, 46] })
    const { trades, missed } = replay(bars, rule)
    expect(trades).toMatchObject([{ exit: "stop", exitPrice: 4_800 }])
    expect(missed).toBe(0)
  })

  it("does not exist when nobody buys: then it holds on", () => {
    const rule = ruleWith({ exit: { stop: 5 } })
    const empty: Row = [0, 1]
    const bars = minutes(
      Object.fromEntries(Array.from({ length: 12 }, (_, i) => [i + 3, empty])),
      { result: "no" }
    )
    expect(replay(bars, rule).trades).toMatchObject([
      { exit: "result", pnl: -517_500 },
    ])
  })
})

describe("a waiting order", () => {
  const rule = ruleWith({ order: WAIT })

  it("does not fill from a trade at its price or from one before it was there", () => {
    const early = minutes({ 0: [48, 50, 30, 50], 1: [48, 50, 48, 50] })
    expect(replay(early, rule).trades).toEqual([])
  })

  it("is counted when it leaves without a fill", () => {
    // Placed at the end of bars 0, 5 and 10. The rule hears a bar later that it is gone, and waits for one more.
    expect(replay(minutes(), rule)).toEqual({
      trades: [],
      unfilled: 3,
      missed: 0,
    })
    // Bars 1 to 3 are its three minutes.
    const { trades } = replay(minutes({ 4: [48, 50, 47, 50] }), rule)
    expect(trades).toEqual([])
    const inTime = replay(minutes({ 3: [48, 50, 47, 50] }), rule)
    expect(inTime).toMatchObject({
      trades: [{ entryTs: endOf(3) }],
      unfilled: 0,
    })
  })

  it("goes when Bitcoin moves against it", () => {
    const careful = ruleWith({ order: { ...WAIT, cancelOnMove: 10 } })
    const index = new Float64Array(15).fill(50_000)
    index.fill(49_900, 1)
    const bars = minutes({ 2: [30, 32, 30, 48] }, { index })
    expect(replay(bars, careful).trades).toEqual([])
    expect(replay(bars, rule).trades).toHaveLength(1)
    // By hand it is there for six more seconds of that minute. That is enough to be hit.
    expect(replay(bars, careful, { delayMs: HAND }).trades).toHaveLength(1)
  })

  it("counts on a profit only when it was there for most of the bar", () => {
    const seller = ruleWith({ exit: { target: 4 } })
    const bars = minutes({ 1: [48, 50, 48, 60] })
    const exit = (delayMs: number) =>
      replay(bars, seller, { delayMs }).trades[0]?.exit
    expect(exit(BOT)).toBe("target")
    // The purchase takes 20 seconds, and so does the order to sell.
    expect(exit(20_000)).toBe("result")
  })

  it("does not begin a new trade after its own was sold", () => {
    const rule = ruleWith({ exit: { target: 4, stop: 5 } })
    const low: Row = [44, 46, 44, 46]
    const bars = seconds({ 10: low, 11: [44, 46, 44, 60] })
    expect(replay(bars, rule).trades).toMatchObject([{ exit: "stop" }])
  })

  it("takes as long to pull as to place, and cannot be pulled on the way", () => {
    const careful = ruleWith({ order: { ...WAIT, cancelOnMove: 10 } })
    /** Whether it fills when Bitcoin falls in one second and a trade below its price comes in another. */
    const fills = (falls: number, trades: number): boolean => {
      const index = new Float64Array(900).fill(50_000).fill(49_900, falls)
      const bars = seconds({ [trades]: [48, 50, 40, 50] }, { index })
      const [trade] = replay(bars, careful, { delayMs: HAND }).trades
      return trade?.entryTs === OPEN + (trades + 1) * 1_000
    }
    // Pulled at the end of second 20. It is gone six seconds later.
    expect(fills(20, 26)).toBe(true)
    expect(fills(20, 27)).toBe(false)
    // Placed after second 0, so it is there after second 6, and only then can it be pulled.
    expect(fills(2, 12)).toBe(true)
    expect(fills(2, 13)).toBe(false)
  })

  it("goes alone when only one of two quotes has Bitcoin against it", () => {
    const both = ruleWith({
      entry: { kind: "always", side: "both" },
      order: { ...WAIT, cancelOnMove: 10 },
    })
    const index = new Float64Array(900).fill(50_000).fill(49_900, 20)
    const bars = seconds(
      { 30: [48, 50, 40, 50], 40: [48, 50, 48, 60] },
      { index }
    )
    expect(replay(bars, both).trades).toMatchObject([
      { side: "no", entryTs: OPEN + 41_000 },
    ])
  })

  it("is not sent when it cannot be there before the close", () => {
    const long = ruleWith({ order: { ...WAIT, cancelAfter: 885 } })
    // The first one is over a few seconds before the close, and the rule tries once more.
    expect(replay(seconds(), long, { delayMs: HAND }).unfilled).toBe(1)
    expect(replay(seconds(), long, { delayMs: BOT }).unfilled).toBe(2)
  })

  it("is refused when the price has passed it at the moment it arrives", () => {
    const forNo = ruleWith({ entry: NO, order: WAIT })
    /** Whether YES and NO fill when others sell at its price in one second and below it in second 9. */
    const fills = (second: number) => {
      const bars = seconds({
        [second]: [46, 48, 48, 50],
        9: [48, 50, 47, 50],
      })
      return [
        replay(bars, rule, { delayMs: HAND }),
        replay(turnBars(bars), forNo, { delayMs: HAND }),
      ].map(({ trades }) => trades.length === 1)
    }
    // It gets there right after second 6. Before that nothing can happen to it, and afterwards it stands in line.
    expect(fills(5)).toEqual([true, true])
    expect(fills(6)).toEqual([false, false])
    expect(fills(7)).toEqual([true, true])
  })

  it("fills only on the worse side when both quotes could have", () => {
    const both = ruleWith({
      entry: { kind: "always", side: "both" },
      order: WAIT,
    })
    const wild = (bid: number, ask: number) =>
      replay(minutes({ 1: [bid, ask, 30, 70] }), both).trades
    // After the bar YES is worth less than the bid paid, or more than the offer got.
    expect(wild(38, 40)).toMatchObject([{ side: "yes", exit: "result" }])
    expect(wild(58, 60)).toMatchObject([{ side: "no", exit: "result" }])
  })

  it("is pulled when the other quote filled, and can still end that trade", () => {
    const both = ruleWith({
      entry: { kind: "always", side: "both" },
      order: WAIT,
      size: { kind: "dollars", dollars: 25 },
    })
    const row: Row = [52, 54, 52, 54]
    const quiet = Object.fromEntries(
      Array.from({ length: 900 }, (_, i) => [i, row])
    )
    const bars = seconds({
      ...quiet,
      10: [52, 54, 51, 54],
      12: [52, 54, 52, 56],
    })
    // 48 YES at 52¢ or 54 NO at 46¢. YES came first, and the other one is there for six more seconds.
    expect(replay(bars, both, { delayMs: HAND }).trades).toMatchObject([
      { side: "yes", qty: 4_800, exit: "target", exitPrice: 5_400, fees: 0 },
    ])
    expect(replay(bars, both, { delayMs: BOT }).trades).toMatchObject([
      { side: "yes", qty: 4_800, exit: "result" },
    ])
  })
})

describe("YES and NO", () => {
  const big = {
    kind: "big_orders",
    dollars: 1_000,
    seconds: 60,
    stance: "fade",
  } as const
  const fall = {
    kind: "price_move",
    move: 3,
    seconds: 30,
    stance: "fade",
  } as const
  const busy = { maxEntries: 20, filters: { price: { min: 15, max: 85 } } }

  it.each<[string, Rule, Rule?]>([
    [
      "waits to buy and to sell",
      ruleWith({ ...busy, order: WAIT, exit: { target: 4, stop: 6 } }),
      ruleWith({
        ...busy,
        entry: NO,
        order: WAIT,
        exit: { target: 4, stop: 6 },
      }),
    ],
    [
      "buys at once and sells at once",
      ruleWith({ ...busy, entry: big, exit: { after: 30 } }),
    ],
    [
      "bets that a move snaps back",
      ruleWith({
        ...busy,
        entry: fall,
        exit: { target: 3, stop: 4, targetStyle: "take", onReversal: true },
      }),
    ],
    [
      "follows the leader to the end",
      ruleWith({
        ...busy,
        entry: LEADER,
        order: { kind: "take", maxSlippage: 2 },
        size: { kind: "dollars", dollars: 25 },
      }),
    ],
  ])("are treated alike by a rule that %s", (_what, forYes, forNo = forYes) => {
    const markets = fairMarkets({
      seed: 4,
      count: 60,
      bars: 90,
      stepMs: 10_000,
    })
    let count = 0
    for (const bars of markets)
      for (const delayMs of [BOT, HAND]) {
        const { trades, unfilled } = replay(bars, forYes, { delayMs })
        const turned = replay(turnBars(bars), forNo, { delayMs })
        expect(turned.unfilled).toBe(unfilled)
        expect(turned.trades).toEqual(
          trades.map((trade) => ({
            ...trade,
            side: trade.side === "yes" ? "no" : "yes",
          }))
        )
        count += trades.length
      }
    expect(count).toBeGreaterThan(100)
  })
})

describe("any trade", () => {
  it("can be found in the bars, and the money adds up", () => {
    const markets = fairMarkets({
      seed: 12,
      count: 50,
      bars: 90,
      stepMs: 10_000,
    }).map(withOdds)
    const trust = trusting(1)
    const count = { taken: 0, waited: 0, result: 0 }

    for (const { rule } of SAMPLE_RULES)
      for (const bars of markets)
        for (const delayMs of [BOT, HAND])
          for (const trade of replay(bars, rule, { delayMs, trust }).trades) {
            const { side, qty, fees, pnl, waited } = trade
            const { openTs, closeTs, stepMs } = bars

            /** Looks for the trade of others behind a fill, and returns the fee. */
            const feeOf = (isBuy: boolean, ts: number, paid: number) => {
              const isBid = isBuy === (side === "yes")
              const price = side === "yes" ? paid : 10_000 - paid
              const book = isBid ? "bid" : "ask"
              const bar = Math.floor((ts - openTs) / stepMs)
              // Whoever waited is told at the end of a bar, the others hear at once.
              if ((ts - openTs) % stepMs === 0) {
                count.waited++
                const extreme = (isBid ? bars.low : bars.high)[bar - 1] ?? 0
                expect(isBid ? extreme < price : extreme > price).toBe(true)
                return feeOnFill(book, price, qty, STANDARD_FEES, "maker")
              }
              count.taken++
              expect((ts - openTs) % stepMs).toBe(delayMs)
              const nobody = isBid ? 10_000 : 0
              const [before, after] = [bar - 1, bar].map(
                (i) => (isBid ? bars.ask : bars.bid)[i] || nobody
              )
              expect(price).toBeGreaterThanOrEqual(
                Math.min(before ?? NaN, after ?? NaN)
              )
              expect(price).toBeLessThanOrEqual(
                Math.max(before ?? NaN, after ?? NaN)
              )
              return feeOnFill(book, price, qty, STANDARD_FEES, "taker")
            }

            let expected = feeOf(true, trade.entryTs, trade.entryPrice)
            expect((trade.entryTs - openTs) % stepMs === 0).toBe(waited)
            if (trade.exit === "result") {
              count.result++
              expect(trade.exitTs).toBe(closeTs)
              expect(trade.exitPrice).toBe(side === bars.result ? 10_000 : 0)
            } else expected += feeOf(false, trade.exitTs, trade.exitPrice)
            expect(fees).toBe(expected)
            expect(pnl).toBe((trade.exitPrice - trade.entryPrice) * qty - fees)
          }
    expect(Math.min(...Object.values(count))).toBeGreaterThan(50)
  })
})

describe("what the rule gets to see", () => {
  /** Asks something at every look that the rule takes, and returns the answers. */
  function atEveryLook<T>(bars: MarketBars, ask: (view: MarketView) => T): T[] {
    const answers: T[] = []
    watcher.look = (view) => void answers.push(ask(view))
    replay(bars, ruleWith({ order: WAIT }))
    watcher.look = null
    return answers
  }

  it("is never newer than the bar that just ended", () => {
    const count = Array.from({ length: 15 }, (_, bar) => bar)
    const bars = minutes(
      Object.fromEntries(count.map((bar) => [bar, [40 + bar, 42 + bar]])),
      {
        index: Float64Array.from(count, (bar) => 100 + bar),
        history: Float64Array.from(count, (n) => 1 + n),
        bigNet: Float32Array.from(count, (bar) => 10 ** (bar % 5)),
        odds: Uint16Array.from(count, (bar) => 6_000 + bar),
      }
    )
    const looks = atEveryLook(bars, ({ ts, bid, model, past }) => ({
      ts,
      bid,
      model,
      index: [0, 60, 61, 120, 180].map((ago) => past.index(ago)),
      mid: [0, 59, 60, 61].map((ago) => past.mid(ago)),
      bigNet: [60, 120].map(
        (seconds) => (past.bigNet(seconds) ?? NaN) / DOLLAR
      ),
      // Even who asks for the future gets the present.
      future: [past.index(-600), past.mid(-600)],
    }))
    expect(looks.map(({ ts }) => ts)).toEqual(
      count.slice(0, 14).map((bar) => endOf(bar))
    )
    expect(looks[3]).toMatchObject({
      bid: 4_300,
      model: 0.6003,
      index: [103, 102, 101, 101, 100],
      mid: [4_400, 4_300, 4_300, 4_200],
      bigNet: [1_000, 1_100],
      future: [103, 4_400],
    })
    // After the first bar the look-back reaches into the time before the open.
    expect(looks[0]).toMatchObject({
      bid: 4_000,
      index: [100, 15, 14, 14, 13],
      mid: [4_100, null, null, null],
      bigNet: [1, 1],
      future: [100, 4_100],
    })
  })

  it("does not contain the result", () => {
    const spec = {
      ticker: "TEST-1",
      seriesTicker: "TEST",
      floorInclusive: true,
      status: "open",
      result: null,
      settledAt: null,
    }
    for (const seen of atEveryLook(minutes(), (view) => view.spec))
      expect(seen).toMatchObject(spec)
  })

  it("says so when something is not known", () => {
    const index = new Float64Array(15).fill(50_000)
    index[1] = 0
    const odds = new Uint16Array(15).fill(6_000)
    odds[0] = 0
    const bars = minutes({ 1: [0, 1], 2: [99, 0] }, { index, odds })
    const looks = atEveryLook(bars, ({ bid, ask, model, blended, past }) => ({
      quotes: [bid, ask],
      odds: [model, blended],
      mid: past.mid(0),
      index: past.index(0),
      // Longer ago than the history goes.
      old: past.index(3_600),
    }))
    const nothing = { odds: [0.6, null], mid: null, old: null }
    expect(looks.slice(0, 4)).toEqual([
      {
        quotes: [4_800, 5_000],
        odds: [null, null],
        mid: 4_900,
        index: 50_000,
        old: null,
      },
      { quotes: [null, 100], index: null, ...nothing },
      { quotes: [9_900, null], index: 50_000, ...nothing },
      {
        quotes: [4_800, 5_000],
        // Nothing was learned, so both together say what Kalshi says.
        odds: [0.6, 0.49],
        mid: 4_900,
        index: 50_000,
        old: null,
      },
    ])
  })

  it("does not change what it did before, whatever comes later", () => {
    const random = createRandom(9)
    const pick = (limit: number): number => Math.floor(random.uniform() * limit)
    const shape = { count: 40, bars: 90, stepMs: 10_000 }
    const [markets, others] = [1, 2].map((seed) =>
      fairMarkets({ seed, ...shape }).map(withOdds)
    ) as [MarketBars[], MarketBars[]]
    const trust = trusting(1)
    let compared = 0
    for (const { rule } of SAMPLE_RULES)
      for (const [i, bars] of markets.entries()) {
        const other = others[i] ?? bars
        const cut = 10 + pick(75)
        const known = bars.openTs + cut * bars.stepMs
        /** The same past with another future. */
        const joined = { ...bars, result: other.result }
        for (const column of ["bid", "ask", "low", "high", "odds"] as const)
          joined[column] = Uint16Array.of(
            ...bars[column].slice(0, cut),
            ...other[column].slice(cut)
          )
        joined.index = bars.index.slice().fill(1, cut)
        joined.bigNet = bars.bigNet.slice().fill(9e6, cut)

        for (const delayMs of [BOT, HAND]) {
          const past = (one: MarketBars) => {
            const { trades } = replay(one, rule, { delayMs, trust })
            const entries = trades.filter(({ entryTs }) => entryTs <= known)
            return [
              entries.map(({ side, entryTs, entryPrice }) => [
                side,
                entryTs,
                entryPrice,
              ]),
              trades.filter(({ exitTs }) => exitTs <= known),
            ]
          }
          expect(past(joined)).toEqual(past(bars))
          compared += past(bars)[1]?.length ?? 0
        }
      }
    expect(compared).toBeGreaterThan(200)
  })
})

describe("what our own forecasts said at the time", () => {
  const edge = (odds: "model" | "blended"): Rule =>
    ruleWith({ entry: { kind: "edge", minEdge: 5, odds } })
  /** From the end of the fifth bar on YES was worth 70¢. */
  const bars: MarketBars = {
    ...minutes(),
    odds: Uint16Array.from({ length: 15 }, (_, i) => (i < 4 ? 0 : 7_000)),
  }

  it("is taken from the bars, and not before it was said", () => {
    expect(replay(bars, edge("model")).trades).toMatchObject([
      { side: "yes", entryTs: endOf(4) + BOT },
    ])
    // At 50¢ and a fee of 1.75¢ they have to say more than 56.75¢.
    const said = (cents: number) =>
      replay(
        { ...bars, odds: new Uint16Array(15).fill(cents * 100) },
        edge("model")
      ).trades.length
    expect([56, 57].map(said)).toEqual([0, 1])
  })

  it("moves Kalshi's price only as far as it was trusted", () => {
    const trades = (share: number) =>
      replay(bars, edge("blended"), { trust: trusting(share) }).trades
    // From 49% it takes 36% of the way to 70%, in log-odds, to get past 56.75¢.
    expect([0, 0.35, 0.36].map((share) => trades(share).length)).toEqual([
      0, 0, 1,
    ])
    expect(trades(1)).toEqual(replay(bars, edge("model")).trades)
  })

  it("decides how large the last window was", () => {
    const fade = ruleWith({
      entry: { kind: "last_window", sd: 1.5, stance: "fade" },
    })
    const sides = (lastWindowSd: number | null) =>
      replay({ ...bars, lastWindowSd }, fade).trades.map(({ side }) => side)
    expect(sides(-1.6)).toEqual(["yes"])
    expect(sides(1.6)).toEqual(["no"])
    expect(sides(1.4)).toEqual([])
    expect(sides(null)).toEqual([])
  })
})

describe("a rule that buys in every minute", () => {
  it("earns what thirteen rules earn that each buy in one of them", () => {
    const markets = fairMarkets({
      seed: 31,
      count: 120,
      bars: 15,
      stepMs: 60_000,
    }).map(withOdds)
    const trust = trusting(1)
    const { every, ...once } = { ...EVERY_MINUTE, maxEntries: 1 }
    expect(every).toBe(60)
    const profit = (trades: readonly BacktestTrade[]): number =>
      trades.reduce((sum, { pnl }) => sum + pnl, 0)
    let several = 0
    let turned = 0
    for (const bars of markets) {
      const apart = Array.from({ length: 13 }, (_, minute) => {
        const left = 840 - minute * 60
        const secondsLeft = { min: left - 30, max: left + 30 }
        const filters = { ...once.filters, secondsLeft }
        return replay(bars, { ...once, filters }, { trust }).trades
      }).flat()
      const together = replay(bars, EVERY_MINUTE, { trust }).trades
      expect(profit(together)).toBe(profit(apart))
      expect(together.every(({ exit }) => exit !== "target")).toBe(true)
      if (apart.length > 1) several++
      if (new Set(apart.map(({ side }) => side)).size > 1) turned++
    }
    // Both happened: many purchases in one window, and purchases of both sides.
    expect(several).toBeGreaterThan(20)
    expect(turned).toBeGreaterThan(5)
  })
})

describe("a rule that buys an early dip under 10 cents", () => {
  const DIP = sampleRule("early-dip")
  const DROP = sampleRule("early-drop")
  const LOW: Row = [8, 9, 8, 9]
  const BOUNCE: Row = [16, 17, 9, 20]

  /** Falls under 10 cents in this minute, bounces in the next one and then stays at 1 or 2 cents. */
  const dipIn = (minute: number, before: Row): MarketBars =>
    barsFrom(
      Array.from({ length: 15 }, (_, bar): Row => {
        if (bar < minute - 1) return CALM
        if (bar === minute - 1) return before
        if (bar === minute) return LOW
        return bar === minute + 1 ? BOUNCE : [1, 2, 1, 2]
      }),
      { result: "no" }
    )
  const SLOWLY: Row = [18, 20, 18, 20]

  it("buy the side that fell and sell it 6 cents higher, rounded up to a price that exists", () => {
    for (const rule of [DIP, DROP]) {
      const { trades } = replay(dipIn(3, CALM), rule)
      expect(trades).toHaveLength(1)
      const [trade] = trades
      if (!trade) throw new Error("no trade")
      expect(trade.side).toBe("yes")
      expect(trade.entryPrice).toBeGreaterThanOrEqual(300)
      expect(trade.entryPrice).toBeLessThanOrEqual(1_000)
      expect(trade.exit).toBe("target")
      // Under 10 cents a price can have a tenth of a cent, above it cannot: the target is rounded up.
      expect(trade.exitPrice % 100).toBe(0)
      const gain = trade.exitPrice - trade.entryPrice
      expect(gain).toBeGreaterThanOrEqual(600)
      expect(gain).toBeLessThan(700)
      expect(trade.pnl).toBeGreaterThan(0)
    }
  })

  it("differ in how fast the side has to fall", () => {
    expect(replay(dipIn(3, SLOWLY), DIP).trades).toHaveLength(1)
    expect(replay(dipIn(3, SLOWLY), DROP).trades).toHaveLength(0)
  })

  it("leave a dip after the fifth minute alone", () => {
    for (const rule of [DIP, DROP])
      expect(replay(dipIn(7, CALM), rule).trades).toHaveLength(0)
  })

  it("lose the whole price when the bounce does not come", () => {
    const flat = barsFrom(
      Array.from({ length: 15 }, (_, bar): Row => (bar < 3 ? CALM : LOW)),
      { result: "no" }
    )
    const [trade] = replay(flat, DIP).trades
    expect(trade).toMatchObject({ side: "yes", exitPrice: 0 })
    expect(trade?.pnl).toBeLessThan(0)
  })
})

describe("a rule that buys in turns with sizes that change", () => {
  /** Buys by our own odds, whatever anybody else thinks of them. */
  const BY_ODDS: Rule = {
    ...EVERY_MINUTE,
    entry: { kind: "edge", minEdge: 1, odds: "model" },
  }
  /** 48 to 50 cents all the time. Our odds say 49%, except for 70% in the second minute and 20% in the fourth. */
  const turning = (): MarketBars => {
    const odds = new Uint16Array(15).fill(4_900)
    odds[1] = 7_000
    odds[3] = 2_000
    return barsFrom(
      Array.from({ length: 15 }, (): Row => [48, 50]),
      { odds, result: "no" }
    )
  }
  const sizes = { yes: 2, no: 5 }
  const sizeOf: ReplaySettings["sizeOf"] = (_rule, side) =>
    sizes[side] * CONTRACT

  it("ends one trade and starts the next when it buys more of the other side than it holds", () => {
    const { trades } = replay(turning(), BY_ODDS, { sizeOf })
    // 2 YES at 50¢ cost a fee of 3.5¢. The 5 NO at 52¢ cost 8.74¢ in one fill: two fifths of it
    // sell the 2 YES at 48¢, and three fifths buy 3 NO, which win a dollar each.
    expect(trades).toEqual([
      {
        ticker: "TEST-1",
        side: "yes",
        entryTs: OPEN + 120_000 + BOT,
        entryPrice: 5_000,
        exitTs: OPEN + 240_000 + BOT,
        exitPrice: 4_800,
        exit: "reversal",
        qty: 2 * CONTRACT,
        fees: 35_000 + 34_960,
        pnl: -40_000 - 35_000 - 34_960,
        waited: false,
      },
      {
        ticker: "TEST-1",
        side: "no",
        entryTs: OPEN + 240_000 + BOT,
        entryPrice: 5_200,
        exitTs: CLOSE,
        exitPrice: PRICE_ONE,
        exit: "result",
        qty: 3 * CONTRACT,
        fees: 52_440,
        pnl: 3 * 480_000 - 52_440,
        waited: false,
      },
    ])
    // Not one millionth of the one fee went missing between the two trades.
    expect(34_960 + 52_440).toBe(
      feeOnFill("ask", 4_800, 5 * CONTRACT, STANDARD_FEES, "taker")
    )
  })

  it("adds up to the same money as the fills themselves", () => {
    const { trades } = replay(turning(), BY_ODDS, { sizeOf })
    const bought = 2 * 500_000 + 5 * 520_000
    const fees = 35_000 + 87_400
    // The 2 YES and 2 of the NO make 2 dollars whatever happens, and the other 3 NO win.
    const paidOut = 2 * DOLLAR + 3 * DOLLAR
    expect(trades.reduce((sum, { pnl }) => sum + pnl, 0)).toBe(
      paidOut - bought - fees
    )
  })
})

describe("the money behind a rule", () => {
  const five = ruleWith({ size: { kind: "contracts", contracts: 5 } })
  /** Calm, then YES jumps to 88 to 90 cents after the first minute. */
  const jumping = minutes(
    Object.fromEntries(
      Array.from({ length: 14 }, (_, i): [number, Row] => [i + 1, [88, 90]])
    )
  )
  /** The same in bars of a second: the jump comes after the first second, and the bars show it. */
  const gone = seconds(
    Object.fromEntries(
      Array.from({ length: 899 }, (_, i): [number, Row] => [i + 1, [88, 90]])
    )
  )

  it("can take less of an order than the rule asked for", () => {
    const asked: Parameters<Fit>[] = []
    const fit: Fit = (...all) => {
      asked.push(all)
      return 3 * CONTRACT
    }
    const { trades } = replay(minutes(), five, { fit })
    expect(trades).toMatchObject([{ qty: 3 * CONTRACT, entryPrice: 5_000 }])
    expect(asked).toHaveLength(1)
    const [order, ts, held, entries] = asked[0] ?? []
    expect(order).toMatchObject({ book: "bid", price: 5_000, qty: 500 })
    expect(ts).toBe(OPEN + 60_000)
    expect(held).toMatchObject({ qty: 0, cost: 0 })
    expect(entries).toEqual([])
  })

  it("sends nothing when it takes none of an order, and the rule tries again", () => {
    let asked = 0
    const { trades } = replay(minutes(), five, {
      fit: ({ qty }) => (++asked < 3 ? 0 : qty),
    })
    expect(asked).toBe(3)
    // One look sees that the order never came, and the next one tries again. So the third try is in the fifth minute.
    expect(trades).toMatchObject([
      { qty: 5 * CONTRACT, entryTs: OPEN + 300_000 + BOT },
    ])
  })

  it("is asked once for each order, with the most that the order can cost", () => {
    const asked: [price: number, qty: number, ts: number, again: boolean][] = []
    const fit: Fit = ({ price, qty }, ts, _held, _entries, hasArrived) => {
      asked.push([price, qty, ts, hasArrived])
      return qty
    }
    const room = { ...five, order: { kind: "take", maxSlippage: 5 } } as const
    const { trades } = replay(jumping, room, { fit })
    // A sixtieth of the way from 50 to 90 cents is 50.67, and the closest price is 51.
    // The order pays that, which is less than its limit, so nobody asks again.
    expect(asked).toEqual([[5_500, 500, OPEN + 60_000, false]])
    expect(trades).toMatchObject([{ qty: 5 * CONTRACT, entryPrice: 5_100 }])
  })

  it("is asked about the next order when one found its price gone", () => {
    const asked: [price: number, qty: number, ts: number][] = []
    const fit: Fit = ({ price, qty }, ts) => {
      asked.push([price, qty, ts])
      return qty
    }
    const { trades, missed } = replay(gone, five, { fit })
    // The order at 50 cents finds 90 a second later and buys nothing. One look sees that, and the next one buys at 90 cents.
    expect(asked).toEqual([
      [5_000, 500, OPEN + 1_000],
      [9_000, 500, OPEN + 4_000],
    ])
    expect(trades).toMatchObject([{ qty: 5 * CONTRACT, entryPrice: 9_000 }])
    expect(missed).toBe(1)
  })

  it("is told the name of each order, and an order that did not go out leaves its name to the next", () => {
    const names: string[] = []
    const fit: Fit = ({ clientId, qty }) => {
      names.push(clientId)
      return names.length === 2 ? 0 : qty
    }
    const { trades } = replay(gone, five, { fit })
    // The first one went out and found its price gone. The second one did not go out. The third one bought.
    expect(names).toEqual(["1", "2", "2"])
    expect(trades).toMatchObject([{ entryTs: OPEN + 7_000 + BOT }])
  })

  it("is told which orders that can open a position are out already", () => {
    const both = ruleWith({
      entry: { kind: "always", side: "both" },
      order: { kind: "wait", offset: 0, cancelAfter: 600, cancelOnMove: null },
    })
    const seen: number[][] = []
    replay(seconds(), both, {
      fit: ({ qty }, _ts, _held, entries) => {
        seen.push(entries.map(({ price }) => price))
        return qty
      },
    })
    // The bid went out first, so the offer was told about it.
    expect(seen.slice(0, 2)).toEqual([[], [4_800]])
  })

  it("does not use up a turn of a rule that buys in turns", () => {
    const odds = new Uint16Array(15).fill(7_000)
    const bars = barsFrom(
      Array.from({ length: 15 }, (): Row => [48, 50]),
      { odds }
    )
    const rule: Rule = {
      ...EVERY_MINUTE,
      entry: { kind: "edge", minEdge: 1, odds: "model" },
      maxEntries: 2,
    }
    let asked = 0
    const { trades } = replay(bars, rule, {
      fit: ({ qty }) => (++asked <= 5 ? 0 : qty),
    })
    // Five turns bought nothing. They are none of the two buys the rule may make.
    expect(asked).toBe(7)
    expect(trades).toMatchObject([
      { qty: 2 * CONTRACT, entryTs: OPEN + 6 * 60_000 + BOT },
    ])
  })
})

describe("a turn whose order found its price gone", () => {
  const turns = (maxEntries: number, maxSlippage: number): Rule => ({
    ...EVERY_MINUTE,
    entry: { kind: "edge", minEdge: 1, odds: "model" },
    order: { kind: "take", maxSlippage },
    maxEntries,
  })
  // Our odds say 99% all the time. YES costs 50 cents for a minute and 90 cents after that.
  // In bars of a second, so that the bars show the price a second after the first turn.
  const bars = barsFrom(
    Array.from({ length: 900 }, (_, bar): Row =>
      bar < 60 ? [48, 50] : [88, 90]
    ),
    { stepMs: 1_000, odds: new Uint16Array(900).fill(9_900) }
  )

  it("was one of the buys that the rule may make, as in the bot", () => {
    // The first order finds 90 cents where its limit was 50, and buys nothing. It went out, so the one buy is used up.
    expect(replay(bars, turns(1, 0))).toEqual({
      trades: [],
      unfilled: 0,
      missed: 1,
    })
    // With a second buy to make, the next turn buys at 90 cents.
    expect(replay(bars, turns(2, 0))).toMatchObject({
      trades: [
        { entryPrice: 9_000, entryTs: OPEN + 120_000 + BOT, exit: "result" },
      ],
      missed: 1,
    })
  })

  it("is the same in the hard case, where a bar of a minute shows the price gone", () => {
    const minuteBars = barsFrom(
      Array.from({ length: 15 }, (_, bar): Row =>
        bar === 0 ? [48, 50] : [88, 90]
      ),
      { odds: new Uint16Array(15).fill(9_900) }
    )
    const hard = { gone: "by the next bar" } as const
    expect(replay(minuteBars, turns(1, 0), hard)).toEqual({
      trades: [],
      unfilled: 0,
      missed: 1,
    })
    expect(replay(minuteBars, turns(2, 0), hard)).toMatchObject({
      trades: [{ entryPrice: 9_000, entryTs: OPEN + 120_000 + BOT }],
      missed: 1,
    })
    // Without the hard case the bar of a minute does not show it, and the order pays its 50 cents.
    expect(replay(minuteBars, turns(1, 0))).toMatchObject({
      trades: [{ entryPrice: 5_000, entryTs: OPEN + 60_000 + BOT }],
      missed: 0,
    })
  })

  it("does not happen to an order that may pay what is there", () => {
    expect(replay(bars, turns(1, 40))).toMatchObject({
      trades: [{ entryPrice: 9_000, entryTs: OPEN + 60_000 + BOT }],
      missed: 0,
    })
  })
})

describe("a replay that goes one step at a time", () => {
  const settings = (rule: Rule): ReplaySettings => ({
    rule,
    delayMs: BOT,
    fees: STANDARD_FEES,
    bands: market().bands,
    trust: [],
    isQuiet: () => false,
  })

  it("does the same as the whole replay, and its steps come in the order of time", () => {
    const markets = fairMarkets({
      seed: 21,
      count: 60,
      bars: 180,
      stepMs: 5_000,
    })
    let trades = 0
    for (const { rule } of SAMPLE_RULES) {
      if (rule.market !== "updown") continue
      for (const bars of markets) {
        const steps = startReplay(bars, settings(rule))
        let last = bars.openTs
        for (let ts = steps.nextTs(); ts !== null; ts = steps.nextTs()) {
          expect(ts).toBeGreaterThanOrEqual(last)
          expect(ts).toBeLessThanOrEqual(bars.closeTs)
          last = ts
          steps.step()
        }
        const whole = replayMarket(bars, settings(rule))
        expect(steps.result()).toEqual(whole)
        trades += whole.trades.length
      }
    }
    expect(trades).toBeGreaterThan(100)
  })

  it("says what is held and which entries are out after every step", () => {
    const waits = ruleWith({
      order: { kind: "wait", offset: 0, cancelAfter: 600, cancelOnMove: null },
    })
    // A trade goes through the bid of 48 cents in the third minute.
    const steps = startReplay(minutes({ 2: [48, 50, 47, 50] }), settings(waits))
    expect(steps.nextTs()).toBe(OPEN + 60_000)
    expect(steps.entries()).toEqual([])
    steps.step()
    expect(steps.entries()).toMatchObject([{ book: "bid", price: 4_800 }])
    expect(steps.position().qty).toBe(0)
    steps.step()
    expect(steps.position().qty).toBe(0)
    steps.step()
    expect(steps.position()).toMatchObject({ qty: CONTRACT, cost: 480_000 })
    expect(steps.entries()).toEqual([])
    while (steps.nextTs() !== null) steps.step()
    expect(steps.result().trades).toMatchObject([
      { entryPrice: 4_800, exit: "result", waited: true },
    ])
    // Once it is over, a step does nothing.
    const held = steps.position()
    steps.step()
    expect(steps.position()).toBe(held)
  })

  it("names the orders that traded, in the order they did, and none that bought nothing", () => {
    const all = (bars: MarketBars, rule: Rule): readonly string[] => {
      const steps = startReplay(bars, settings(rule))
      expect(steps.traded()).toEqual([])
      while (steps.nextTs() !== null) steps.step()
      return steps.traded()
    }
    // The purchase and the sale at the stop.
    const stops = ruleWith({ exit: { stop: 5 } })
    expect(all(minutes({ 3: [30, 32] }), stops)).toEqual(["1", "2"])
    // Calm, and then 88 to 90 cents a second later: the first order finds its price gone, and the second one buys.
    const away = seconds(
      Object.fromEntries(
        Array.from({ length: 899 }, (_, i): [number, Row] => [i + 1, [88, 90]])
      )
    )
    expect(all(away, ruleWith())).toEqual(["2"])
    // A bid that nobody takes is the first order, and the one after it is taken.
    const waits = ruleWith({ order: WAIT })
    expect(all(minutes({ 7: [48, 50, 47, 50] }), waits)).toEqual(["2"])
  })

  it("is over at once for a market that never was open", () => {
    const steps = startReplay(
      minutes({}, { closeTs: OPEN }),
      settings(ruleWith())
    )
    expect(steps.nextTs()).toBeNull()
    expect(steps.result()).toEqual({ trades: [], unfilled: 0, missed: 0 })
  })
})
