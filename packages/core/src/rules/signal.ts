/**
 * What a rule wants at one moment: which side, at what price and how much of it.
 * Whether it may act on that is up to the rule engine.
 */
import type { MarketView } from "../engine"
import { feePerContract } from "../fees"
import type { Side } from "../market"
import type { Rule, Stance } from "../rule"
import {
  CONTRACT,
  DOLLAR,
  MOST_QTY,
  PRICE_ONE,
  priceFromCents,
  qtyFromContracts,
} from "../units"
import type { Price, Qty } from "../units"
import { bestBid, bestOffer, onGrid, otherSide } from "./side"
import { kellyMoney } from "./size"

type Odds = "blended" | "model"

/**
 * The side the rule wants, going by its signal alone: its filters come on top.
 * Null when there is no signal or something it needs is unknown.
 */
export function entrySignal(
  rule: Rule,
  view: MarketView
): Side | "both" | null {
  const { entry } = rule
  const { bid, ask, past } = view
  const mid = bid === null || ask === null ? null : (bid + ask) / 2
  switch (entry.kind) {
    case "edge": {
      const edge = (side: Side): number =>
        edgeAt(rule, side, entryPrice(rule, side, view), view, entry.odds) ??
        -Infinity
      const yes = edge("yes")
      const no = edge("no")
      const best = Math.max(yes, no)
      // Asked this way round, a broken number is no signal.
      if (!(best >= priceFromCents(entry.minEdge))) return null
      if (best >= highestEdge(rule)) return null
      return yes >= no ? "yes" : "no"
    }
    case "price_move": {
      const then = past.mid(entry.seconds)
      return mid === null || then === null
        ? null
        : onMove(mid - then, priceFromCents(entry.move), entry.stance)
    }
    case "bitcoin_move": {
      const now = past.index(0)
      const then = past.index(entry.seconds)
      return now === null || then === null
        ? null
        : onMove(riseInBps(then, now), entry.bps, entry.stance)
    }
    case "leader":
      if (mid === null || mid === PRICE_ONE / 2) return null
      return mid > PRICE_ONE / 2 === (entry.pick === "leader") ? "yes" : "no"
    case "last_window":
      return view.lastWindowSd === null
        ? null
        : onMove(view.lastWindowSd, entry.sd, entry.stance)
    case "big_orders": {
      const net = past.bigNet(entry.seconds)
      // Trades that are not known are no signal, and not a quiet market either.
      return net === null
        ? null
        : onMove(net / DOLLAR, entry.dollars, entry.stance)
    }
    case "always":
      return entry.side
  }
}

/** The edge from which a rule leaves a side to others, in price units. Infinite for a rule without one. */
const highestEdge = ({ entry }: Rule): number =>
  entry.kind === "edge" && entry.maxEdge !== undefined
    ? priceFromCents(entry.maxEdge)
    : Infinity

/** Whether the rule has no signal only because the edge of the better side is too large for it. */
export function isEdgeTooLarge(rule: Rule, view: MarketView): boolean {
  const { entry } = rule
  if (entry.kind !== "edge") return false
  return (["yes", "no"] as const).some(
    (side) =>
      (edgeAt(rule, side, entryPrice(rule, side, view), view, entry.odds) ??
        -Infinity) >= highestEdge(rule)
  )
}

/**
 * Whether the signal now speaks for the side other than `side`. A highest edge says
 * what the rule buys and not what it believes, so it plays no part here: an edge on the
 * other side that is too large to buy turns the signal all the more.
 */
export function hasTurned(rule: Rule, side: Side, view: MarketView): boolean {
  const { entry } = rule
  const believes: Rule =
    entry.kind === "edge"
      ? { ...rule, entry: { ...entry, maxEdge: undefined } }
      : rule
  return entrySignal(believes, view) === otherSide(side)
}

/** After a rise: YES to follow it, NO to bet that it snaps back. */
function onMove(move: number, least: number, stance: Stance): Side | null {
  if (move === 0 || !(Math.abs(move) >= least)) return null
  return move > 0 === (stance === "follow") ? "yes" : "no"
}

/** In hundredths of a percent. */
export const riseInBps = (then: number, now: number): number =>
  (now / then - 1) * 10_000

/** What the rule would pay for `side` right now, given how it orders. */
export function entryPrice(
  { order }: Rule,
  side: Side,
  view: MarketView
): Price | null {
  return order.kind === "take"
    ? bestOffer(side, view)
    : waitingPrice(side, view, order.offset)
}

/**
 * A price for an order of `side` that waits: `offset` cents better than the best
 * bid, and at least one step below the cheapest offer, so that it waits instead
 * of trading. Null when nobody bids for that side.
 */
export function waitingPrice(
  side: Side,
  view: MarketView,
  offset = 0
): Price | null {
  const bid = bestBid(side, view)
  if (bid === null) return null
  const highest = (bestOffer(side, view) ?? PRICE_ONE) - 1
  const wanted = bid + priceFromCents(offset)
  return onGrid(side, Math.min(wanted, highest), "down", view)
}

