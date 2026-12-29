/** What one open position comes to: if it were sold now, if it wins and if it loses. */
import { tradeFee } from "../fees"
import type { FeeSchedule, Side } from "../market"
import type { Position } from "../orders"
import { bestBid } from "../rules/side"
import { PRICE_ONE } from "../units"
import type { Micros, Price, Qty } from "../units"

export interface HeldWorth {
  /** The side that has to win. */
  side: Side
  /** Never negative. */
  qty: Qty
  /** What one contract cost on average, before fees, in price units. Not always on a tick. */
  entry: number
  /** What a buyer of this side pays right now. Null when nobody buys. */
  exit: Price | null
  /** The profit on this market, after all fees, if everything were sold at `exit`. Null without a buyer. */
  ifSold: Micros | null
  /** The profit on this market, after fees, once the side has won. */
  ifWon: Micros
  /** The same once it has lost. */
  ifLost: Micros
}

/**
 * All three count what was already made or lost on this market. Selling at once
 * costs a fee, holding to the result does not. Null when nothing is held.
 */
export function heldWorth(
  { qty, cost, realized, fees }: Position,
  prices: { bid: Price | null; ask: Price | null },
  schedule: FeeSchedule
): HeldWorth | null {
  if (qty === 0) return null
  const side: Side = qty > 0 ? "yes" : "no"
  const held = Math.abs(qty)
  const booked = realized - fees - cost
  const exit = bestBid(side, prices)
  return {
    side,
    qty: held,
    entry: cost / held,
    exit,
    ifSold:
      exit === null
        ? null
        : booked + exit * held - tradeFee(exit, held, schedule, "taker"),
    ifWon: booked + PRICE_ONE * held,
    ifLost: booked,
  }
}
