import { describe, expect, it, vi } from "vitest"

import type { BacktestTrade, MarketBars } from "../backtest"
import type { MarketView } from "../engine"
import { PARTS } from "../learning/trust"
import type { Trust } from "../learning/trust"
import type { Rule } from "../rule"
import { feeOnFill, STANDARD_FEES } from "../risk/account"
import { EVERY_MINUTE } from "../rules/every-minute"
import { PRESETS } from "../rules/presets"
import { createRandom } from "../testing/random"
import { DOLLAR } from "../units"
import { replayMarket } from "./replay"
import type { ReplaySettings } from "./replay"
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
    stepRule: (rule, state, view) => {
      watcher.look?.(view)
      return engine.stepRule(rule, state, view)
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

    const rising = minutes({ 1: [58, 60] })
    expect(paid(rising, yes, HAND)).toBe(5_100)
    expect(paid(turnBars(rising), no, HAND)).toBe(5_100)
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
    const { trades } = replay(seconds({ 1: [58, 60] }), rule)
    expect(trades).toMatchObject([
      { entryPrice: 5_000, entryTs: OPEN + 4_000 + BOT },
    ])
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
    expect(replay(minutes(), rule)).toEqual({ trades: [], unfilled: 3 })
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

    for (const { rule } of PRESETS)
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
    for (const { rule } of PRESETS)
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
    const { every, ...once } = { ...EVERY_MINUTE.rule, maxEntries: 1 }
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
      const together = replay(bars, EVERY_MINUTE.rule, { trust }).trades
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

describe("the ready-made rules for an early dip under 10 cents", () => {
  const presetOf = (id: string): Rule => {
    const preset = PRESETS.find((one) => one.id === id)
    if (!preset) throw new Error(`The rule ${id} is gone from the presets.`)
    return preset.rule
  }
  const DIP = presetOf("early-dip")
  const DROP = presetOf("early-drop")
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
