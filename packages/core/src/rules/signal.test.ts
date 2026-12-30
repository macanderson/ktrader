import { describe, expect, it } from "vitest"

import type { Lookback, MarketView } from "../engine"
import type { Entry, Rule } from "../rule"
import { market, ruleWith, viewWith } from "../sim/testing"
import { highestPrice } from "../sim/turn-reading"
import { DOLLAR, MOST_DOLLARS, MOST_QTY, priceFromCents } from "../units"
import { bestBid, bestOffer, onGrid } from "./side"
import {
  edgeAt,
  edgeLimit,
  entryCost,
  entryPrice,
  entrySignal,
  entrySize,
  inWholeContracts,
  waitingPrice,
} from "./signal"

const WAIT = {
  kind: "wait",
  offset: 0,
  cancelAfter: 60,
  cancelOnMove: null,
} as const

const past = (changes: Partial<Lookback>): Lookback => ({
  mid: () => null,
  index: () => null,
  bigNet: () => 0,
  ...changes,
})

describe("a side and its prices", () => {
  it("buys NO from whoever bids for YES", () => {
    const view = viewWith({ bid: 4_800, ask: 5_000 })
    expect(bestOffer("yes", view)).toBe(5_000)
    expect(bestBid("yes", view)).toBe(4_800)
    expect(bestOffer("no", view)).toBe(5_200)
    expect(bestBid("no", view)).toBe(5_000)
    expect(bestOffer("no", viewWith({ bid: null }))).toBeNull()
  })

  it("rounds to a price the market takes, seen from that side", () => {
    const view = viewWith()
    expect(onGrid("yes", 5_050, "down", view)).toBe(5_000)
    expect(onGrid("yes", 5_050, "up", view)).toBe(5_100)
    expect(onGrid("no", 5_050, "down", view)).toBe(5_000)
    expect(onGrid("no", 5_050, "up", view)).toBe(5_100)
    // Below 10¢ and above 90¢ there are tenths of a cent.
    expect(onGrid("no", 9_555, "down", view)).toBe(9_550)
    expect(onGrid("yes", 5, "down", view)).toBeNull()
    expect(onGrid("yes", 9_995, "up", view)).toBeNull()
    const bands = [{ from: 0, to: 10_000, step: 100 }]
    const wide = viewWith({ spec: market({ bands }) })
    expect(onGrid("yes", 50, "down", wide)).toBeNull()
    expect(onGrid("no", 50, "down", wide)).toBeNull()
  })
})

