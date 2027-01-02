/**
 * The size of an order that buys at once, held against the book: it never asks for
 * more than what is on offer at prices that the rule still buys at.
 *
 * The room that an order has above the price it saw is there for a price that has
 * moved on the way. It is not a way to buy size: a large order would walk up the
 * book and pay that room for most of its contracts.
 */
import type { MarketView } from "../engine"
import type { Book, Side } from "../market"
import type { Rule } from "../rule"
import type { Price, Qty } from "../units"
import { onYesScale } from "./side"
import {
  edgeLimit,
  entrySize,
  isSizedByStakeModel,
  stakeLimit,
  takeLimit,
} from "./signal"
import type { EntrySizer } from "./signal"

/**
 * The highest price of `side` at which the rule still buys when `price` is on
 * offer: the limit of its order, and for a rule that goes by an edge no more than
 * the highest price that still leaves that edge after the fee. `price` itself
 * always counts, because the rule has just judged it. Null for an order that waits.
 */
export function reachOf(
  rule: Rule,
  side: Side,
  price: Price,
  view: MarketView
): Price | null {
  const limit = takeLimit(rule, side, price, view)
  if (limit === null) return null
  const edge = edgeLimit(rule, side, view)
  return Math.max(price, edge === null ? limit : Math.min(limit, edge))
}

/** What a buyer of `side` finds in the book, best price first, in that side's own prices. */
const offersOf = ({ bids, asks }: Book, side: Side): [Price, Qty][] =>
  (side === "yes" ? asks : bids).map(({ price, qty }) => [
    onYesScale(side, price),
    qty,
  ])

/**
 * The most that an order which buys `side` at once may ask for: what the book
 * offers from `price` up to the rule's reach, to the hundredth of a contract.
 *
 * The book counts when its best price is the one that the rule saw, also with
 * nothing left there: a caller takes off what the orders ahead of this one buy and
 * keeps the level with a `qty` of 0. Without such a book the size that the quote
 * names at that price counts. Null when there is neither, and for an order that
 * waits: then nothing here holds the order back.
 */
export function mostFromBook(
  rule: Rule,
  side: Side,
  price: Price,
  view: MarketView,
  book: Book | null,
  ceiling: Price | null = null
): Qty | null {
  const own = reachOf(rule, side, price, view)
  if (own === null) return null
  const reach = ceiling === null ? own : Math.min(own, ceiling)
  const offers = book === null ? [] : offersOf(book, side)
  if (offers[0]?.[0] === price)
    return offers.reduce((sum, [at, qty]) => (at <= reach ? sum + qty : sum), 0)
  const atBest = side === "yes" ? view.askQty : view.bidQty
  return atBest > 0 ? atBest : null
}

/**
 * The same size as `sizeOf` gives, and never more than `mostFromBook` allows.
 * Without a sizer the size in the rule is the one that is wanted. A Kelly stake by a
 * model counts no offer above its limit (`stakeLimit`).
 */
export const withinBook =
  (sizeOf: EntrySizer | undefined, book: Book | null): EntrySizer =>
  (rule, side, price, view) => {
    const size = sizeOf ?? entrySize
    const wanted = size(rule, side, price, view)
    const ceiling = isSizedByStakeModel(rule, side, price, view, size)
      ? stakeLimit(rule, side, price, view)
      : null
    const most = mostFromBook(rule, side, price, view, book, ceiling)
    return most === null ? wanted : Math.min(wanted, most)
  }
