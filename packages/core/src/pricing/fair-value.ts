/**
 * ktrader's own odds for one contract: where the settlement average is expected
 * to land, how sure that is, and how much of that range pays YES.
 *
 * Price every contract that closes at the same time from the same forecast. The
 * odds of an hour then never contradict each other: its ranges add up to 100%. A
 * 15-minute contract has thinner tails, so at the same strike it can differ from
 * the hour by up to 1.7 points.
 */
import type { MarketSpec } from "../market"
import { studentCdf } from "../math/student"
import type { FairValue } from "../score"
import type { AverageForecast } from "./settlement"

/** What the odds of a contract depend on. */
export type Payoff = Pick<
  MarketSpec,
  "ticker" | "kind" | "closeTs" | "floorStrike" | "capStrike" | "floorInclusive"
>

/** Where a settlement average may land, in index dollars. */
export interface Distribution {
  mean: number
  /** One standard deviation. Zero means the average is known. */
  sd: number
}

/**
 * How fat the tails are, as degrees of freedom of Student's t: lower is fatter.
 * 8 is what the 15-minute study used. On the hourly strikes 4 and 5 did equally
 * well until the last 15 minutes, where 4 was slightly better. Both beat 8.
 */
const WINDOW_TAILS = 8
export const HOURLY_TAILS = 5

/** Nothing changes any more beyond this many standard deviations, and infinity does not survive JSON. */
const FARTHEST = 100

const toCents = (dollars: number): number => Math.round(dollars * 100)

/**
 * The results that pay YES, in whole cents because Kalshi rounds the average to
 * cents: from `from` up to, but not including, `to`. Null for a contract without
 * a strike. A cap always pays; the ticker parser has already seen to that.
 */
export function payingRange({
  kind,
  floorStrike,
  capStrike,
  floorInclusive,
}: Omit<Payoff, "ticker" | "closeTs">): { from: number; to: number } | null {
  if (kind === "other" || (floorStrike === null && capStrike === null))
    return null
  const from =
    floorStrike === null
      ? -Infinity
      : toCents(floorStrike) + (floorInclusive ? 0 : 1)
  const to = capStrike === null ? Infinity : toCents(capStrike) + 1
  return from < to ? { from, to } : null
}

/** Adding up 60 prices leaves an error far below this. The averages of prices in whole cents are 0.00017 dollars apart. */
const ROUNDING_ERROR = 1e-6

/** How far the expected average is above `price`, in standard deviations. */
export function deviationsAbove(
  price: number,
  { mean, sd }: Distribution
): number {
  if (price <= 0) return Infinity
  const distance = Math.log(mean / price) * mean
  if (sd > 0) return distance / sd
  return distance > -ROUNDING_ERROR ? Infinity : -Infinity
}

/** Half a cent below a price is where the average starts being rounded up to it. */
const roundsTo = (cents: number): number => (cents - 0.5) / 100

/** Odds that the average, rounded to cents, is `cents` or more. */
export const oddsFrom = (
  cents: number,
  average: Distribution,
  tails: number
): number => studentCdf(deviationsAbove(roundsTo(cents), average), tails)

/**
 * Kalshi has sent strikes that were 10,000 times too low, which would make YES
 * look certain. Real ones were between 0.5 and 1.5 times the price.
 */
const isPlausible = (strike: number | null, price: number): boolean =>
  strike === null || (strike > price / 4 && strike < price * 4)

/**
 * ktrader's odds of YES. Null when the contract has no strike yet or one that
 * cannot be right, is of a kind this model does not cover, or closes at another
 * time than the forecast.
 */
export function fairValue(
  spec: Payoff,
  forecast: AverageForecast
): FairValue | null {
  const pays = payingRange(spec)
  if (!pays || spec.closeTs !== forecast.closeTs) return null
  // A broken number must not come out as certainty.
  if (!(forecast.mean > 0 && forecast.sd >= 0)) return null
  if (!isPlausible(spec.floorStrike, forecast.mean)) return null
  if (!isPlausible(spec.capStrike, forecast.mean)) return null
  const tails = spec.kind === "updown" ? WINDOW_TAILS : HOURLY_TAILS
  const yes =
    oddsFrom(pays.from, forecast, tails) - oddsFrom(pays.to, forecast, tails)
  // For a range this is the distance to the nearer edge, below zero outside it.
  const z = Math.min(
    deviationsAbove(roundsTo(pays.from), forecast),
    -deviationsAbove(roundsTo(pays.to), forecast)
  )
  return {
    ticker: spec.ticker,
    ts: forecast.ts,
    ...(forecast.provenTs !== undefined && { provenTs: forecast.provenTs }),
    yes,
    expected: forecast.mean,
    sd: forecast.sd,
    z: Math.max(-FARTHEST, Math.min(FARTHEST, z)),
  }
}
