/**
 * How strong a result has to be after several tries.
 *
 * Whoever tests many rules on the same data finds one that looks good by luck
 * alone. One result may be wrong one time in twenty. So that the best of several
 * is wrong no more often than that, the one in twenty is shared out over all of
 * them, and each has to stand further from zero: 1.96 standard errors for one
 * try, 2.81 for ten, 3.29 for fifty.
 */
import type { BacktestStats, BacktestVerdict } from "./backtest"
import { errorsFor95 } from "./learning/margins"
import { normInv } from "./math/normal"
import { PRICE_ONE } from "./units"

/** How often a result that is worth nothing may pass, over all tries together. */
const CHANCE = 0.05

/**
 * How many standard errors the best of `tries` results has to be away from zero.
 * Throws when `tries` is not a whole number from one up: the run that asks counts
 * as a try itself.
 */
export function errorsForTries(tries: number): number {
  if (!Number.isInteger(tries) || tries < 1)
    throw new RangeError(
      "The number of tries has to be a whole number, and at least one."
    )
  return normInv(1 - CHANCE / (2 * tries))
}

/**
 * The standard error of what a rule made per contract, in price units. Null when
 * the result does not say: days differ from each other, and one day cannot show by
 * how much.
 */
export function standardError({
  days,
  net,
  t,
  margin,
}: BacktestStats): number | null {
  if (days < 2) return null
  if (t !== 0 && Number.isFinite(net / t)) return Math.abs(net / t)
  // An average of exactly zero has no t-value to divide by, but its margin still knows the error.
  return margin < PRICE_ONE ? margin / errorsFor95(days) : null
}

export interface TriesBar {
  /** Runs on this data so far, this one included. */
  tries: number
  /** Standard errors a result has to be above zero after that many. */
  errors: number
  /** The same per contract, in price units (100 = 1¢). Null when the standard error is not known. */
  margin: number | null
  /** Whether this result is that far above zero. Never with an unknown margin. */
  clears: boolean
}

/** What `tries` runs on the same data ask of this result. */
export function triesBar(stats: BacktestStats, tries: number): TriesBar {
  const errors = errorsForTries(tries)
  const error = standardError(stats)
  const margin = error === null ? null : errors * error
  return {
    tries,
    errors,
    margin,
    clears: margin !== null && stats.net >= margin,
  }
}

/** A result that does not clear the bar of its tries is not called promising. Nothing else changes. */
export const verdictAfterTries = (
  verdict: BacktestVerdict,
  { clears }: Pick<TriesBar, "clears">
): BacktestVerdict =>
  verdict === "promising" && !clears ? "could_be_luck" : verdict
