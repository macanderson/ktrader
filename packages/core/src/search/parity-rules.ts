/**
 * The rules on which the search is held against the backtest (`parity.ts`). They differ in
 * their signal, side, price, time, filters, order, exit and number of buys, so that every
 * way through the engine is walked. Published strategies are among them where the search
 * can say them. None of these is a finding: most of them lose.
 */
import type { ExitPlan, Filters, Rule } from "../rule"
import { ABOVE_98, ABOVE_98_STOP_65 } from "../rules/above-98"

const HOLDS: ExitPlan = {
  target: null,
  stop: null,
  after: null,
  beforeClose: null,
  onReversal: false,
  targetStyle: "take",
}
const OPEN: Filters = {
  secondsLeft: { min: 60, max: 840 },
  price: { min: 1, max: 99 },
  maxSpread: 100,
  hours: null,
  skipNews: false,
}

const rule = (
  entry: Rule["entry"],
  filters: Partial<Filters> = {},
  rest: Partial<Omit<Rule, "entry" | "filters">> = {}
): Rule => ({
  version: 1,
  market: "updown",
  entry,
  filters: { ...OPEN, ...filters },
  order: { kind: "take", maxSlippage: 0 },
  exit: HOLDS,
  size: { kind: "contracts", contracts: 1 },
  maxEntries: 1,
  cooldown: 60,
  ...rest,
})

const nightly = (minEdge: number, maxEdge?: number): Rule["entry"] => ({
  kind: "edge",
  minEdge,
  ...(maxEdge !== undefined && { maxEdge }),
  odds: "model",
  numbers: "nightly",
})
const blended: Rule["entry"] = {
  kind: "edge",
  minEdge: 1,
  odds: "blended",
  numbers: "nightly",
}
const turns = (maxEntries: number): Partial<Rule> => ({
  every: 60,
  maxEntries,
})

export const PARITY_RULES: readonly { name: string; rule: Rule }[] = [
  { name: "above-98@1", rule: ABOVE_98 },
  // On bars of a minute a bid of 5 seconds never fills, so without it the trades are the same.
  {
    name: "above-98@3 without its first bid",
    rule: { ...ABOVE_98, exit: ABOVE_98_STOP_65.exit },
  },
  {
    name: "learned-odds@10 through the news",
    rule: rule(
      blended,
      {
        secondsLeft: { min: 120, max: 840 },
        price: { min: 70, max: 98 },
        maxSpread: 3,
      },
      turns(13)
    ),
  },
  {
    name: "nightly edge, a small one only",
    rule: rule(nightly(0.5, 1), { price: { min: 50, max: 97 } }),
  },
  {
    name: "nightly edge of 3 cents, every minute",
    rule: rule(nightly(3), {}, turns(14)),
  },
  {
    name: "fixed numbers, edge of 2 cents",
    rule: rule({ kind: "edge", minEdge: 2, odds: "model" }),
  },
  {
    name: "price move of a minute, follow",
    rule: rule({ kind: "price_move", move: 10, seconds: 60, stance: "follow" }),
  },
  {
    name: "price move of 3 minutes, fade",
    rule: rule({ kind: "price_move", move: 15, seconds: 180, stance: "fade" }),
  },
  {
    name: "price move, fade, sells up 5 or down 5",
    rule: rule(
      { kind: "price_move", move: 8, seconds: 60, stance: "fade" },
      { price: { min: 20, max: 80 }, secondsLeft: { min: 180, max: 780 } },
      { exit: { ...HOLDS, target: 5, stop: 5, after: 120, beforeClose: 60 } }
    ),
  },
  {
    name: "index move of a minute, follow",
    rule: rule({ kind: "bitcoin_move", bps: 5, seconds: 60, stance: "follow" }),
  },
  {
    name: "index move of 10 minutes, fade",
    rule: rule({ kind: "bitcoin_move", bps: 20, seconds: 600, stance: "fade" }),
  },
  {
    name: "index move, sells before the close",
    rule: rule(
      { kind: "bitcoin_move", bps: 8, seconds: 120, stance: "follow" },
      { secondsLeft: { min: 300, max: 840 } },
      { exit: { ...HOLDS, beforeClose: 120 } }
    ),
  },
  {
    name: "leader late, 70 to 90 cents",
    rule: rule(
      { kind: "leader", pick: "leader" },
      { secondsLeft: { min: 120, max: 300 }, price: { min: 70, max: 90 } }
    ),
  },
  {
    name: "leader with a stop of 10 cents",
    rule: rule(
      { kind: "leader", pick: "leader" },
      { price: { min: 80, max: 95 } },
      { exit: { ...HOLDS, stop: 10 } }
    ),
  },
  {
    name: "trailer, 20 to 30 cents",
    rule: rule(
      { kind: "leader", pick: "trailer" },
      { price: { min: 20, max: 30 }, maxSpread: 2 }
    ),
  },
  {
    name: "trailer, sells up 10",
    rule: rule(
      { kind: "leader", pick: "trailer" },
      { price: { min: 5, max: 15 } },
      { exit: { ...HOLDS, target: 10 } }
    ),
  },
  {
    name: "after a big window, fade",
    rule: rule({ kind: "last_window", sd: 1.5, stance: "fade" }),
  },
  {
    name: "after a big window, follow, 2 minutes",
    rule: rule(
      { kind: "last_window", sd: 1, stance: "follow" },
      { secondsLeft: { min: 180, max: 840 } },
      { exit: { ...HOLDS, after: 120 } }
    ),
  },
  {
    name: "always YES in the morning of New York",
    rule: rule({ kind: "always", side: "yes" }, { hours: { from: 8, to: 12 } }),
  },
  {
    name: "leader from the evening of New York to midnight",
    rule: rule(
      { kind: "leader", pick: "leader" },
      { price: { min: 60, max: 95 }, hours: { from: 20, to: 0 } }
    ),
  },
  {
    name: "always NO, five turns, 30 to 60 cents",
    rule: rule(
      { kind: "always", side: "no" },
      { price: { min: 30, max: 60 } },
      turns(5)
    ),
  },
  {
    name: "leader in turns, both sides in one market, stop line",
    rule: rule(
      { kind: "leader", pick: "leader" },
      { price: { min: 55, max: 97 } },
      { ...turns(6), exit: { ...HOLDS, stopLine: 40 } }
    ),
  },
  {
    name: "ten contracts, so that the fee is rounded elsewhere",
    rule: rule(
      { kind: "leader", pick: "leader" },
      { secondsLeft: { min: 60, max: 240 }, price: { min: 90, max: 99 } },
      { size: { kind: "contracts", contracts: 10 } }
    ),
  },
  {
    name: "an order that waits at the bid",
    rule: rule(
      { kind: "leader", pick: "leader" },
      { price: { min: 60, max: 90 }, secondsLeft: { min: 120, max: 840 } },
      {
        order: { kind: "wait", offset: 0, cancelAfter: 60, cancelOnMove: null },
      }
    ),
  },
  {
    name: "an order that waits at the bid and sells later",
    rule: rule(
      { kind: "price_move", move: 5, seconds: 60, stance: "fade" },
      { price: { min: 20, max: 80 }, secondsLeft: { min: 240, max: 840 } },
      {
        order: { kind: "wait", offset: 0, cancelAfter: 60, cancelOnMove: null },
        exit: { ...HOLDS, stop: 8, after: 180 },
      }
    ),
  },
]
