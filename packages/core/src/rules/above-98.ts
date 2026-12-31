/**
 * The favorites above 98¢ of the catalog (`strategy/catalog.ts`): ktrader's own
 * odds, on the side that already costs more than 98¢.
 *
 * A published rule never changes. Another rule is another version in the catalog.
 *
 * It does not wait for the minute (`entry.waitsForMinute`), and neither does the hourly
 * one in `ladder-above-98.ts`: a late order costs such a rule more than a late index.
 */
import type { Rule } from "../rule"

export const ABOVE_98: Rule = {
  version: 1,
  market: "updown",
  // The model's odds and not the blended ones: the blend with the price is cut off
  // before it gets this far from even. Only the numbers of each night.
  entry: { kind: "edge", minEdge: 0.25, odds: "model", numbers: "nightly" },
  filters: {
    // 14 looks with `every`, counted back from the close. A turn is judged by its
    // own time, so the look at 60 seconds left is inside.
    secondsLeft: { min: 60, max: 840 },
    // FAVORITES stops at 98.0, so the two never want the same price. At 99.8 the
    // fee leaves less than `minEdge`, so it never buys there.
    price: { min: 98.1, max: 99.8 },
    // No limit: a spread is never wider than a dollar.
    maxSpread: 100,
    hours: null,
    skipNews: false,
  },
  // Up to the edge: paying only the price seen misses a price that moved on the way.
  order: { kind: "take", maxSlippage: 0, upTo: "edge" },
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
  every: 60,
}

/**
 * The same with a bid that goes first, one price step below the offer. What it has not
 * bought after 5 seconds is bought at once, up to the edge that the turn saw.
 *
 * `maxEntries: 1` is one purchase here and not one try: a turn that bids first counts
 * once it has bought something (`RuleState.entries`). So a turn that bought nothing
 * leaves the next minute free to buy. A turn that bought a part is the one purchase.
 */
export const ABOVE_98_BID_FIRST: Rule = {
  ...ABOVE_98,
  order: {
    kind: "take",
    maxSlippage: 0,
    upTo: "edge",
    bidFirst: 5,
    bidAt: "below_offer",
  },
}

/**
 * `ABOVE_98_BID_FIRST` with a way out: once the bid for what it holds is at 65¢ or less,
 * it sells everything and buys nothing more in that window. 65¢ is the owner's number
 * (31 December 2026). A loss then takes about 4 in 10 of the stake in place of all of
 * it. The study behind it, with what it does not show, is `notes/edge/fast-exit` in
 * macanderson/ktrader-data.
 */
export const ABOVE_98_STOP_65: Rule = {
  ...ABOVE_98_BID_FIRST,
  exit: { ...ABOVE_98_BID_FIRST.exit, stopLine: 65 },
}
