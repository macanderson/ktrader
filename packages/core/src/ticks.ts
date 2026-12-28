/** Which prices a market accepts. The 15-minute contracts trade in tenths of a cent near 0 and 100¢ and in whole cents between. */
import type { PriceBand } from "./market"
import { PRICE_ONE } from "./units"
import type { Price } from "./units"

export const WHOLE_CENTS: PriceBand[] = [{ from: 100, to: 9_900, step: 100 }]
/** The 15-minute contracts. */
export const FINE_TAILS: PriceBand[] = [
  { from: 10, to: 1_000, step: 10 },
  { from: 1_000, to: 9_000, step: 100 },
  { from: 9_000, to: 9_990, step: 10 },
]

const inside = (price: number, band: PriceBand): boolean =>
  price >= band.from && price <= band.to

/**
 * Whether an order can be sent at this price. Some lists of valid prices start at 0
 * and end at $1. Those two are the ends of the scale: a contract cannot trade at either.
 */
export function isValidPrice(
  price: Price,
  bands: readonly PriceBand[]
): boolean {
  return (
    Number.isInteger(price) &&
    price > 0 &&
    price < PRICE_ONE &&
    bands.some(
      (band) => inside(price, band) && (price - band.from) % band.step === 0
    )
  )
}

/** The highest valid price at or below `price`. Null when there is none. */
export function snapDown(
  price: number,
  bands: readonly PriceBand[]
): Price | null {
  let best: Price | null = null
  for (const band of bands) {
    const top = Math.min(price, band.to, PRICE_ONE - 1)
    if (top < band.from) continue
    const steps = Math.floor((top - band.from) / band.step + 1e-9)
    const snapped = band.from + steps * band.step
    if (snapped > 0 && (best === null || snapped > best)) best = snapped
  }
  return best
}

/** The lowest valid price at or above `price`. Null when there is none. */
export function snapUp(
  price: number,
  bands: readonly PriceBand[]
): Price | null {
  let best: Price | null = null
  for (const band of bands) {
    const bottom = Math.max(price, band.from, 1)
    if (bottom > band.to) continue
    const steps = Math.ceil((bottom - band.from) / band.step - 1e-9)
    const snapped = band.from + steps * band.step
    const isValid = snapped <= band.to && snapped < PRICE_ONE
    if (isValid && (best === null || snapped < best)) best = snapped
  }
  return best
}

/** The next valid price above or below, skipping `price` itself. */
export const tickUp = (
  price: Price,
  bands: readonly PriceBand[]
): Price | null => snapUp(price + 1, bands)
export const tickDown = (
  price: Price,
  bands: readonly PriceBand[]
): Price | null => snapDown(price - 1, bands)

/** The same price ladder seen from the NO side. */
export const mirrorBands = (bands: readonly PriceBand[]): PriceBand[] =>
  bands
    .map(({ from, to, step }) => ({
      from: PRICE_ONE - to,
      to: PRICE_ONE - from,
      step,
    }))
    .reverse()
