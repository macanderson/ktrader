import { describe, expect, it } from "vitest"

import type { Lookback, MarketView } from "../engine"
import type { Entry, Rule } from "../rule"
import { market, ruleWith, viewWith } from "../sim/testing"
import { DOLLAR } from "../units"
import { bestBid, bestOffer, onGrid } from "./side"
import { edgeAt, entryPrice, entrySignal, entrySize } from "./signal"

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

  it("buys as many whole contracts as the money allows, fee included", () => {
    const buy = (size: Rule["size"], changes: Partial<MarketView> = {}) =>
      entrySize(ruleWith({ size }), "yes", 5_000, viewWith(changes)) / 100
    expect(buy({ kind: "contracts", contracts: 7 })).toBe(7)
    // 51.75¢ each.
    expect(buy({ kind: "dollars", dollars: 10 })).toBe(19)
    expect(buy({ kind: "dollars", dollars: 10.35 })).toBe(20)
    expect(buy({ kind: "dollars", dollars: 0.51 })).toBe(0)
    // Odds of 60% against a price of 51.75¢: 8.25 / 48.25 of $100, and half of that. $8.55 buys 16.
    const kelly = { kind: "kelly", fraction: 0.5, maxDollars: 100 } as const
    expect(buy(kelly, { blended: 0.6 })).toBe(16)
    expect(buy(kelly, { blended: 0.5175 })).toBe(0)
    expect(buy(kelly, { blended: 0.4 })).toBe(0)
    expect(buy(kelly)).toBe(0)
  })

  it("takes a Kelly stake from the bankroll and stops it at the cap", () => {
    const buy = (size: Rule["size"]) =>
      entrySize(ruleWith({ size }), "yes", 5_000, viewWith({ blended: 0.6 })) /
      100
    const kelly = { kind: "kelly", fraction: 0.5 } as const
    // Half of 8.25 / 48.25 of $100 is $8.55: 16 contracts at 51.75¢. $5 buys 9.
    expect(buy({ ...kelly, bankroll: 100, cap: null })).toBe(16)
    expect(buy({ ...kelly, bankroll: 100, cap: 20 })).toBe(16)
    expect(buy({ ...kelly, bankroll: 100, cap: 5 })).toBe(9)
    // What a rule from before calls its most was its bankroll, and still is.
    for (const maxDollars of [5, 20, 100, 777])
      expect(buy({ ...kelly, maxDollars })).toBe(
        buy({ ...kelly, bankroll: maxDollars, cap: null })
      )
    expect(buy({ ...kelly, maxDollars: 100 })).toBe(16)
  })

  it("sizes an order by the same odds that gave the signal", () => {
    const size = { kind: "kelly", fraction: 0.5, maxDollars: 100 } as const
    const contracts = (odds: "model" | "blended"): number => {
      const rule = ruleWith({ size, entry: { kind: "edge", minEdge: 1, odds } })
      const view = viewWith({ model: 0.6, blended: 0.5 })
      return entrySize(rule, "yes", 5_000, view) / 100
    }
    expect(contracts("model")).toBe(16)
    expect(contracts("blended")).toBe(0)
  })
})
