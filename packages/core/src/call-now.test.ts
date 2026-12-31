import { describe, expect, it } from "vitest"

import { callNow, ruleNow } from "./call-now"
import type { RuleNow } from "./call-now"
import type { Desk, WindowView } from "./desk"
import { learnedWith } from "./learning/testing"
import { createEngine } from "./live/engine"
import type { Engine } from "./live/engine"
import { flatPosition } from "./risk/account"
import type { Rule } from "./rule"
import { EVERY_MINUTE } from "./rules/learned-odds"
import { judgeTurn } from "./sim/rule-engine"
import type { Turn } from "./sim/rule-engine"
import { ruleWith } from "./sim/testing"
import { createScenario } from "./testing/scenario"
import { CONTRACT, DOLLAR, PRICE_ONE } from "./units"

const MINUTE = 60_000
const START = Date.UTC(2026, 11, 28, 15)

/** A made-up market and the engine that reads it, with half of the say for our own odds. */
function setUp(seed: number) {
  const scenario = createScenario({ seed, startTs: START, rungs: 2 })
  const engine = createEngine({
    closes: scenario.closes,
    learned: { KXBTC15M: learnedWith(0.5, 0.02, START) },
    events: [],
    settings: { bankroll: 1_000 * DOLLAR, risk: "standard" },
  })
  const second = (): Desk => {
    for (const event of scenario.next()) engine.push(event)
    return engine.read(scenario.now).desk
  }
  return { engine, second }
}

const windowOf = ({ current }: Desk): WindowView => {
  if (!current) throw new Error("No window is open.")
  return current
}

/** What the bot decides at the same moment, with the view that the engine gives it. */
function botsTurn(
  engine: Engine,
  rule: Rule,
  ticker: string,
  now: number
): Turn {
  const view = engine.view(ticker, now)
  if (!view) throw new Error("The engine does not know this contract.")
  return judgeTurn(
    rule,
    { ...view, position: flatPosition(ticker), orders: [] },
    now,
    () => CONTRACT
  )
}

/** The desk after so many seconds, and the window on it. */
function deskAfter(seconds: number, seed = 5) {
  const { second } = setUp(seed)
  let desk = second()
  for (let i = 1; i < seconds; i++) desk = second()
  return { desk, window: windowOf(desk) }
}

/** The window with other odds and prices, in cents. */
const priced = (
  window: WindowView,
  { odds, bid, ask }: { odds: number; bid: number; ask: number }
): WindowView => ({
  ...window,
  quote: window.quote && {
    ...window.quote,
    bid: bid * 100,
    ask: ask * 100,
  },
  score: { ...window.score, blended: odds },
})

describe("the call", () => {
  it("is the more likely result with its chance", () => {
    const { window } = deskAfter(300)
    const { plan } = window
    expect(callNow(window)).toEqual({
      side: plan?.finish,
      odds: plan?.finishOdds,
      by: "ktrader",
    })
    expect(callNow(window)?.odds).toBeGreaterThanOrEqual(0.5)
  })

  it("goes by Kalshi's price while ktrader has no odds, and is silent without either", () => {
    const { window } = deskAfter(300)
    const without = (market: number | null) =>
      callNow({ plan: null, score: { ...window.score, market } })
    expect(without(0.72)).toEqual({ side: "yes", odds: 0.72, by: "kalshi" })
    expect(without(0.25)).toEqual({ side: "no", odds: 0.75, by: "kalshi" })
    expect(without(null)).toBeNull()
  })
})

