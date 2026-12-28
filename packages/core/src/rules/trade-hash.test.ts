import { describe, expect, it } from "vitest"

import { PARTS } from "../learning/trust"
import type { Rule } from "../rule"
import { replayMarket } from "../sim/replay"
import { barsFrom, fairMarkets, ruleWith } from "../sim/testing"
import { createRandom } from "../testing/random"
import { FINE_TAILS } from "../ticks"
import { ruleHash } from "./schema"
import { plainRule, tradeHash } from "./trade-hash"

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

describe("tradeHash", () => {
  it.each<[string, Change, Change]>([
    [
      "a pause after the only trade",
      { maxEntries: 1, cooldown: 0 },
      { maxEntries: 1, cooldown: 300 },
    ],
    [
      "a pause in a rule that buys in turns",
      { every: 60, maxEntries: 5, cooldown: 0 },
      { every: 60, maxEntries: 5, cooldown: 300 },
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
      "a cap that the stake never reaches",
      { size: kelly({ cap: null }) },
      { size: kelly({ cap: 25 }) },
    ],
    [
      "a Kelly size from before the cap",
      { size: kelly({ bankroll: 20, cap: null }) },
      { size: { kind: "kelly", fraction: 0.25, maxDollars: 20 } },
    ],
  ])("does not change with %s", (_what, one, other) => {
    expect(tradeHash(ruleWith(other))).toBe(tradeHash(ruleWith(one)))
    // The exact name still tells them apart, as it always did.
    expect(ruleHash(ruleWith(other))).not.toBe(ruleHash(ruleWith(one)))
  })

  it.each<[string, Change, Change]>([
    [
      "the pause between two trades",
      { maxEntries: 2, cooldown: 0 },
      { maxEntries: 2, cooldown: 300 },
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

  it("takes two rules for one where the data cannot tell them apart", () => {
    const careful = ruleWith({ filters: { skipNews: true } })
    expect(tradeHash(careful, ["skipNews"])).toBe(tradeHash(ruleWith()))
  })

  it("is the exact name for a rule with nothing to take out", () => {
    expect(tradeHash(ruleWith())).toBe(ruleHash(ruleWith()))
    // It is compared with names from other days, so it may not drift.
    expect(tradeHash(ruleWith())).toBe("1fa8c0175e61aa")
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
      yield ruleWith({
        entry: pick<Rule["entry"]>(
          { kind: "leader", pick: pick("leader", "trailer") },
          { kind: "always", side: pick("yes", "no") },
          move(1 + under(6)),
          bitcoin(1 + under(4))
        ),
        filters: {
          secondsLeft: { min, max: min + 60 * (1 + under(12)) },
          price: { min: lowest, max: lowest + 1 + under(30) },
        },
        order: pick<Rule["order"]>(
          { kind: "take", maxSlippage: under(21) },
          wait({ offset: under(3), cancelAfter: 60 * (1 + under(20)) })
        ),
        exit: {
          target: pick(null, 3, 8),
          stop: pick(null, 4),
          targetStyle: pick("wait", "take"),
        },
        size: pick<Rule["size"]>(
          { kind: "contracts", contracts: 3 },
          kelly({ bankroll: 200, cap: pick(null, 2, 50, 80) }),
          { kind: "kelly", fraction: 0.5, maxDollars: 100 }
        ),
        maxEntries: pick(1, 1, 3),
        cooldown: pick(0, 60, 180),
      })
    }
  }

  it("trades exactly like the rule it was made from", () => {
    const markets = [
      ...fairMarkets({ seed: 11, count: 25, bars: 15, stepMs: 60_000 }),
      ...fairMarkets({ seed: 12, count: 5, bars: 180, stepMs: 5_000 }),
      barsFrom(Array.from({ length: 15 }, () => [48, 50, 47, 51] as const)),
    ].map((one) => ({
      ...one,
      // Our own odds are off by a little, so that Kelly has something to stake.
      odds: one.bid.map((bid) => (bid === 0 ? 0 : Math.min(9_900, bid + 900))),
    }))
    let trades = 0
    let changed = 0
    for (const rule of rules(4, 400)) {
      const plain = plainRule(rule)
      if (ruleHash(plain) !== ruleHash(rule)) changed += 1
      for (const market of markets) {
        const replay = (one: Rule) =>
          replayMarket(market, {
            rule: one,
            delayMs: 250,
            fees: { kind: "quadratic", multiplier: 1 },
            bands: FINE_TAILS,
            trust: PARTS.map(() => ({ share: 1, error: 0 })),
            isQuiet: () => false,
          })
        const made = replay(rule)
        expect(replay(plain), JSON.stringify(rule)).toEqual(made)
        trades += made.trades.length
      }
    }
    // Enough happened for this to mean something.
    expect(trades).toBeGreaterThan(1_000)
    expect(changed).toBeGreaterThan(200)
  })
})
