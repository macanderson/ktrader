import { describe, expect, it } from "vitest"

import type { MarketBars } from "../backtest"
import type { Intent } from "../engine"
import { BOT_REACTION } from "../rule"
import { FAVORITES_PAY_MORE } from "../rules/favorites"
import { replayRun } from "../sim/backtest"
import { fairMarkets, requestWith, ruleWith } from "../sim/testing"
import { ProgramError, runProgram } from "./program"
import type { Look, News, Program } from "./program"
import { ruleProgram } from "./rule-program"

const MINUTE = 60_000
/** Our odds are right a little more often than not, so the trust in them has something to learn. */
const won = ({ result, openTs }: MarketBars): boolean =>
  (result === "yes") === (openTs / (15 * MINUTE)) % 5 > 0
const markets = fairMarkets({
  seed: 5,
  count: 20 * 96,
  bars: 15,
  stepMs: MINUTE,
}).map((market): MarketBars => ({
  ...market,
  // Odds of our own that lean away from the price, so that a rule has something to learn and to buy.
  odds: market.bid.map((bid, bar) =>
    bar === 14
      ? 0
      : Math.min(9_900, Math.max(100, bid + (won(market) ? 900 : -900)))
  ),
}))
const settings = { delayMs: 250, resultWaitMs: MINUTE, orders: "wait" } as const

describe("a rule as a program", () => {
  it.each([
    [
      "takes the leader",
      ruleWith({
        entry: { kind: "leader", pick: "leader" },
        filters: { price: { min: 60, max: 90 } },
      }),
    ],
    [
      "follows the index and gets out",
      ruleWith({
        entry: { kind: "bitcoin_move", bps: 3, seconds: 60, stance: "follow" },
        exit: { stop: 8, target: 15 },
        maxEntries: 3,
      }),
    ],
    [
      "waits in the book",
      ruleWith({
        entry: { kind: "price_move", move: 3, seconds: 60, stance: "fade" },
        order: {
          kind: "wait",
          offset: 0,
          cancelAfter: 120,
          cancelOnMove: null,
        },
      }),
    ],
    [
      "goes by odds that learn",
      ruleWith({
        entry: { kind: "edge", odds: "blended", minEdge: 0.1 },
        maxEntries: 2,
      }),
    ],
    ["buys in turns", FAVORITES_PAY_MORE],
  ])("makes the trades of the backtest when it %s", (_, rule) => {
    const expected = replayRun({
      rule,
      reaction: BOT_REACTION,
      dataset: { id: "made-up", version: "1", lockedFrom: Infinity },
      markets,
      locked: false,
      tried: 1,
    })
    const run = runProgram(ruleProgram(rule, settings), {
      ...settings,
      delayMs: BOT_REACTION.delayMs,
      trades: markets,
    })
    const plain = (trades: typeof run.trades) =>
      // The replay of a program does not know why it got out.
      trades
        .map(({ exit: _exit, ...trade }) => trade)
        .sort((a, b) => a.entryTs - b.entryTs)
    expect(expected.trades.length).toBeGreaterThan(50)
    expect(plain(run.trades)).toEqual(plain(expected.trades))
    expect(run.missed).toBe(expected.missed)
  })
})

/** Writes down all it is told, and sends what it is given. */
const listener = (
  answer: (look: Look) => readonly Intent[] = () => []
): Program & { news: News[]; looks: Look[] } => {
  const news: News[] = []
  const looks: Look[] = []
  return {
    news,
    looks,
    see: (one) => void news.push(one),
    decide(look) {
      looks.push(look)
      return answer(look)
    },
  }
}

describe("what a program is told", () => {
  const traded = markets.slice(0, 8)
  const read = traded.map((market) => ({
    ...market,
    ticker: `READ-${market.ticker}`,
  }))

  it("is never newer than the moment", () => {
    const program = listener()
    const values = [
      { ts: traded[0]!.openTs + 90_000, ticker: "TEST-0", values: { a: 1 } },
    ]
    runProgram(program, { ...settings, trades: traded, reads: read, values })
    const all = new Map([...traded, ...read].map((one) => [one.ticker, one]))
    let bars = 0
    for (const {
      ts,
      opened,
      bars: ended,
      results,
      values: told,
    } of program.news) {
      for (const { openTs } of opened) expect(openTs).toBeLessThanOrEqual(ts)
      for (const { ts: from } of told) expect(from).toBeLessThanOrEqual(ts)
      for (const { ticker, bar } of ended) {
        bars++
        const { openTs, stepMs } = all.get(ticker)!
        expect(openTs + (bar + 1) * stepMs).toBe(ts)
      }
      for (const { ticker } of results)
        expect(all.get(ticker)!.closeTs + MINUTE).toBeLessThanOrEqual(ts)
    }
    expect(bars).toBe(2 * 8 * 15)
  })

  it("decides alike whatever comes later", () => {
    const rule = ruleWith({
      entry: { kind: "price_move", move: 3, seconds: 60, stance: "follow" },
      maxEntries: 5,
    })
    const looksAt = (days: readonly MarketBars[]): unknown[] => {
      const own = ruleProgram(rule, settings)
      const sent: unknown[] = []
      runProgram(
        {
          see: (news) => own.see(news),
          decide(look) {
            const intents = own.decide(look)
            if (look.ts <= cut) sent.push(look.ts, look.ticker, intents)
            return intents
          },
        },
        { ...settings, trades: days }
      )
      return sent
    }
    const cut = traded[4]!.openTs + 7 * MINUTE
    const changed = traded.map((market): MarketBars => {
      const later = <T extends Uint16Array | Float64Array>(column: T): T =>
        column.map((value, bar) =>
          market.openTs + (bar + 1) * MINUTE > cut ? 5_000 : value
        ) as T
      return {
        ...market,
        bid: later(market.bid),
        ask: later(market.ask),
        index: later(market.index),
        result: market.closeTs > cut ? "no" : market.result,
      }
    })
    expect(looksAt(changed)).toEqual(looksAt(traded))
  })

  it("is a copy", () => {
    const rule = ruleWith()
    const vandal = ruleProgram(rule, settings)
    const run = (isVandal: boolean) =>
      runProgram(
        {
          see(news) {
            vandal.see(news)
            if (isVandal)
              for (const market of news.opened) market.history.fill(0)
          },
          decide(look) {
            const intents = vandal.decide(look)
            if (isVandal) look.position.qty = 1e9
            return intents
          },
        },
        { ...settings, trades: traded }
      ).trades
    expect(run(true)).toEqual(run(false))
  })
})

describe("a program that cannot be replayed", () => {
  const [market] = markets
  const place = (changes: Parameters<typeof requestWith>[0]): Intent => ({
    kind: "place",
    request: requestWith({
      ticker: market!.ticker,
      postOnly: false,
      expiresTs: null,
      ...changes,
    }),
  })
  it.each<[string, unknown]>([
    ["answers nothing", undefined],
    ["answers a word", ["buy"]],
    ["orders elsewhere", [place({ ticker: "OTHER" })]],
    ["orders at a price that is none", [place({ price: 5_050 })]],
    ["orders a half", [place({ qty: 0.5 })]],
    ["sells what it does not hold", [place({ book: "ask", reduceOnly: true })]],
    ["sends two at once", [place({}), place({})]],
    ["waits though it said it takes", [place({ postOnly: true })]],
  ])("%s", (_, answer) => {
    expect(() =>
      runProgram(
        listener(() => answer as Intent[]),
        { ...settings, orders: "take", trades: [market!] }
      )
    ).toThrow(ProgramError)
  })
})
