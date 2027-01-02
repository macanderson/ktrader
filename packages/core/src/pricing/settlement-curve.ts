/**
 * One distribution of the settlement value for each closing time. The 15-minute contract, every level of the hour and
 * every range that close together are read from the same curve, so they cannot contradict each other: YES and NO add up
 * to 1, a higher level is never likelier than a lower one, and ranges add up to 1. That holds to the last digit and not
 * only nearly, because every chance is a whole number of `GRAIN`s.
 *
 * `fairValue` cannot promise this across kinds: it gives a 15-minute contract other tails than the hour. It is what every
 * published strategy version uses, so it stays as it is. No version uses this curve yet. One that wants it says so as a
 * new version, and names its tails: which ones fit is a question of research and has no answer in here.
 */
import {
  isPlausible,
  oddsFrom,
  type Payoff,
  payingRange,
  resultsPerDollar,
} from "./fair-value"
import type { AverageForecast } from "./settlement"

/** Where one settlement average may land, and how fat the tails of that are. */
export interface SettlementCurve extends AverageForecast {
  /** Degrees of freedom of Student's t, above 2: lower is fatter. */
  tails: number
}

/** What both sides of one contract are worth. They add up to exactly 1. */
export interface Chances {
  yes: number
  no: number
}

/**
 * 2^-40, about one in a million million. A double holds every sum and difference of such steps up to 1 exactly, so adding
 * up ranges leaves no rounding error. A power of ten would.
 */
const GRAIN = 2 ** -40

/** Null for numbers that are broken: they must not come out as certainty. */
export function settlementCurve(
  forecast: AverageForecast,
  tails: number
): SettlementCurve | null {
  const { mean, sd } = forecast
  const isSound =
    mean > 0 && mean < Infinity && sd >= 0 && sd < Infinity && tails > 2
  return isSound ? { ...forecast, tails } : null
}

/**
 * The chances of one contract. Null for the contracts that `fairValue` gives no odds for: no strike yet or one that cannot
 * be right, another closing time, or a kind without a settlement average.
 */
export function chancesOf(
  curve: SettlementCurve,
  contract: Payoff
): Chances | null {
  const pays = payingRange(contract)
  if (!pays || contract.closeTs !== curve.closeTs) return null
  if (!isPlausible(contract.floorStrike, curve.mean)) return null
  if (!isPlausible(contract.capStrike, curve.mean)) return null
  const perDollar = resultsPerDollar(contract)
  // The chance of this result or a higher one. Every contract is a difference of two of these.
  const from = (result: number): number =>
    Math.round(oddsFrom(result, curve, curve.tails, perDollar) / GRAIN) * GRAIN
  const yes = from(pays.from) - from(pays.to)
  return { yes, no: 1 - yes }
}