describe("entrySignal", () => {
  const signalOf = (entry: Entry, changes: Partial<MarketView>) =>
    entrySignal(ruleWith({ entry }), viewWith(changes))

  /** Every case for following the move. Fading it has to give the other side. */
  it.each<[string, Entry, Partial<MarketView>, "yes" | "no" | null]>([
    [
      "the contract rose by enough",
      { kind: "price_move", move: 4, seconds: 60, stance: "follow" },
      { past: past({ mid: (ago) => (ago === 60 ? 4_500 : null) }) },
      "yes",
    ],
    [
      "the contract fell by enough",
      { kind: "price_move", move: 4, seconds: 60, stance: "follow" },
      { past: past({ mid: () => 5_300 }) },
      "no",
    ],
    [
      "the contract did not move far enough",
      { kind: "price_move", move: 4, seconds: 60, stance: "follow" },
      { past: past({ mid: () => 4_501 }) },
      null,
    ],
    [
      "nobody knows where the contract was",
      { kind: "price_move", move: 4, seconds: 60, stance: "follow" },
      {},
      null,
    ],
    [
      "Bitcoin rose by enough",
      { kind: "bitcoin_move", bps: 10, seconds: 5, stance: "follow" },
      { past: past({ index: (ago) => (ago === 0 ? 50_051 : 50_000) }) },
      "yes",
    ],
    [
      "Bitcoin fell by enough",
      { kind: "bitcoin_move", bps: 10, seconds: 5, stance: "follow" },
      { past: past({ index: (ago) => (ago === 0 ? 49_949 : 50_000) }) },
      "no",
    ],
    [
      "Bitcoin did not move far enough",
      { kind: "bitcoin_move", bps: 10, seconds: 5, stance: "follow" },
      { past: past({ index: (ago) => (ago === 0 ? 50_049 : 50_000) }) },
      null,
    ],
    [
      "nobody knows where Bitcoin was",
      { kind: "bitcoin_move", bps: 10, seconds: 5, stance: "follow" },
      { past: past({ index: (ago) => (ago === 0 ? 50_051 : null) }) },
      null,
    ],
    [
      "nobody knows where Bitcoin is",
      { kind: "bitcoin_move", bps: 10, seconds: 5, stance: "follow" },
      { past: past({ index: (ago) => (ago === 0 ? null : 50_000) }) },
      null,
    ],
    [
      "the last window went up",
      { kind: "last_window", sd: 1.5, stance: "follow" },
      { lastWindowSd: 1.6 },
      "yes",
    ],
    [
      "the last window went up a little",
      { kind: "last_window", sd: 0.5, stance: "follow" },
      { lastWindowSd: 0.6 },
      "yes",
    ],
    [
      "the last window was an ordinary one",
      { kind: "last_window", sd: 1.5, stance: "follow" },
      { lastWindowSd: -1.4 },
      null,
    ],
    [
      "nobody knows the last window",
      { kind: "last_window", sd: 0, stance: "follow" },
      {},
      null,
    ],
    [
      "big orders bought YES",
      { kind: "big_orders", dollars: 500, seconds: 30, stance: "follow" },
      { past: past({ bigNet: (span) => (span === 30 ? 500 * DOLLAR : 0) }) },
      "yes",
    ],
    [
      "big orders bought NO",
      { kind: "big_orders", dollars: 500, seconds: 30, stance: "follow" },
      { past: past({ bigNet: () => -500 * DOLLAR }) },
      "no",
    ],
    [
      "big orders bought too little",
      { kind: "big_orders", dollars: 500, seconds: 30, stance: "follow" },
      { past: past({ bigNet: () => 499 * DOLLAR }) },
      null,
    ],
    [
      "nobody knows what big orders bought",
      { kind: "big_orders", dollars: 0, seconds: 30, stance: "follow" },
      { past: past({ bigNet: () => null }) },
      null,
    ],
  ])("when %s", (_when, entry, changes, side) => {
    expect(signalOf(entry, changes)).toBe(side)
    const other = side && (side === "yes" ? "no" : "yes")
    expect(signalOf({ ...entry, stance: "fade" } as Entry, changes)).toBe(other)
  })

  it("knows who is ahead, and that nobody is at 50¢", () => {
    const leader: Entry = { kind: "leader", pick: "leader" }
    const trailer: Entry = { kind: "leader", pick: "trailer" }
    expect(signalOf(leader, { bid: 5_000, ask: 5_200 })).toBe("yes")
    expect(signalOf(trailer, { bid: 5_000, ask: 5_200 })).toBe("no")
    expect(signalOf(leader, { bid: 4_800, ask: 5_000 })).toBe("no")
    expect(signalOf(leader, { bid: 4_900, ask: 5_100 })).toBeNull()
    expect(signalOf(leader, { bid: null })).toBeNull()
  })

  it("buys the side with the larger edge, after the fee", () => {
    const entry: Entry = { kind: "edge", minEdge: 3, odds: "model" }
    // YES at 50¢ costs 51.75¢ with its fee, NO at 52¢ costs 53.75¢.
    expect(signalOf(entry, { model: 0.548 })).toBe("yes")
    expect(signalOf(entry, { model: 0.547 })).toBeNull()
    expect(signalOf(entry, { model: 0.432 })).toBe("no")
    expect(signalOf(entry, { model: 0.433 })).toBeNull()
    expect(signalOf(entry, { blended: 0.9 })).toBeNull()
    expect(signalOf(entry, { model: NaN })).toBeNull()
    expect(signalOf({ ...entry, odds: "blended" }, { blended: 0.9 })).toBe(
      "yes"
    )
    // Waiting costs no fee. YES at 48¢ is then worth two cents more than it costs, and that is just enough.
    const waits = ruleWith({ order: WAIT, entry: { ...entry, minEdge: 2 } })
    expect(entrySignal(waits, viewWith({ model: 0.5 }))).toBe("yes")
    expect(entrySignal(waits, viewWith({ model: 0.4999 }))).toBeNull()
  })
})

