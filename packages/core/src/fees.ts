/**
 * What Kalshi charges per trade.
 *
 * The fee is 7% of price × (1 − price) per contract for an order that trades at
 * once, rounded up to a millionth of a dollar. An order that waits in the book
 * and is filled later pays nothing on most series, a quarter of that on some,
 * and half of it on parlays. Holding to the result costs nothing extra.
 *
 * Source: docs.kalshi.com/getting_started/fee_rounding, checked against its
 * worked example and against live series data.
 */
import type { FeeSchedule } from "./market"
import { MOST_QTY, PRICE_ONE } from "./units"
import type { Micros, Price, Qty } from "./units"

export type Liquidity = "taker" | "maker"

const MAKER_SHARE: Record<FeeSchedule["kind"], number> = {
  quadratic: 0,
  quadratic_with_maker_fees: 0.25,
  quadratic_with_combo_maker_fees: 0.5,
  // Kalshi publishes these per market. None of the markets we trade use it.
  flat: 0,
}

/** Direct members' balances move in steps of a hundredth of a cent. */
const BALANCE_STEP: Micros = 100

const share = (fees: FeeSchedule, liquidity: Liquidity): number =>
  fees.multiplier * (liquidity === "taker" ? 1 : MAKER_SHARE[fees.kind])

/** The fee per contract before rounding, in price units (100 = 1¢). For comparing edges, not for accounting. */
export function feePerContract(
  price: Price,
  fees: FeeSchedule,
  liquidity: Liquidity
): number {
  return (
    (0.07 * share(fees, liquidity) * price * (PRICE_ONE - price)) / PRICE_ONE
  )
}

/** The fee for one fill, rounded up the way Kalshi does. Exact up to `MOST_QTY`, and it throws above that. */
export function tradeFee(
  price: Price,
  qty: Qty,
  fees: FeeSchedule,
  liquidity: Liquidity
): Micros {
  if (!(qty <= MOST_QTY)) throw new Error("order too large to price exactly")
  // 0.07 × contracts × p × (1 − p) in millionths of a dollar. The product below is a whole number
  // for every schedule in use, so dividing last keeps the rounding exact.
  const scaled = 7 * share(fees, liquidity) * qty * price * (PRICE_ONE - price)
  if (Number.isSafeInteger(Math.round(scaled)))
    return Math.max(0, Math.ceil(scaled / 1_000_000 - 1e-9))
  // From some 500,000 contracts on, one product is too large to be exact. A million hundredths
  // of a contract need no division, so they are counted apart, and only the rest is rounded.
  const each = 7 * share(fees, liquidity) * price * (PRICE_ONE - price)
  const rest = qty % 1_000_000
  const even = each * ((qty - rest) / 1_000_000)
  const whole = Math.floor(even)
  return whole + Math.ceil(even - whole + (each * rest) / 1_000_000 - 1e-9)
}

/**
 * What one fill does to a cash balance: the money paid or received, the fee and
 * the last sliver lost to rounding. `direction` is -1 when paying, +1 when receiving.
 */
export function cashChange(
  price: Price,
  qty: Qty,
  fee: Micros,
  direction: 1 | -1
): Micros {
  return (
    Math.floor((direction * price * qty - fee) / BALANCE_STEP) * BALANCE_STEP
  )
}