/**
 * The highest price of `side` that the market takes below the cheapest offer, whatever
 * others bid. Null when nobody offers, and when the offer is the lowest price there is.
 */
export function priceBelowOffer(side: Side, view: MarketView): Price | null {
  const offer = bestOffer(side, view)
  return offer === null ? null : onGrid(side, offer - 1, "down", view)
}

/** Odds minus price and fee, in price units. Null when either is unknown. */
export function edgeAt(
  { order }: Rule,
  side: Side,
  price: Price | null,
  view: MarketView,
  which: Odds
): number | null {
  const odds = oddsOf(side, view, which)
  return odds === null || price === null
    ? null
    : odds * PRICE_ONE - price - entryFee(order, price, view)
}

function oddsOf(side: Side, view: MarketView, which: Odds): number | null {
  const yes = view[which]
  return yes === null || side === "yes" ? yes : 1 - yes
}

/**
 * By the model that the rule's stake goes by. Null without a number from that very model,
 * and for one that is no probability.
 */
export function stakeOddsOf(
  { stakeModelVersion }: Pick<Rule, "stakeModelVersion">,
  side: Side,
  { stakeOdds }: MarketView
): number | null {
  if (!stakeOdds || stakeOdds.modelVersion !== stakeModelVersion) return null
  const { odds } = stakeOdds
  if (!(odds >= 0 && odds <= 1)) return null
  return side === "yes" ? odds : 1 - odds
}

/** A view with made-up stake odds, by which nothing is traded. */
type ProbeView = MarketView & { readonly isStakeProbe?: true }

/** Whether `view` only asks what a stake would be. A sizer that keeps what it is asked keeps none of it. */
export const isStakeProbe = (view: MarketView): boolean =>
  (view as ProbeView).isStakeProbe === true

/** `view` with the stake's model sure that `side` wins, or that it loses. A probe (`isStakeProbe`). */
export const sureOfStake = (
  { stakeModelVersion = "" }: Pick<Rule, "stakeModelVersion">,
  side: Side,
  view: MarketView,
  wins: boolean
): ProbeView => ({
  ...view,
  isStakeProbe: true,
  stakeOdds: {
    modelVersion: stakeModelVersion,
    odds: (side === "yes") === wins ? 1 : 0,
  },
})

/**
 * Whether the size that `sizeOf` gives at `price` goes by the model of the rule's stake: a
 * Kelly stake, which is nothing when that model is sure to lose. A fixed stake is not.
 * Only says something where `sizeOf` gives a size by the odds of `view`.
 */
export const isSizedByStakeModel = (
  rule: Rule,
  side: Side,
  price: Price,
  view: MarketView,
  sizeOf: EntrySizer
): boolean =>
  rule.stakeModelVersion !== undefined &&
  !(sizeOf(rule, side, price, sureOfStake(rule, side, view, false)) > 0)

/** How much of the Kelly stake at the worst price paid a stake of one times Kelly may be: see `stakeLimit`. */
const LEAST_PER_COST = 0.8

/**
 * The highest price of `side` that an order with a Kelly stake by a model may pay, when its size
 * was worked out at `sizedAt`: where the Kelly share per cost of a contract is still at least 0.8
 * of that at `sizedAt`. An order fixes its contracts, which cost more at a higher price. Contracts
 * sized at f of Kelly then cost at most f / 0.8 of the Kelly stake at the worst price paid, so a
 * stake of 0.8 is never above full Kelly, unless the owner's smallest trade or the first hundredth
 * of a contract raised the size. Null when the share at `sizedAt` is nothing, as without
 * odds, or when the price filter allows no such price.
 */
export function stakeLimit(
  rule: Rule,
  side: Side,
  sizedAt: Price,
  view: MarketView
): Price | null {
  const odds = stakeOddsOf(rule, side, view)
  if (odds === null) return null
  const perCost = (price: Price): number =>
    kellyShare(rule, side, price, view) / entryCost(rule, price, view)
  const least = perCost(sizedAt) * LEAST_PER_COST
  if (!(least > 0)) return null
  const top = Math.min(
    Math.ceil(odds * PRICE_ONE),
    priceFromCents(rule.filters.price.max)
  )
  let price = onGrid(side, top, "down", view)
  while (price !== null && price > 0) {
    if (perCost(price) >= least) return price
    price = onGrid(side, price - 1, "down", view)
  }
  return null
}

/**
 * The highest price of `side` that still leaves the edge the rule needs after the
 * fee at that price, and that its price filter allows. Null when no price does, or
 * when the rule does not go by an edge.
 *
 * No price above the odds minus the needed edge can do, whatever the fee. From
 * there the search goes down the prices that the market takes, and the first one
 * that is good enough is the highest. `edgeAt` decides, as it does for the signal.
 */