describe("the price and the size of an entry", () => {
  const waiting = (offset: number): Rule =>
    ruleWith({ order: { ...WAIT, offset } })

  it("pays the offer when it trades at once", () => {
    expect(entryPrice(ruleWith(), "yes", viewWith())).toBe(5_000)
    expect(entryPrice(ruleWith(), "no", viewWith())).toBe(5_200)
    expect(entryPrice(ruleWith(), "yes", viewWith({ ask: null }))).toBeNull()
  })

  it("waits at the best bid or a little off it, and never trades at once", () => {
    const view = viewWith({ bid: 4_700, ask: 5_000 })
    expect(entryPrice(waiting(0), "yes", view)).toBe(4_700)
    expect(entryPrice(waiting(1), "yes", view)).toBe(4_800)
    expect(entryPrice(waiting(-3), "yes", view)).toBe(4_400)
    expect(entryPrice(waiting(9), "yes", view)).toBe(4_900)
    // The best bid for NO is 50¢, its offer 53¢.
    expect(entryPrice(waiting(0), "no", view)).toBe(5_000)
    expect(entryPrice(waiting(9), "no", view)).toBe(5_200)
    for (const offset of [0, 1])
      expect(
        entryPrice(waiting(offset), "yes", viewWith({ bid: null }))
      ).toBeNull()
  })

  it("pays no fee for a waiting order", () => {
    const view = viewWith({ model: 0.5 })
    expect(edgeAt(waiting(0), "yes", 4_800, view, "model")).toBeCloseTo(200)
    expect(edgeAt(ruleWith(), "yes", 5_000, view, "model")).toBeCloseTo(-175)
    expect(edgeAt(ruleWith(), "yes", null, view, "model")).toBeNull()
    expect(edgeAt(ruleWith(), "yes", 5_000, viewWith(), "model")).toBeNull()
  })

  it("buys what the money pays for, to the hundredth of a contract, fee included", () => {
    const buy = (size: Rule["size"], changes: Partial<MarketView> = {}) =>
      entrySize(ruleWith({ size }), "yes", 5_000, viewWith(changes)) / 100
    expect(buy({ kind: "contracts", contracts: 7 })).toBe(7)
    // 51.75¢ each.
    expect(buy({ kind: "dollars", dollars: 10 })).toBe(19.32)
    expect(buy({ kind: "dollars", dollars: 10.35 })).toBe(20)
    expect(buy({ kind: "dollars", dollars: 0.51 })).toBe(0.98)
    // A hundredth of a contract is the least that Kalshi takes.
    expect(buy({ kind: "dollars", dollars: 0.0052 })).toBe(0.01)
    expect(buy({ kind: "dollars", dollars: 0.0051 })).toBe(0)
    // Odds of 60% against a price of 51.75¢: 8.25 / 48.25 of $100, and half of that. $8.55 buys 16.52.
    const kelly = { kind: "kelly", fraction: 0.5, maxDollars: 100 } as const
    expect(buy(kelly, { blended: 0.6 })).toBe(16.52)
    expect(buy(kelly, { blended: 0.5175 })).toBe(0)
    expect(buy(kelly, { blended: 0.4 })).toBe(0)
    expect(buy(kelly)).toBe(0)
  })

  it("takes a Kelly stake from the bankroll and stops it at the cap", () => {
    const buy = (size: Rule["size"]) =>
      entrySize(ruleWith({ size }), "yes", 5_000, viewWith({ blended: 0.6 })) /
      100
    const kelly = { kind: "kelly", fraction: 0.5 } as const
    // Half of 8.25 / 48.25 of $100 is $8.55: 16.52 contracts at 51.75¢. $5 buys 9.66.
    expect(buy({ ...kelly, bankroll: 100, cap: null })).toBe(16.52)
    expect(buy({ ...kelly, bankroll: 100, cap: 20 })).toBe(16.52)
    expect(buy({ ...kelly, bankroll: 100, cap: 5 })).toBe(9.66)
    // What a rule from before calls its most was its bankroll, and still is.
    for (const maxDollars of [5, 20, 100, 777])
      expect(buy({ ...kelly, maxDollars })).toBe(
        buy({ ...kelly, bankroll: maxDollars, cap: null })
      )
    expect(buy({ ...kelly, maxDollars: 100 })).toBe(16.52)
  })

  it("asks for no more contracts than can be counted, however large the size is", () => {
    const view = viewWith({ blended: 0.6 })
    const buy = (size: Rule["size"]) =>
      entrySize(ruleWith({ size }), "yes", 10, view)
    const most = MOST_DOLLARS
    // At 0.1¢ these stakes would pay for hundreds of times as many.
    expect(buy({ kind: "dollars", dollars: most })).toBe(MOST_QTY)
    const all = { kind: "kelly", fraction: 900_719_925_474 } as const
    expect(buy({ ...all, bankroll: most, cap: null })).toBe(MOST_QTY)
    expect(buy({ ...all, maxDollars: most })).toBe(MOST_QTY)
    expect(buy({ kind: "contracts", contracts: most })).toBe(most * 100)
    // A large size below that is what its owner asked for.
    expect(buy({ kind: "contracts", contracts: 250_000 })).toBe(25_000_000)
  })

  it("buys exactly what a stake pays for, and never more than it", () => {
    for (const price of [150, 1_310, 5_000, 7_200, 9_740])
      for (const qty of [1, 16, 99, 100, 1_647, 123_456, 98_765_432]) {
        const rule = (dollars: number) =>
          ruleWith({ size: { kind: "dollars", dollars } })
        const view = viewWith({ ask: price })
        const each = entryCost(ruleWith(), price, view)
        const buys = (dollars: number): number =>
          entrySize(rule(dollars), "yes", price, view)
        expect(buys((each * qty) / 1_000_000)).toBe(qty)
        // A thousandth of a hundredth less does not pay for the last one.
        expect(buys((each * (qty - 0.001)) / 1_000_000)).toBe(qty - 1)
      }
  })

  it("sizes an order by the same odds that gave the signal", () => {
    const size = { kind: "kelly", fraction: 0.5, maxDollars: 100 } as const
    const contracts = (odds: "model" | "blended"): number => {
      const rule = ruleWith({ size, entry: { kind: "edge", minEdge: 1, odds } })
      const view = viewWith({ model: 0.6, blended: 0.5 })
      return entrySize(rule, "yes", 5_000, view) / 100
    }
    expect(contracts("model")).toBe(16.52)
    expect(contracts("blended")).toBe(0)
  })
})