describe("what the rule makes of it", () => {
  it("is what the bot would decide, in every second of two windows", () => {
    // The spread of the made-up market is wide at times, so one rule takes any.
    const rules = [
      EVERY_MINUTE,
      ruleWith({
        ...EVERY_MINUTE,
        filters: { ...EVERY_MINUTE.filters, maxSpread: 20 },
      }),
    ]
    const seen = { buy: 0, wait: 0 }
    const { engine, second } = setUp(5)
    for (let i = 0; i < 30 * 60; i++) {
      const desk = second()
      if (!desk.current) continue
      for (const rule of rules) {
        const { ticker } = desk.current.spec
        const bot = botsTurn(engine, rule, ticker, desk.ts)
        const now = ruleNow(rule, desk, desk.current)
        if (now?.kind !== "buy") {
          seen.wait++
          expect(bot.request).toBeNull()
          continue
        }
        seen.buy++
        expect(now.side).toBe(bot.side)
        expect(bot.request).not.toBeNull()
      }
    }
    expect(seen.buy).toBeGreaterThan(20)
    expect(seen.wait).toBeGreaterThan(20)
  })

  it("names the side, its price and what it should bring after the fee", () => {
    const { desk, window } = deskAfter(300)
    const buy = (odds: number, bid: number, ask: number): RuleNow | null =>
      ruleNow(EVERY_MINUTE, desk, priced(window, { odds, bid, ask }))
    // 50¢ costs a fee of 1.75¢, which leaves 8.25¢ of the 10¢.
    expect(buy(0.6, 49, 50)).toEqual({
      kind: "buy",
      side: "yes",
      price: 5_000,
      edge: expect.closeTo(0.6 * PRICE_ONE - 5_000 - 175, 6) as number,
    })
    // NO costs what the best bid for YES leaves of a dollar.
    expect(buy(0.4, 50, 51)).toMatchObject({
      kind: "buy",
      side: "no",
      price: 5_000,
    })
    // 2.5¢ less the fee is less than a cent.
    expect(buy(0.525, 49, 50)).toEqual({ kind: "wait", why: "no signal" })
  })

  it("says that the edge is too large for a rule with a highest edge", () => {
    const { desk, window } = deskAfter(300)
    const small = ruleWith({
      ...EVERY_MINUTE,
      entry: { kind: "edge", minEdge: 0.5, maxEdge: 1, odds: "blended" },
    })
    const now = (odds: number) =>
      ruleNow(small, desk, priced(window, { odds, bid: 49, ask: 50 }))
    // 50 cents cost 51.75 with the fee.
    expect(now(0.6)).toEqual({ kind: "wait", why: "large edge" })
    expect(now(0.525)).toMatchObject({ kind: "buy", side: "yes" })
    expect(now(0.52)).toEqual({ kind: "wait", why: "no signal" })
  })

  it("says why it waits", () => {
    const { desk, window } = deskAfter(300)
    const cheap = priced(window, { odds: 0.9, bid: 49, ask: 50 })
    const why = (changes: Partial<Desk>, view = cheap) =>
      ruleNow(EVERY_MINUTE, { ...desk, ...changes }, view)
    const { openTs, closeTs } = window.spec
    const at = (ts: number) =>
      why(
        { ts },
        {
          ...cheap,
          quote: cheap.quote && { ...cheap.quote, ts, provenTs: ts },
          fair: cheap.fair && { ...cheap.fair, ts, provenTs: ts },
        }
      )
    expect(at(openTs + 5 * MINUTE)).toMatchObject({ kind: "buy" })
    expect(at(openTs + 30_000)).toEqual({ kind: "wait", why: "early" })
    expect(at(closeTs - MINUTE)).toEqual({ kind: "wait", why: "late" })
    expect(at(closeTs)).toEqual({ kind: "wait", why: "not open" })
    expect(why({ quiet: true })).toEqual({ kind: "wait", why: "news" })
    expect(why({}, priced(window, { odds: 0.9, bid: 40, ask: 50 }))).toEqual({
      kind: "wait",
      why: "spread",
    })
    expect(why({}, priced(window, { odds: 1, bid: 98, ask: 99 }))).toEqual({
      kind: "wait",
      why: "no signal",
    })
    expect(why({}, { ...cheap, quote: null })).toEqual({
      kind: "wait",
      why: "no price",
    })
    expect(why({ ts: desk.ts + 10_000 })).toEqual({
      kind: "wait",
      why: "no price",
    })
    expect(why({}, { ...cheap, fair: null })).toEqual({
      kind: "wait",
      why: "no odds",
    })
  })

  it("leaves a price outside the rule's range", () => {
    const { desk, window } = deskAfter(300)
    const favorites = ruleWith({
      ...EVERY_MINUTE,
      filters: { ...EVERY_MINUTE.filters, price: { min: 70, max: 98 } },
    })
    const cheap = priced(window, { odds: 0.9, bid: 49, ask: 50 })
    expect(ruleNow(favorites, desk, cheap)).toEqual({
      kind: "wait",
      why: "price",
    })
  })

  it("has no answer for a rule on nightly numbers, whose odds are not on the desk", () => {
    const { desk, window } = deskAfter(300)
    const cheap = priced(window, { odds: 0.9, bid: 49, ask: 50 })
    const entry = {
      kind: "edge",
      minEdge: 1,
      odds: "blended",
      numbers: "nightly",
    } as const
    expect(ruleNow(EVERY_MINUTE, desk, cheap)).toMatchObject({ kind: "buy" })
    expect(
      ruleNow(ruleWith({ ...EVERY_MINUTE, entry }), desk, cheap)
    ).toBeNull()
  })

  it("has no answer for a rule of another market or one that looks back", () => {
    const { desk, window } = deskAfter(300)
    expect(
      ruleNow({ ...EVERY_MINUTE, market: "above" }, desk, window)
    ).toBeNull()
    const entry = {
      kind: "price_move",
      move: 4,
      seconds: 60,
      stance: "follow",
    } as const
    expect(ruleNow(ruleWith({ entry }), desk, window)).toBeNull()
  })
})
