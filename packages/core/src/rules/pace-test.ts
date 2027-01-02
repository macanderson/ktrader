/**
 * The four rules of the side-by-side test of the pace (`Rule.pace`): two pairs, and in each
 * pair nothing but the pace differs. The slow one of each decides once a minute, as every rule
 * from before does. They are there to compare the two paces (`records/paired.ts`), and nobody
 * says that one of them earns.
 *
 * Each buys once in a window at most, so both of a pair put the same stake on a window that
 * both trade, and the faster one cannot win by buying more often.
 */
import type { Pace, Rule } from "../rule"
import { FAVORITES } from "./favorites"

/**
 * Orders and cancels a minute on one market. One purchase with a bid first takes four, and a
 * sale that has to be tried again takes one a second. The rule itself never needs more to buy.
 */
const PER_MINUTE = 20
const SLOW: Pace = { entries: "turn", exits: "turn", perMinute: PER_MINUTE }

const ENTRY: Rule = {
  ...FAVORITES,
  entry: { kind: "edge", minEdge: 1, odds: "blended", numbers: "nightly" },
  order: { kind: "take", maxSlippage: 0, upTo: "edge" },
  maxEntries: 1,
}

/** Pair 1: when to buy. Both hold to the result, so nothing else can differ. */
export const ENTRIES_BY_TURN: Rule = { ...ENTRY, pace: SLOW }
export const ENTRIES_BY_CHANGE: Rule = {
  ...ENTRY,
  pace: { ...SLOW, entries: "change" },
}

/**
 * Pair 2: when to get out. Both buy in the turns alone. There is a bid that waits for five
 * seconds, which can be taken back, and a line at which everything is sold. The line lies at
 * even odds: far enough from the prices that it buys at to be a change of mind of the market,
 * and near enough to be reached often, or the test would take months.
 */
const EXIT: Rule = {
  ...ENTRY,
  order: {
    ...ENTRY.order,
    kind: "take",
    maxSlippage: 0,
    bidFirst: 5,
    bidAt: "below_offer",
  },
  exit: { ...ENTRY.exit, stopLine: 50 },
}
export const EXITS_BY_TURN: Rule = { ...EXIT, pace: SLOW }
export const EXITS_BY_CHANGE: Rule = {
  ...EXIT,
  pace: { ...SLOW, exits: "change" },
}