describe("a size without the part of a contract", () => {
  it.each([
    [1_652, 1_600],
    [100, 100],
    [99, 0],
    [0, 0],
  ])("makes %i hundredths %i", (asked, whole) => {
    const size = inWholeContracts(() => asked)
    expect(size(ruleWith(), "yes", 5_000, viewWith())).toBe(whole)
  })

  it("starts from the size in the rule when nothing else sizes the order", () => {
    // A contract at 50 cents costs 51.75 cents with its fee, so 8.55 dollars buy 16.52.
    const rule = ruleWith({ size: { kind: "dollars", dollars: 8.55 } })
    expect(entrySize(rule, "yes", 5_000, viewWith())).toBe(1_652)
    const size = inWholeContracts(undefined)
    expect(size(rule, "yes", 5_000, viewWith())).toBe(1_600)
  })
})

describe("the price of a bid that waits", () => {
  it("is the best bid for that side, on the YES and on the NO side", () => {
    const view = viewWith({ bid: 4_700, ask: 5_000 })
    expect(waitingPrice("yes", view)).toBe(4_700)
    // NO is bid where YES is offered: 50 cents.
    expect(waitingPrice("no", view)).toBe(5_000)
    expect(waitingPrice("yes", view, 2)).toBe(4_900)
  })

  it("stays a step below the cheapest offer, so that it waits", () => {
    const tight = viewWith({ bid: 4_900, ask: 5_000 })
    expect(waitingPrice("yes", tight, 5)).toBe(4_900)
    // Above 90 cents a step is a tenth of a cent.
    const fine = viewWith({ bid: 9_500, ask: 9_520 })
    expect(waitingPrice("yes", fine)).toBe(9_500)
    expect(waitingPrice("yes", fine, 1)).toBe(9_510)
  })

  it("is nothing when nobody bids for that side", () => {
    expect(waitingPrice("yes", viewWith({ bid: null }))).toBeNull()
    expect(waitingPrice("no", viewWith({ ask: null }))).toBeNull()
  })
})