export function edgeLimit(
  rule: Rule,
  side: Side,
  view: MarketView
): Price | null {
  const { entry, filters } = rule
  if (entry.kind !== "edge") return null
  const odds = oddsOf(side, view, entry.odds)
  if (odds === null) return null
  const needed = priceFromCents(entry.minEdge)
  const lowest = priceFromCents(filters.price.min)
  const free = Math.ceil(odds * PRICE_ONE - needed)
  let price = onGrid(
    side,
    Math.min(free, priceFromCents(filters.price.max)),
    "down",
    view
  )
  while (price !== null && price >= lowest) {
    const edge = edgeAt(rule, side, price, view, entry.odds)
    if (edge !== null && edge >= needed) return price
    price = onGrid(side, price - 1, "down", view)
  }
  return null
}

/**
 * The most that an order which buys at once may pay for `side` when `price` is on
 * offer, on that side's own scale: so many cents more than `price`, or up to the
 * edge, and never more than the price filter allows. Null for an order that waits,
 * and when the market takes no such price.
 */
export function takeLimit(
  rule: Rule,
  side: Side,
  price: Price,
  view: MarketView
): Price | null {
  const { order, filters } = rule
  if (order.kind !== "take") return null
  const worst =
    order.upTo === "edge"
      ? // What is offered now has the edge, so the limit is never below it.
        Math.max(price, edgeLimit(rule, side, view) ?? price)
      : Math.min(
          price + priceFromCents(order.maxSlippage),
          priceFromCents(filters.price.max)
        )
  return onGrid(side, worst, "down", view)
}

const entryFee = (
  order: Rule["order"],
  price: Price,
  { spec }: MarketView
): number =>
  feePerContract(price, spec.fees, order.kind === "take" ? "taker" : "maker")

/** What one contract costs with its fee, in price units. */
export const entryCost = (
  { order }: Rule,
  price: Price,
  view: MarketView
): number => price + entryFee(order, price, view)

/**
 * The share of the money that lets it grow fastest: the edge divided by what
 * can be won. Zero when the odds are not known or do not beat the price.
 */
export function kellyShare(
  rule: Rule,
  side: Side,
  price: Price,
  view: MarketView
): number {
  const { entry } = rule
  const each = entryCost(rule, price, view)
  const which = entry.kind === "edge" ? entry.odds : "blended"
  const odds =
    (rule.stakeModelVersion === undefined
      ? oddsOf(side, view, which)
      : stakeOddsOf(rule, side, view)) ?? 0
  return Math.max(0, (odds * PRICE_ONE - each) / (PRICE_ONE - each))
}

/** How much an entry buys, in hundredths of a contract. */
export type EntrySizer = (
  rule: Rule,
  side: Side,
  price: Price,
  view: MarketView
) => Qty

/**
 * The size that is written in the rule itself. A number of contracts is that number.
 * A stake in money buys as many hundredths of a contract as it pays for, the fee
 * included, because Kalshi takes orders down to one hundredth. So a small stake
 * buys a part of a contract, and nothing only when it does not pay for a hundredth.
 * A size has no limit but counting: it never asks for more than `MOST_QTY`.
 */
export const entrySize: EntrySizer = sizeInRule(
  // What a contract costs in price units is what a hundredth of it costs in millionths of a dollar.
  // A hair above, so that a stake that pays for exactly ten contracts does not buy 9.99.
  (dollars, each) =>
    Math.min(MOST_QTY, Math.floor(((dollars * DOLLAR) / each) * (1 + 1e-12)))
)

/**
 * The same in whole contracts, and nothing when the stake does not pay for one. It is
 * for a run that an older bot started, `SizeChoices` in `money.ts`, and the checksums
 * of that run's rule are made with it. So it never changes.
 */
export const wholeEntrySize: EntrySizer = sizeInRule(
  (dollars, each) =>
    Math.floor((dollars * DOLLAR) / (each * CONTRACT) + 1e-9) * CONTRACT
)

/** The same size without the part of a contract, for a market that takes whole ones only. Left out, it is the size in the rule. */
export const inWholeContracts =
  (sizeOf: EntrySizer | undefined): EntrySizer =>
  (rule, side, price, view) => {
    const qty = (sizeOf ?? entrySize)(rule, side, price, view)
    return qty - (qty % CONTRACT)
  }

/** @param buys What a stake in dollars buys at the price of one contract with its fee. */
function sizeInRule(buys: (dollars: number, each: number) => Qty): EntrySizer {
  return (rule, side, price, view) => {
    const { size } = rule
    if (size.kind === "contracts") return qtyFromContracts(size.contracts)
    const each = entryCost(rule, price, view)
    let dollars: number
    if (size.kind === "dollars") dollars = size.dollars
    else {
      const { bankroll, cap } = kellyMoney(size)
      const stake =
        kellyShare(rule, side, price, view) * size.fraction * bankroll
      dollars = cap === null ? stake : Math.min(stake, cap)
    }
    return buys(dollars, each)
  }
}
