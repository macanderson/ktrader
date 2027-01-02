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
  | "ticker"
  | "kind"
  | "closeTs"
  | "floorStrike"
  | "capStrike"
  | "floorInclusive"
  | "decimals"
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
export const WINDOW_TAILS = 8
export const HOURLY_TAILS = 5

/**
 * Tails other than those of the contract's own kind. `"window"`: those of a 15-minute
 * contract, for an hourly one in the last quarter of its hour, when it asks the same
 * as the 15-minute contract that closes with it.
 *
 * A ladder rule needs them (`tailsOf` in `rules/ladder.ts`): the two studies that it comes
 * from (`s6_ladder98.py` and `ladder_long.py` in macanderson/ktrader-data) made the odds of
 * a strike with the tails of the window. With `HOURLY_TAILS` a strike that is nearly sure
 * looks less sure, so the rule would buy later and less often than it did there. A test of
 * such a rule on the past needs them too.
 */
export type Tails = "window"

/** Nothing changes any more beyond this many standard deviations, and infinity does not survive JSON. */
const FARTHEST = 100

/** How many results fit in a dollar: 100 for one that is rounded to whole cents. */
export const resultsPerDollar = ({
  decimals = 2,
}: Pick<MarketSpec, "decimals">): number => 10 ** decimals

/**
 * The results that pay YES, counted in the smallest step of a result, because Kalshi
 * rounds the average before it compares. For Bitcoin that is a cent. From `from` up to,
 * but not including, `to`. Null for a contract without a strike. A cap always pays; the
 * ticker parser has already seen to that.
 */
export function payingRange({
  kind,
  floorStrike,
  capStrike,
  floorInclusive,
  decimals,
}: Omit<Payoff, "ticker" | "closeTs">): { from: number; to: number } | null {
  const perDollar = resultsPerDollar({ decimals })
  const steps = (dollars: number): number => Math.round(dollars * perDollar)
  if (kind === "other" || (floorStrike === null && capStrike === null))
    return null
  const from =
    floorStrike === null
      ? -Infinity
      : steps(floorStrike) + (floorInclusive ? 0 : 1)
  const to = capStrike === null ? Infinity : steps(capStrike) + 1
  return from < to ? { from, to } : null
}

/**
 * As a share of the price. Adding up 60 prices leaves an error far below this, and the
 * averages of 60 prices are further apart, for Bitcoin and for a coin that costs a dollar.
 */
const ROUNDING_ERROR = 1e-11

/** How far the expected average is above `price`, in standard deviations. */
export function deviationsAbove(
  price: number,
  { mean, sd }: Distribution
): number {
  if (price <= 0) return Infinity
  const distance = Math.log(mean / price) * mean
  if (sd > 0) return distance / sd
  return distance > -ROUNDING_ERROR * mean ? Infinity : -Infinity
}

/** Half a step below a result is where the average starts being rounded up to it. */
const roundsTo = (result: number, perDollar: number): number =>
  (result - 0.5) / perDollar

/** Odds that the average, once it is rounded, is `result` or more. `perDollar` is that of `resultsPerDollar`. */
export const oddsFrom = (
  result: number,
  average: Distribution,
  tails: number,
  perDollar: number
): number =>
  studentCdf(deviationsAbove(roundsTo(result, perDollar), average), tails)

/**
 * Kalshi has sent strikes that were 10,000 times too low, which would make YES
 * look certain. Real ones were between 0.5 and 1.5 times the price.
 */
export const isPlausible = (strike: number | null, price: number): boolean =>
  strike === null || (strike > price / 4 && strike < price * 4)

/**
 * ktrader's odds of YES. Null when the contract has no strike yet or one that
 * cannot be right, is of a kind this model does not cover, or closes at another
 * time than the forecast.
 *
 * @param like Left out, the tails are those of the contract's own kind.
 */
export function fairValue(
  spec: Payoff,
  forecast: AverageForecast,
  like?: Tails
): FairValue | null {
  const pays = payingRange(spec)
  if (!pays || spec.closeTs !== forecast.closeTs) return null
  // A broken number must not come out as certainty.
  if (!(forecast.mean > 0 && forecast.sd >= 0)) return null
  if (!isPlausible(spec.floorStrike, forecast.mean)) return null
  if (!isPlausible(spec.capStrike, forecast.mean)) return null
  const tails =
    spec.kind === "updown" || like === "window" ? WINDOW_TAILS : HOURLY_TAILS
  const perDollar = resultsPerDollar(spec)
  const yes =
    oddsFrom(pays.from, forecast, tails, perDollar) -
    oddsFrom(pays.to, forecast, tails, perDollar)
  // For a range this is the distance to the nearer edge, below zero outside it.
  const z = Math.min(
    deviationsAbove(roundsTo(pays.from, perDollar), forecast),
    -deviationsAbove(roundsTo(pays.to, perDollar), forecast)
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
