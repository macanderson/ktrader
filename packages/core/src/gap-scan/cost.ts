/**
 * What a group of contracts really costs: every leg at the prices and sizes on offer, with the
 * fee of each trade as `../fees` rounds it. The leg with the least on offer is the limit.
 */
import type { LiveBook } from "../flow/orderbook"
import { cashChange, feePerContract, tradeFee } from "../fees"
import type { BookLevel, FeeSchedule } from "../market"
import { CONTRACT, opposite, PRICE_ONE } from "../units"
import type { Micros, Price, Qty } from "../units"
import type { Side } from "./payout"

const flipped = (levels: readonly BookLevel[]): BookLevel[] =>
  levels.map(({ price, qty }) => ({ price: opposite(price), qty }))

/** What can be bought of one side, the cheapest first, at the prices of that side. NO is bought from those who bid for YES. */
export function offersOf(book: LiveBook, side: Side): BookLevel[] {
  const { bids, asks } = book.read()
  return side === "yes" ? asks : flipped(bids)
}

/** At what one side can be sold again, the best price first. */
export function bidsOf(book: LiveBook, side: Side): BookLevel[] {
  const { bids, asks } = book.read()
  return side === "yes" ? bids : flipped(asks)
}

/** The cheapest price of one side with what its fee adds, in price units. Null when nothing is on offer. */
export function topCost(
  book: LiveBook,
  side: Side,
  fees: FeeSchedule
): number | null {
  const top = book.top(side === "yes" ? "ask" : "bid")
  if (top === null) return null
  const price = side === "yes" ? top.price : opposite(top.price)
  return price + feePerContract(price, fees, "taker")
}

export interface Trade {
  qty: Qty
  /** Paid or received in all, fees included, as it changes the balance. Never below zero. */
  cash: Micros
  fees: Micros
  /** The worst price that was reached. Null when nothing was traded. */
  last: Price | null
}

const NOTHING: Trade = { qty: 0, cash: 0, fees: 0, last: null }

/** Trades up to `qty` level by level, no further than `limit`. Each level is a trade with a fee of its own. */
export function trade(
  levels: readonly BookLevel[],
  qty: Qty,
  fees: FeeSchedule,
  direction: "buy" | "sell",
  limit: Price | null = null
): Trade {
  let done = NOTHING
  for (const level of levels) {
    const part = Math.min(level.qty, qty - done.qty)
    const isTooFar =
      limit !== null &&
      (direction === "buy" ? level.price > limit : level.price < limit)
    if (part <= 0 || isTooFar) break
    const fee = tradeFee(level.price, part, fees, "taker")
    const change = cashChange(
      level.price,
      part,
      fee,
      direction === "buy" ? -1 : 1
    )
    done = {
      qty: done.qty + part,
      cash: done.cash + Math.abs(change),
      fees: done.fees + fee,
      last: level.price,
    }
  }
  return done
}

export interface CostLeg {
  offers: readonly BookLevel[]
  fees: FeeSchedule
}

export interface Priced {
  /** Of each leg. Whole contracts. */
  qty: Qty
  cost: Micros
  fees: Micros
  /** What the group pays at least, less `cost`. */
  profit: Micros
  /** The worst price of each leg, which an order for it has to allow. */
  limits: Price[]
}

/** What `qty` of each leg costs. Null when a leg has less than that on offer. */
function priced(
  legs: readonly CostLeg[],
  floor: number,
  qty: Qty
): Priced | null {
  const trades = legs.map(({ offers, fees }) => trade(offers, qty, fees, "buy"))
  const limits = trades.map(({ last }) => last)
  if (!limits.every((limit) => limit !== null)) return null
  if (trades.some((done) => done.qty < qty)) return null
  const cost = trades.reduce((sum, { cash }) => sum + cash, 0)
  return {
    qty,
    cost,
    fees: trades.reduce((sum, { fees }) => sum + fees, 0),
    profit: floor * PRICE_ONE * qty - cost,
    limits,
  }
}

const whole = (qty: number): Qty => Math.floor(qty / CONTRACT) * CONTRACT

/**
 * The number of each leg that leaves the most after all fees, for no more than `cash`. Null when
 * none leaves anything. `floor` is what one of each pays at least, in dollars.
 */
export function bestSize(
  legs: readonly CostLeg[],
  floor: number,
  cash: Micros = Infinity
): Priced | null {
  const at = legs.map(() => 0)
  const used = legs.map(() => 0)
  let qty = 0
  let best: Priced | null = null
  for (;;) {
    const tops = legs.map(({ offers }, i) => offers[at[i] ?? 0])
    if (!tops.every((top) => top !== undefined)) break
    const each = tops.reduce(
      (sum, { price }, i) =>
        sum +
        price +
        feePerContract(
          price,
          legs[i]?.fees ?? { kind: "quadratic", multiplier: 1 },
          "taker"
        ),
      0
    )
    if (each >= floor * PRICE_ONE) break
    const step = Math.min(...tops.map((top, i) => top.qty - (used[i] ?? 0)))
    qty += step
    for (const [i, top] of tops.entries()) {
      const now = (used[i] ?? 0) + step
      const isEmpty = now >= top.qty
      used[i] = isEmpty ? 0 : now
      if (isEmpty) at[i] = (at[i] ?? 0) + 1
    }
    let found = whole(qty) > 0 ? priced(legs, floor, whole(qty)) : null
    const isTooMuch = found !== null && found.cost > cash
    // The fees round up, so the share that the money allows can still be a contract too many.
    while (found !== null && found.cost > cash) {
      const fits = whole((found.qty * cash) / found.cost)
      found =
        fits > 0
          ? priced(legs, floor, Math.min(fits, found.qty - CONTRACT))
          : null
    }
    if (found !== null && found.profit > Math.max(0, best?.profit ?? 0))
      best = found
    if (isTooMuch) break
  }
  return best
}
