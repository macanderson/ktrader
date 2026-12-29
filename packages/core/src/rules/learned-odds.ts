/**
 * The rules behind the strategies of the catalog (`strategy/catalog.ts`).
 *
 * `LEARNED_ODDS` and `EVERY_MINUTE` never change, not even in the order of their
 * fields: runs, tests and the test of January 2027 are named after what is in them.
 * Another rule is another version in the catalog.
 */
import type { Filters, Rule } from "../rule"

const FILTERS: Pick<Filters, "maxSpread" | "hours" | "skipNews"> = {
  maxSpread: 3,
  hours: null,
  skipNews: true,
}

/** Buys once a window, when the learned odds put a side at least 1 cent above its price after the fee. */
export const LEARNED_ODDS: Rule = {
  version: 1,
  market: "updown",
  entry: { kind: "edge", minEdge: 1, odds: "blended" },
  filters: {
    ...FILTERS,
    secondsLeft: { min: 120, max: 840 },
    price: { min: 2, max: 98 },
  },
  order: { kind: "take", maxSlippage: 0 },
  exit: {
    target: null,
    stop: null,
    after: null,
    beforeClose: null,
    onReversal: false,
    targetStyle: "take",
  },
  size: { kind: "contracts", contracts: 1 },
  maxEntries: 1,
  cooldown: 60,
}

/** The same in every minute that qualifies. With 14 to 2 minutes left there are 13 turns. */
export const EVERY_MINUTE: Rule = { ...LEARNED_ODDS, every: 60, maxEntries: 13 }

/** Bids for the likely side of an hourly price level and waits. */
export const PATIENT_FAVORITE: Rule = {
  version: 1,
  market: "above",
  entry: { kind: "leader", pick: "leader" },
  filters: {
    ...FILTERS,
    secondsLeft: { min: 300, max: 3_300 },
    price: { min: 65, max: 90 },
  },
  order: { kind: "wait", offset: 0, cancelAfter: 60, cancelOnMove: null },
  exit: {
    target: null,
    stop: null,
    after: null,
    beforeClose: null,
    onReversal: false,
    targetStyle: "wait",
  },
  size: { kind: "contracts", contracts: 1 },
  maxEntries: 1,
  cooldown: 60,
}
