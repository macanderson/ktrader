import { describe, expect, it } from "vitest"

import type { MarketBars } from "../backtest"
import { PARTS } from "../learning/trust"
import type { Rule } from "../rule"
import { replayMarket } from "../sim/replay"
import { barsFrom, fairMarkets, ruleWith } from "../sim/testing"
import { createRandom } from "../testing/random"
import { FINE_TAILS } from "../ticks"
import { parseRule, ruleHash } from "./schema"
import { backtestHash, plainRule, tradeHash } from "./trade-hash"

type Change = Parameters<typeof ruleWith>[0]

const wait = (changes: object = {}) =>
  ({
    kind: "wait",
    offset: 1,
    cancelAfter: 60,
    cancelOnMove: 5,
    ...changes,
  }) as const
const move = (cents: number) =>
  ({ kind: "price_move", move: cents, seconds: 60, stance: "fade" }) as const
const bitcoin = (bps: number) =>
  ({ kind: "bitcoin_move", bps, seconds: 60, stance: "follow" }) as const
const kelly = (changes: object) =>
  ({
    kind: "kelly",
    fraction: 0.25,
    bankroll: 100,
    cap: 5,
    ...changes,
  }) as const
const NARROW = { price: { min: 86, max: 90 } }
const SHORT = { secondsLeft: { min: 60, max: 300 } }
const EDGE = { kind: "edge", minEdge: 1, odds: "model" } as const
/** Thirteen turns, from 14 minutes before the close to 2 minutes before it. */
const TURNS = { every: 60, filters: { secondsLeft: { min: 120, max: 840 } } }