describe("the highest price that still has the edge", () => {
  /** Buys when our own odds beat the price by this many cents, between 2¢ and 98¢. */
  const edgeRule = (minEdge = 1, price = { min: 2, max: 98 }): Rule =>
    ruleWith({
      entry: { kind: "edge", minEdge, odds: "model" },
      order: { kind: "take", maxSlippage: 0, upTo: "edge" },
      filters: { price },
    })
  const limit = (
    model: number,
    side: "yes" | "no" = "yes",
    rule = edgeRule()
  ) => edgeLimit(rule, side, viewWith({ model }))

  it("is worked out from the odds, the fee at that price and the least edge", () => {
    // Worth 56¢. At 53¢ the fee is 1.7437¢: 54.7437¢ leaves 1.2563¢.
    // At 54¢ the fee is 1.7388¢: 55.7388¢ leaves 0.2612¢, which is too little.
    expect(limit(0.56)).toBe(5_300)
    // NO is worth 44¢. At 41¢ it costs 42.6933¢ with the fee, at 42¢ 43.7052¢.
    expect(limit(0.56, "no")).toBe(4_100)
    // With 3¢ to keep: 51¢ costs 52.7493¢, 52¢ costs 53.7472¢.
    expect(limit(0.56, "yes", edgeRule(3))).toBe(5_100)
  })

  it("lands on tenths of a cent below 10¢ and above 90¢", () => {
    // Worth 97¢. At 95.7¢ the fee is 0.2881¢: 95.9881¢ leaves just over 1¢.
    // At 95.8¢ the fee is 0.2817¢: 96.0817¢ leaves less than 1¢.
    expect(limit(0.97)).toBe(9_570)
    // Worth 8¢. At 6.5¢ the fee is 0.4254¢: 6.9254¢. At 6.6¢ it is 0.4315¢: 7.0315¢.
    expect(limit(0.08)).toBe(650)
    // Worth 93¢, so that whole cents end at 90¢ on the way down: 91.4¢ costs 91.9502¢, 91.5¢ costs 92.0444¢.
    expect(limit(0.93)).toBe(9_140)
    // The same from the other side: NO is worth 8¢ when YES is worth 92¢.
    expect(limit(0.92, "no")).toBe(650)
  })

  it("stays inside the prices that the rule may pay", () => {
    expect(limit(0.56, "yes", edgeRule(1, { min: 2, max: 52 }))).toBe(5_200)
    expect(limit(0.56, "yes", edgeRule(1, { min: 2, max: 53 }))).toBe(5_300)
    expect(limit(0.56, "yes", edgeRule(1, { min: 2, max: 54 }))).toBe(5_300)
    // Nothing from 54¢ up has the edge.
    expect(limit(0.56, "yes", edgeRule(1, { min: 54, max: 98 }))).toBeNull()
    expect(limit(0.56, "yes", edgeRule(1, { min: 53, max: 98 }))).toBe(5_300)
  })

  it("is the exact edge when there is no fee", () => {
    const free = market({ fees: { kind: "quadratic", multiplier: 0 } })
    const view = viewWith({ model: 0.5625, spec: free })
    expect(edgeLimit(edgeRule(), "yes", view)).toBe(5_500)
    expect(edgeLimit(edgeRule(2), "yes", view)).toBe(5_400)
  })

  it("is nothing without odds, and for a rule that does not go by an edge", () => {
    expect(edgeLimit(edgeRule(), "yes", viewWith())).toBeNull()
    expect(edgeLimit(edgeRule(), "yes", viewWith({ model: NaN }))).toBeNull()
    // The rule goes by our own odds, and only the combined ones are known.
    expect(edgeLimit(edgeRule(), "yes", viewWith({ blended: 0.9 }))).toBeNull()
    expect(edgeLimit(ruleWith(), "yes", viewWith({ model: 0.9 }))).toBeNull()
    // Worth 1.5¢: nothing from 2¢ up leaves a cent.
    expect(limit(0.015)).toBeNull()
  })

  it("has the edge itself, and the next price above it has not", () => {
    for (const minEdge of [0, 1, 2.5, 5]) {
      const rule = edgeRule(minEdge)
      const needed = priceFromCents(minEdge)
      for (let percent = 1; percent < 100; percent++) {
        const view = viewWith({ model: percent / 100 })
        for (const side of ["yes", "no"] as const) {
          const edge = (price: number | null) =>
            edgeAt(rule, side, price, view, "model") ?? -Infinity
          const highest = edgeLimit(rule, side, view)
          const above = onGrid(side, (highest ?? 199) + 1, "up", view)
          if (highest !== null) {
            expect(edge(highest)).toBeGreaterThanOrEqual(needed)
            expect(highest).toBeGreaterThanOrEqual(200)
            expect(highest).toBeLessThanOrEqual(9_800)
          }
          if (above !== null && above <= 9_800)
            expect(edge(above)).toBeLessThan(needed)
          // The Live tab shows the same price as the highest that the rule pays.
          expect(highestPrice(rule, side, view)).toBe(highest)
        }
      }
    }
  })
})
