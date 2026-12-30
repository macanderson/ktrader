/**
 * Exact money arithmetic.
 *
 * Kalshi quotes prices with four decimals of a dollar and sizes with two
 * decimals of a contract. Held as integers in those units, a price times a size
 * is a whole number of micro-dollars, so cash never picks up rounding error.
 */

/** Price of one $1 contract, in 1/10,000 of a dollar: 1¢ = 100, $1 = 10,000. Always an integer. */
export type Price = number

/** Contracts, in 1/100 of a contract: one contract = 100. Always an integer. */
export type Qty = number

/** Cash, in 1/1,000,000 of a dollar. Always an integer. */
export type Micros = number

export const PRICE_ONE: Price = 10_000
export const CENT: Price = 100
export const CONTRACT: Qty = 100
export const DOLLAR: Micros = 1_000_000

/** The most whole dollars that can still be counted to the millionth. */
export const MOST_DOLLARS = Math.floor(Number.MAX_SAFE_INTEGER / DOLLAR)
/** The most contracts whose payout, a dollar each, can still be counted to the millionth. */
export const MOST_QTY: Qty = Math.floor(Number.MAX_SAFE_INTEGER / PRICE_ONE)
/** The largest sum in whole cents that can still be counted to the millionth: $9,007,199,254.74. */
export const MOST_CASH: Micros = MOST_QTY * PRICE_ONE

export const priceFromCents = (cents: number): Price => Math.round(cents * CENT)
export const priceToCents = (price: Price): number => price / CENT
export const priceToProbability = (price: Price): number => price / PRICE_ONE
export const qtyFromContracts = (contracts: number): Qty =>
  Math.round(contracts * CONTRACT)
export const qtyToContracts = (qty: Qty): number => qty / CONTRACT
export const microsFromDollars = (dollars: number): Micros =>
  Math.round(dollars * DOLLAR)
export const microsToDollars = (micros: Micros): number => micros / DOLLAR

/** What `qty` contracts cost at `price`. Exact: no rounding takes place. */
export const cost = (price: Price, qty: Qty): Micros => price * qty

/** The other side of the same contract: YES at 60¢ is NO at 40¢. */
export const opposite = (price: Price): Price => PRICE_ONE - price

/** Parses Kalshi's fixed-point strings ("0.4200", "-54.00") without going through a float. */
export function parseFixed(value: string, decimals: number): number {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value)
  if (!match)
    throw new Error(`not a fixed-point number: ${JSON.stringify(value)}`)
  const [, sign, whole = "0", fraction = ""] = match
  const kept = fraction.slice(0, decimals).padEnd(decimals, "0")
  if (/[1-9]/.test(fraction.slice(decimals)))
    throw new Error(`more than ${decimals} decimals: ${value}`)
  const units = Number(whole) * 10 ** decimals + Number(kept || "0")
  if (!Number.isSafeInteger(units)) throw new Error(`out of range: ${value}`)
  return sign === "-" && units !== 0 ? -units : units
}

export const parsePrice = (dollars: string): Price => parseFixed(dollars, 4)
export const parseQty = (contracts: string): Qty => parseFixed(contracts, 2)
export const formatPriceWire = (price: Price): string =>
  (price / PRICE_ONE).toFixed(4)
export const formatQtyWire = (qty: Qty): string => (qty / CONTRACT).toFixed(2)