describe("tradeHash", () => {
  it.each<[string, Change, Change]>([
    [
      "a pause after the only trade",
      { maxEntries: 1, cooldown: 0 },
      { maxEntries: 1, cooldown: 300 },
    ],
    [
      "a pause that leaves no turn out",
      { every: 60, maxEntries: 5, cooldown: 0 },
      { every: 60, maxEntries: 5, cooldown: 60 },
    ],
    [
      "a pause that ends between two turns",
      { every: 60, maxEntries: 5, cooldown: 61 },
      { every: 60, maxEntries: 5, cooldown: 120 },
    ],
    [
      "more trades for a rule that holds its first to the result",
      { maxEntries: 1, cooldown: 0 },
      { maxEntries: 2, cooldown: 0 },
    ],
    [
      "more trades and a pause for a rule that holds to the result",
      { order: wait(), maxEntries: 1, cooldown: 60 },
      { order: wait(), maxEntries: 100, cooldown: 300 },
    ],
    [
      "more trades than there are turns",
      { ...TURNS, maxEntries: 13 },
      { ...TURNS, maxEntries: 100 },
    ],
    [
      "a time between two turns",
      { ...TURNS, maxEntries: 5 },
      {
        ...TURNS,
        maxEntries: 5,
        filters: { secondsLeft: { min: 61, max: 899 } },
      },
    ],
    [
      "how far apart the turns are when there is only one",
      { every: 120, filters: { secondsLeft: { min: 100, max: 130 } } },
      { every: 60, filters: { secondsLeft: { min: 100, max: 130 } } },
    ],
    [
      "more trades than the pauses leave time for",
      { exit: { stop: 4 }, filters: SHORT, maxEntries: 3, cooldown: 120 },
      { exit: { stop: 4 }, filters: SHORT, maxEntries: 50, cooldown: 120 },
    ],
    [
      "more trades for a rule that only sells shortly before the close",
      { exit: { beforeClose: 30 }, filters: SHORT, maxEntries: 1 },
      { exit: { beforeClose: 30 }, filters: SHORT, maxEntries: 2 },
    ],
    [
      "a pause for a rule that only sells shortly before the close",
      {
        exit: { beforeClose: 30 },
        filters: SHORT,
        maxEntries: 2,
        cooldown: 0,
      },
      {
        exit: { beforeClose: 30 },
        filters: SHORT,
        maxEntries: 100,
        cooldown: 60,
      },
    ],
    [
      "more trades than the holding time leaves time for",
      { exit: { after: 120 }, filters: SHORT, maxEntries: 3 },
      { exit: { after: 120 }, filters: SHORT, maxEntries: 100 },
    ],
    [
      "a third trade that would start just too late",
      { exit: { after: 120 }, filters: SHORT, maxEntries: 2 },
      { exit: { after: 120 }, filters: SHORT, maxEntries: 3 },
    ],
    [
      "more trades than the holding time leaves time for before the close",
      {
        exit: { after: 100, beforeClose: 50 },
        filters: SHORT,
        maxEntries: 3,
      },
      {
        exit: { after: 100, beforeClose: 50 },
        filters: SHORT,
        maxEntries: 4,
      },
    ],
    [
      "more trades than the holding time and the pause leave time for",
      { exit: { after: 90 }, filters: SHORT, maxEntries: 2, cooldown: 60 },
      { exit: { after: 90 }, filters: SHORT, maxEntries: 3, cooldown: 60 },
    ],
    [
      "a pause after a holding time that leaves time for one trade",
      { exit: { after: 240 }, filters: SHORT, maxEntries: 1, cooldown: 0 },
      { exit: { after: 240 }, filters: SHORT, maxEntries: 5, cooldown: 60 },
    ],
    [
      "a pause that is longer than the time to get in",
      { exit: { stop: 4 }, filters: SHORT, maxEntries: 1, cooldown: 0 },
      { exit: { stop: 4 }, filters: SHORT, maxEntries: 2, cooldown: 300 },
    ],
    [
      "a holding time that ends after the last moment to sell",
      { exit: { beforeClose: 50, after: null }, filters: SHORT },
      { exit: { beforeClose: 50, after: 250 }, filters: SHORT },
    ],
    [
      "a way to sell at a target that is not there",
      { exit: { target: null, targetStyle: "wait" } },
      { exit: { target: null, targetStyle: "take" } },
    ],
    [
      "less than the engine's unit of a price",
      { entry: move(8) },
      { entry: move(8.001) },
    ],
    [
      "less than a hundredth of the unit of a move of Bitcoin",
      { entry: bitcoin(5) },
      { entry: bitcoin(5.001) },
    ],
    [
      "a price that is a hair off",
      { filters: { price: { min: 10, max: 90 }, maxSpread: 3 } },
      { filters: { price: { min: 10.004, max: 89.996 }, maxSpread: 3.0001 } },
    ],
    [
      "more slippage than the highest price allows",
      { order: { kind: "take", maxSlippage: 5 }, filters: NARROW },
      { order: { kind: "take", maxSlippage: 20 }, filters: NARROW },
    ],
    [
      "waiting past the last moment to get in",
      { order: wait({ cancelAfter: 240 }), filters: SHORT },
      { order: wait({ cancelAfter: 3_600 }), filters: SHORT },
    ],
    [
      "cents of slippage that an order up to the edge never looks at",
      { entry: EDGE, order: { kind: "take", maxSlippage: 0, upTo: "edge" } },
      { entry: EDGE, order: { kind: "take", maxSlippage: 5, upTo: "edge" } },
    ],
    [
      "a cap that the stake never reaches",
      { size: kelly({ cap: null }) },
      { size: kelly({ cap: 25 }) },
    ],
    [
      "a Kelly size from before the cap",
      { size: kelly({ bankroll: 20, cap: null }) },
      { size: { kind: "kelly", fraction: 0.25, maxDollars: 20 } },
    ],
    [
      "a larger share of a smaller bankroll",
      { size: kelly({ fraction: 0.25, bankroll: 100 }) },
      { size: kelly({ fraction: 0.5, bankroll: 50 }) },
    ],
    [
      "a larger share of a smaller bankroll, from before the cap",
      { size: { kind: "kelly", fraction: 0.1, maxDollars: 30 } },
      { size: { kind: "kelly", fraction: 0.3, maxDollars: 10 } },
    ],
  ])("does not change with %s", (_what, one, other) => {
    expect(tradeHash(ruleWith(other))).toBe(tradeHash(ruleWith(one)))
    // The exact name still tells them apart, as it always did.
    expect(ruleHash(ruleWith(other))).not.toBe(ruleHash(ruleWith(one)))
  })

  it.each<[string, Change, Change]>([
    [
      "the pause between two trades",
      { exit: { stop: 4 }, maxEntries: 2, cooldown: 0 },
      { exit: { stop: 4 }, maxEntries: 2, cooldown: 300 },
    ],
    [
      "how many trades there may be",
      { exit: { stop: 4 }, maxEntries: 1 },
      { exit: { stop: 4 }, maxEntries: 2 },
    ],
    [
      "one trade less than the pauses leave time for",
      { exit: { stop: 4 }, filters: SHORT, maxEntries: 2, cooldown: 110 },
      { exit: { stop: 4 }, filters: SHORT, maxEntries: 3, cooldown: 110 },
    ],
    [
      "one trade less than the holding time leaves time for",
      { exit: { after: 110 }, filters: SHORT, maxEntries: 2 },
      { exit: { after: 110 }, filters: SHORT, maxEntries: 3 },
    ],
    [
      "how many trades there may be when a stop can end one early",
      { exit: { after: 120, stop: 4 }, filters: SHORT, maxEntries: 3 },
      { exit: { after: 120, stop: 4 }, filters: SHORT, maxEntries: 100 },
    ],
    [
      "how often both sides are quoted before a sale near the close",
      {
        entry: { kind: "always", side: "both" },
        order: wait(),
        exit: { beforeClose: 30 },
        filters: SHORT,
      },
      {
        entry: { kind: "always", side: "both" },
        order: wait(),
        exit: { beforeClose: 30 },
        filters: SHORT,
        maxEntries: 2,
      },
    ],
    [
      "how often both sides are quoted, because two fills end a trade",
      { entry: { kind: "always", side: "both" }, order: wait() },
      {
        entry: { kind: "always", side: "both" },
        order: wait(),
        maxEntries: 2,
      },
    ],
    [
      "one turn less",
      { ...TURNS, maxEntries: 12 },
      { ...TURNS, maxEntries: 13 },
    ],
    [
      "a pause that leaves turns out",
      { ...TURNS, maxEntries: 5, cooldown: 0 },
      { ...TURNS, maxEntries: 5, cooldown: 300 },
    ],
    [
      "how far apart the turns are",
      { ...TURNS, maxEntries: 5 },
      { ...TURNS, maxEntries: 5, every: 120 },
    ],
    [
      "a holding time that ends in time",
      { exit: { beforeClose: 50, after: null }, filters: SHORT },
      { exit: { beforeClose: 50, after: 249 }, filters: SHORT },
    ],
    [
      "the way to sell at a target",
      { exit: { target: 4, targetStyle: "wait" } },
      { exit: { target: 4, targetStyle: "take" } },
    ],
    ["a hundredth of a cent", { entry: move(8) }, { entry: move(8.01) }],
    [
      "how long an order waits",
      { order: wait() },
      { order: wait({ cancelAfter: 61 }) },
    ],
    [
      "how much more an order may pay",
      { order: { kind: "take", maxSlippage: 0 } },
      { order: { kind: "take", maxSlippage: 10 } },
    ],
    [
      "an order that pays up to the edge",
      { entry: EDGE, order: { kind: "take", maxSlippage: 0 } },
      { entry: EDGE, order: { kind: "take", maxSlippage: 0, upTo: "edge" } },
    ],
    [
      "a highest edge",
      { entry: { ...EDGE, minEdge: 0.5 } },
      { entry: { ...EDGE, minEdge: 0.5, maxEdge: 1 } },
    ],
    [
      "how large the highest edge is",
      { entry: { ...EDGE, minEdge: 0.5, maxEdge: 1 } },
      { entry: { ...EDGE, minEdge: 0.5, maxEdge: 1.01 } },
    ],
    [
      // The bot's trades are measured under this name, and those come later. A backtest goes by `backtestHash`.
      "a turn that waits for its minute",
      { every: 60, entry: EDGE },
      { every: 60, entry: { ...EDGE, waitsForMinute: true } },
    ],
    [
      "a bid that goes first",
      { ...TURNS, order: { kind: "take", maxSlippage: 10 } },
      { ...TURNS, order: { kind: "take", maxSlippage: 10, bidFirst: 5 } },
    ],
    [
      "how long the bid waits",
      { ...TURNS, order: { kind: "take", maxSlippage: 10, bidFirst: 5 } },
      { ...TURNS, order: { kind: "take", maxSlippage: 10, bidFirst: 6 } },
    ],
    [
      "where the bid stands",
      { ...TURNS, order: { kind: "take", maxSlippage: 10, bidFirst: 5 } },
      {
        ...TURNS,
        order: {
          kind: "take",
          maxSlippage: 10,
          bidFirst: 5,
          bidAt: "below_offer",
        },
      },
    ],
    ["the cap", { size: kelly({}) }, { size: kelly({ cap: 6 }) }],
    ["the bankroll", { size: kelly({}) }, { size: kelly({ bankroll: 90 }) }],
    [
      "staying out around news",
      { filters: { skipNews: true } },
      { filters: { skipNews: false } },
    ],
  ])("changes with %s", (_what, one, other) => {
    expect(tradeHash(ruleWith(other))).not.toBe(tradeHash(ruleWith(one)))
  })

  it("is the exact name for a rule with nothing to take out", () => {
    expect(tradeHash(ruleWith())).toBe(ruleHash(ruleWith()))
    // It is compared with names from other days, so it may not drift.
    expect(tradeHash(ruleWith())).toBe("1fa8c0175e61aa")
  })
})

