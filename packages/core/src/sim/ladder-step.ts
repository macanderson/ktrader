/**
 * A ladder rule at work: one look at the strikes of an hour, and one order at most.
 *
 * A look picks one strike. From there on `stepRule` does what it does for any market,
 * with the memory of the hour in place of that of a contract. So there is no second
 * engine, and `maxEntries` counts the orders of the hour.
 *
 * The bot and a backtest give it the strikes that `nearestStrikes` names
 * (`rules/ladder.ts`), with odds that have the tails of `tailsOf`.
 */
import type { MarketView } from "../engine"
import type { Side } from "../market"
import type { Rule } from "../rule"
import { edgeAt, entryCost, entryPrice, entrySize } from "../rules/signal"
import type { EntrySizer } from "../rules/signal"
import { CONTRACT, priceFromCents } from "../units"
import { judgeTurn, sinceTurn, stepRule, whyKeptOut } from "./rule-engine"
import type { RuleState, RuleStep } from "./rule-engine"

/** Which strike a look is about does not depend on how much the order would buy. */
const ONE: EntrySizer = () => CONTRACT

/** One side of one strike. */
interface Candidate {
  view: MarketView
  /** 2: the rule buys it. 1: its price is in the range of the rule. 0: neither. */
  rank: 0 | 1 | 2
  /** What is left after the price and the fee, in price units. For a rule that lacks its odds: as if the side were sure to lose. */
  edge: number
}

/** The moment that a look is judged by: that of its turn, for a rule that buys in turns. */
const momentOf = ({ every }: Rule, { ts, spec }: MarketView): number =>
  every ? ts - sinceTurn(every * 1_000, spec.closeTs, ts) : ts

/** The side of one strike that the rule would buy now if there were no other strike. Null when it would buy none. */
function sideToBuy(rule: Rule, view: MarketView): Side | null {
  const { side, request } = judgeTurn(rule, view, momentOf(rule, view), ONE)
  return request === null ? null : side
}

function candidate(
  rule: Rule,
  side: Side,
  view: MarketView,
  isBought: boolean
): Candidate {
  const { entry, filters } = rule
  const price = entryPrice(rule, side, view)
  const odds = entry.kind === "edge" ? entry.odds : "blended"
  const isInRange =
    price !== null &&
    price >= priceFromCents(filters.price.min) &&
    price <= priceFromCents(filters.price.max)
  // Without its odds such a rule buys nothing. The cheapest strike that the filters let in leaves the most
  // room for an edge, so when no odds would make the rule buy this one (`whyUndecided`), none would for another.
  const isOpenToOdds =
    entry.kind === "edge" &&
    price !== null &&
    whyKeptOut(filters, view, momentOf(rule, view)) === null
  return {
    view,
    rank: isBought ? 2 : isInRange ? 1 : 0,
    edge:
      edgeAt(rule, side, price, view, odds) ??
      (isOpenToOdds ? -entryCost(rule, price, view) : -Infinity),
  }
}

/**
 * The strike that a look is about, as the rule engine sees it: of those that the rule
 * may buy the one with the most cents left after the fee. When two leave the same,
 * YES goes before NO, and then the lower strike.
 *
 * When it may buy none, it is the one that comes closest, for whoever tells why: a
 * price in the rule's range goes before one outside of it, and without odds the
 * cheapest goes first.
 *
 * The orders are those on all strikes, because an order on any of them is the hour's.
 * Null without a strike.
 *
 * @param views The strikes of one event at one moment, lowest strike first.
 */
export function bestStrike(
  rule: Rule,
  views: readonly MarketView[]
): MarketView | null {
  const judged = views.map((view) => ({ view, buys: sideToBuy(rule, view) }))
  const [first, ...others] = (["yes", "no"] as const).flatMap((side) =>
    judged.map(({ view, buys }) => candidate(rule, side, view, buys === side))
  )
  if (first === undefined) return null
  const { view } = others.reduce(
    (best, one) =>
      one.rank > best.rank || (one.rank === best.rank && one.edge > best.edge)
        ? one
        : best,
    first
  )
  return { ...view, orders: views.flatMap(({ orders }) => orders) }
}

export interface LadderStep extends RuleStep {
  /** The strike that the look was about. Null without one. */
  readonly view: MarketView | null
}

/**
 * `stepRule` for a ladder rule. Whoever runs it has to do the same, with `before` and
 * the new state kept for the hour (`marketKey`).
 *
 * @param views The strikes of one event at one moment, lowest strike first.
 */
export function stepLadder(
  rule: Rule,
  before: RuleState,
  views: readonly MarketView[],
  sizeOf: EntrySizer = entrySize,
  reactionMs = 0
): LadderStep {
  const view = bestStrike(rule, views)
  return view === null
    ? { view, state: before, intents: [] }
    : { view, ...stepRule(rule, before, view, sizeOf, reactionMs) }
}
