/**
 * What the trades that are still open stand at, if they were sold right now: what somebody
 * bids for them, less what they cost and the fees so far. The fee of that sale is not in it.
 *
 * None of it is in `returnsOf`: a trade counts there once it has a result.
 */
import type { Quote } from "../market"
import type { Position } from "../orders"
import { cost, type Micros, opposite } from "../units"

export interface OpenProfit {
  /** Markets that something is held of. */
  trades: number
  /** Those that `pnl` leaves out: nobody trades them any more, or their price did not arrive. */
  unpriced: number
  /** Zero with nothing open. Null when there is no price for any of them. */
  pnl: Micros | null
}

type Prices = Pick<Quote, "bid" | "ask">

/** With nobody bidding a sale brings nothing. Whoever holds NO sells it to those who offer YES. */
const saleOf = (qty: number, { bid, ask }: Prices): Micros =>
  qty > 0 ? cost(bid ?? 0, qty) : ask === null ? 0 : cost(opposite(ask), -qty)

/** @param priceOf Null for a market that is closed or whose price is not known. */
export function openProfit(
  positions: readonly Position[],
  priceOf: (ticker: string) => Prices | null
): OpenProfit {
  const held = positions.filter(({ qty }) => qty !== 0)
  const priced = held.flatMap(({ ticker, qty, cost: paid, realized, fees }) => {
    const prices = priceOf(ticker)
    return prices ? [saleOf(qty, prices) - paid + realized - fees] : []
  })
  return {
    trades: held.length,
    unpriced: held.length - priced.length,
    pnl:
      held.length > 0 && priced.length === 0
        ? null
        : priced.reduce((sum, one) => sum + one, 0),
  }
}
