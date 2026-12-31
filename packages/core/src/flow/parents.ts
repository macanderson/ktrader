/**
 * Turns prints into orders.
 *
 * An order that trades against several waiting ones leaves several prints with
 * the same time and the same side, so those two put it back together. Times are
 * in milliseconds: two people who buy the same side in the same millisecond
 * count as one order. In a busy 15-minute market that is about one in twenty.
 */
import type { ParentOrder, TierThresholds } from "../flow"
import type { MarketKind, MarketSpec, Print, Side } from "../market"
import { CENT, cost, PRICE_ONE } from "../units"
import { tierOf } from "./tiers"

/** Price levels an order has to take out to count as a sweep. */
const SWEEP_LEVELS = 3
/** From here up the result is close to certain. The other end of the scale mirrors it. */
const NEAR_CERTAIN = 90 * CENT

export interface OrderChange {
  /** The order with every print known so far. */
  now: ParentOrder
  /** The same order as last reported. Null when it is new. */
  before: ParentOrder | null
  prints: readonly Print[]
}

export interface OrderGrouper {
  /**
   * Takes prints in any order and skips those it has seen. Returns the orders
   * that are new or have grown, oldest first.
   */
  add(prints: readonly Print[], limits: TierThresholds): OrderChange[]
}

interface Group {
  prints: [Print, ...Print[]]
  order: ParentOrder | null
}

/** What the grouper has to know of a market. */
export type GroupedMarket = Pick<MarketSpec, "ticker" | "kind" | "closeTs">

/** What a trade says about Bitcoin: buying NO on "above" is a bet on a fall. */
function directionOf(kind: MarketKind, taker: Side): ParentOrder["direction"] {
  if (kind === "range" || kind === "other") return 0
  return taker === "yes" ? 1 : -1
}

function toOrder(
  spec: GroupedMarket,
  prints: Group["prints"],
  limits: TierThresholds
): ParentOrder {
  const { id, ticker, ts, taker } = prints[0]
  const prices = new Set(prints.map((print) => print.price))
  const qty = prints.reduce((sum, print) => sum + print.qty, 0)
  const yesCost = prints.reduce((sum, p) => sum + cost(p.price, p.qty), 0)
  // Whoever buys NO pays the rest of each dollar.
  const paid = taker === "yes" ? yesCost : cost(PRICE_ONE, qty) - yesCost
  const effective = Math.min(paid, cost(PRICE_ONE, qty) - paid)
  return {
    id,
    ticker,
    ts,
    taker,
    qty,
    avgPrice: yesCost / qty,
    worstPrice: taker === "yes" ? Math.max(...prices) : Math.min(...prices),
    cost: paid,
    effective,
    tier: tierOf(effective, limits),
    prints: prints.length,
    levels: prices.size,
    sweep: prices.size >= SWEEP_LEVELS,
    tail: effective <= cost(PRICE_ONE - NEAR_CERTAIN, qty),
    direction: directionOf(spec.kind, taker),
    msToClose: Math.max(0, spec.closeTs - ts),
  }
}

const byId = (a: Print, b: Print): number =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0

/** Groups the prints of one market for as long as the market is followed. */
export function createOrderGrouper(spec: GroupedMarket): OrderGrouper {
  const seen = new Set<string>()
  const groups = new Map<string, Group>()
  return {
    add(prints, limits) {
      const touched = new Set<Group>()
      // The prints of one order share their time, so the smallest id counts as the first.
      // That gives an order the same id from the socket, oldest first, and from REST, newest first.
      for (const print of prints.toSorted(byId)) {
        // A block trade is agreed off the book: nobody crossed the spread.
        if (print.ticker !== spec.ticker || print.block || print.qty <= 0)
          continue
        if (seen.has(print.id)) continue
        seen.add(print.id)
        const instant = `${print.ts} ${print.taker}`
        const known = groups.get(instant)
        if (known) known.prints.push(print)
        const group: Group = known ?? { prints: [print], order: null }
        groups.set(instant, group)
        touched.add(group)
      }
      return Array.from(touched, (group) => {
        const before = group.order
        group.order = toOrder(spec, group.prints, limits)
        return { now: group.order, before, prints: group.prints }
      }).sort((a, b) => a.now.ts - b.now.ts)
    },
  }
}