describe("backtestHash", () => {
  const careful = ruleWith({ filters: { skipNews: true } })
  const plain = ruleWith({ ...TURNS, entry: EDGE })
  const waits = ruleWith({ ...TURNS, entry: { ...EDGE, waitsForMinute: true } })

  it("takes two rules for one where the data cannot tell them apart", () => {
    expect(backtestHash(careful, ["skipNews"])).toBe(backtestHash(ruleWith()))
    expect(backtestHash(careful)).not.toBe(backtestHash(ruleWith()))
  })

  it("takes a rule that waits for its minute for its twin that does not", () => {
    expect(backtestHash(waits)).toBe(backtestHash(plain))
    expect(backtestHash(waits, ["skipNews"])).toBe(
      backtestHash(plain, ["skipNews"])
    )
  })

  it("is the name of what the bot trades for a rule with nothing that only the bot does", () => {
    for (const rule of [ruleWith(), careful, plain])
      expect(backtestHash(rule)).toBe(tradeHash(rule))
  })
})

describe("plainRule", () => {
  /** Rules with settings that often do nothing, and prices in whole units of the engine. */
  function* rules(seed: number, count: number): Generator<Rule> {
    const random = createRandom(seed)
    const under = (limit: number): number =>
      Math.floor(random.uniform() * limit)
    const pick = <T>(...values: readonly [T, ...T[]]): T =>
      values[under(values.length)] ?? values[0]
    for (let n = 0; n < count; n++) {
      const lowest = 5 + under(60)
      const min = pick(0, 60, 120)
      const max = min + 60 * (1 + under(12))
      yield ruleWith({
        entry: pick<Rule["entry"]>(
          { kind: "leader", pick: pick("leader", "trailer") },
          { kind: "always", side: pick("yes", "no") },
          move(1 + under(6)),
          bitcoin(1 + under(4))
        ),
        filters: {
          secondsLeft: { min, max },
          price: { min: lowest, max: lowest + 1 + under(30) },
        },
        order: pick<Rule["order"]>(
          { kind: "take", maxSlippage: under(21) },
          wait({ offset: under(3), cancelAfter: 60 * (1 + under(20)) })
        ),
        exit: {
          target: pick(null, null, 3, 8),
          stop: pick(null, null, 4),
          after: pick(null, ...[45, 120, 400].filter((time) => time < max)),
          // A rule may not still buy when it is time to sell.
          beforeClose: min > 50 ? pick(null, 30, 50) : null,
          targetStyle: pick("wait", "take"),
        },
        size: pick<Rule["size"]>(
          { kind: "contracts", contracts: 3 },
          kelly({ bankroll: 200, cap: pick(null, 2, 50, 80) }),
          { kind: "kelly", fraction: 0.5, maxDollars: 100 }
        ),
        maxEntries: pick(1, 2, 3, 20),
        cooldown: pick(0, 60, 180, 600),
      })
    }
  }

  /** Rules that buy in turns, often with more trades than turns and with times between two of them. */
  function* rulesInTurns(seed: number, count: number): Generator<Rule> {
    const random = createRandom(seed)
    const under = (limit: number): number =>
      Math.floor(random.uniform() * limit)
    const pick = <T>(...values: readonly [T, ...T[]]): T =>
      values[under(values.length)] ?? values[0]
    for (let n = 0; n < count; n++) {
      const min = under(300)
      yield ruleWith({
        entry: pick<Rule["entry"]>(
          { kind: "leader", pick: pick("leader", "trailer") },
          { kind: "always", side: pick("yes", "no") },
          move(1 + under(6))
        ),
        filters: { secondsLeft: { min, max: min + 1 + under(600) } },
        order: { kind: "take", maxSlippage: under(4) },
        every: pick(30, 60, 90, 120, 300),
        maxEntries: pick(1, 2, 5, 100),
        cooldown: pick(0, 60, 100, 300),
      })
    }
  }

  const markets = [
    ...fairMarkets({ seed: 11, count: 25, bars: 15, stepMs: 60_000 }),
    ...fairMarkets({ seed: 12, count: 5, bars: 180, stepMs: 5_000 }),
    barsFrom(Array.from({ length: 15 }, () => [48, 50, 47, 51] as const)),
  ].map((one) => ({
    ...one,
    // Our own odds are off by a little, so that Kelly has something to stake.
    odds: one.bid.map((bid) => (bid === 0 ? 0 : Math.min(9_900, bid + 900))),
  }))

  const replayWith = (market: MarketBars, rule: Rule) =>
    replayMarket(market, {
      rule,
      delayMs: 250,
      fees: { kind: "quadratic", multiplier: 1 },
      bands: FINE_TAILS,
      trust: PARTS.map(() => ({ share: 1, error: 0 })),
      isQuiet: () => false,
    })

  // The price stands still and shows every 5 seconds, so only the clock ends a trade.
  const still = barsFrom(
    Array.from({ length: 180 }, () => [48, 50, 48, 50] as const),
    { stepMs: 5_000 }
  )
  it.each<[number, string, Change]>([
    [1, "sells shortly before the close", { exit: { beforeClose: 30 } }],
    [2, "holds for half of the time", { exit: { after: 120 } }],
    [3, "holds for less than half of the time", { exit: { after: 110 } }],
    [3, "holds and pauses", { exit: { after: 60 }, cooldown: 50 }],
  ])("allows the %i that fit when a rule %s", (most, _what, change) => {
    const rule = ruleWith({ filters: SHORT, maxEntries: 100, ...change })
    expect(parseRule(rule).ok).toBe(true)
    expect(plainRule(rule).maxEntries).toBe(most)
    expect(replayWith(still, rule).trades).toHaveLength(most)
  })

  it.each([
    ["makes one trade after the other", rules(4, 400)],
    ["buys in turns", rulesInTurns(5, 200)],
  ])("trades exactly like a rule that %s", (_what, all) => {
    let trades = 0
    let changed = 0
    let count = 0
    for (const rule of all) {
      expect(parseRule(rule).ok, JSON.stringify(rule)).toBe(true)
      const plain = plainRule(rule)
      count += 1
      if (ruleHash(plain) !== ruleHash(rule)) changed += 1
      for (const market of markets) {
        const made = replayWith(market, rule)
        expect(replayWith(market, plain), JSON.stringify(rule)).toEqual(made)
        trades += made.trades.length
      }
    }
    // Enough happened for this to mean something.
    expect(trades).toBeGreaterThan(1_000)
    expect(changed).toBeGreaterThan(count / 2)
  })

  // What `backtestHash` rests on. A replay that waits one day breaks this first.
  it("trades in a replay like the twin of a rule that waits for its minute", () => {
    let trades = 0
    for (const minEdge of [0, 1, 4]) {
      const entry = { ...EDGE, minEdge }
      const rule = ruleWith({ ...TURNS, maxEntries: 13, entry })
      const waits = {
        ...rule,
        entry: { ...entry, waitsForMinute: true as const },
      }
      expect(parseRule(waits).ok).toBe(true)
      for (const market of markets) {
        const made = replayWith(market, rule)
        expect(replayWith(market, waits)).toEqual(made)
        trades += made.trades.length
      }
    }
    expect(trades).toBeGreaterThan(50)
  })
})
