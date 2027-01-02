/**
 * The growth a day of a bot between two moments, from what its runs made there: for what came
 * of a change, beside the growth that was expected of it.
 *
 * It knows the worth of the account at the first trade of each run only, and `growthOf` the
 * one before every result. That needs every line of the signal log, which is too much to read
 * for a list. Both agree as long as no money is paid in or taken out on the way.
 */
import type { Micros } from "../units"

const DAY = 24 * 60 * 60_000

/** One run between the two moments. */
export interface GrowthPart {
  /** What the trades that it opened in that time made, after fees. */
  pnl: Micros
  /** What the account was worth before the first of them. */
  worth: Micros
}

/** As a part of the account: 0.1 is 10% a day. Null for less than a day, and where an account was worth nothing. */
export function growthADay(
  parts: readonly GrowthPart[],
  ms: number
): number | null {
  if (ms < DAY || parts.some(({ worth }) => worth <= 0)) return null
  const grown = parts.reduce(
    (all, { pnl, worth }) => all * Math.max(0, 1 + pnl / worth),
    1
  )
  return grown ** (DAY / ms) - 1
}
