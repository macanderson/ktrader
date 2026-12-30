/**
 * The same bet on sale in two markets.
 *
 * The 15-minute window that closes on the hour settles on the same average as
 * that hour's "above" levels. When its strike lies next to one of them, "up"
 * and "above" are almost the same bet, and one of the two is often cheaper.
 */
import type { ContractView, HourView, WindowView } from "./desk"
import { feePerContract } from "./fees"
import { impliedOdds, quoteAge } from "./market"
import type { MarketSpec, Side } from "./market"
import { normCdf, normInv } from "./math/normal"
import { coinOf, modelOf } from "./pricing/volatility-coins"
import { PRICE_ONE } from "./units"

/** Smaller savings vanish in the time it takes to click. */
const MIN_SAVING = 50
const MAX_AGE_MS = 5_000

export interface Twin {
  side: Side
  cheap: MarketSpec
  dear: MarketSpec
  /** Saved per contract after fees, allowing for the distance between the two strikes. In price units (100 = 1¢). */
  saves: number
}

export function findTwins(
  window: WindowView | null,
  hours: HourView[],
  now: number
): Twin[] {
  const strike = window?.spec.floorStrike ?? null
  const hour = hours.find((h) => h.closeTs === window?.spec.closeTs)
  if (!window || !hour || strike === null || !isLive(window, now)) return []

  const levels = hour.above
    .filter((level) => isLive(level, now))
    .sort((a, b) => gap(a, strike) - gap(b, strike))
  const [near, next] = levels
  // How close two strikes have to be is the coin's own number: 15 dollars for Bitcoin, far less for a coin that costs a dollar.
  const widest = modelOf(coinOf(window.spec))?.twinGap
  if (!near || !next || widest === undefined || gap(near, strike) > widest)
    return []

  // Read the ladder's own odds at the window's strike: the few dollars between the two are worth something.
  const here = odds(near)
  const there = odds(next)
  if (here === null || there === null || here === there) return []
  const step = (normInv(there) - normInv(here)) / (floor(next) - floor(near))
  const atStrike = normCdf(normInv(here) + step * (strike - floor(near)))

  return (["yes", "no"] as const).flatMap((side) => {
    const windowExtra = markup(window, side, atStrike)
    const levelExtra = markup(near, side, here)
    if (windowExtra === null || levelExtra === null) return []
    const saves = Math.abs(windowExtra - levelExtra)
    if (saves < MIN_SAVING) return []
    const [cheap, dear] =
      windowExtra < levelExtra ? [window, near] : [near, window]
    return [{ side, cheap: cheap.spec, dear: dear.spec, saves }]
  })
}

const floor = (view: ContractView): number =>
  view.spec.floorStrike ?? Number.NaN

const gap = (view: ContractView, strike: number): number =>
  Math.abs(floor(view) - strike)

function isLive({ spec, quote }: ContractView, now: number): boolean {
  return (
    spec.status === "open" &&
    quote !== null &&
    quoteAge(quote, now) <= MAX_AGE_MS
  )
}

/** The middle of the spread, unless it is so close to 0 or 1 that it says nothing about the next strike. */
function odds({ quote }: ContractView): number | null {
  const middle = quote && impliedOdds(quote)
  return middle === null || middle < 0.02 || middle > 0.98 ? null : middle
}

/** What a buyer pays above the odds, fee included. Null when nobody is selling that side. */
function markup(
  { quote, spec }: ContractView,
  side: Side,
  yes: number
): number | null {
  const price = side === "yes" ? quote?.ask : quote?.bid
  if (price === null || price === undefined) return null
  const paid = side === "yes" ? price : PRICE_ONE - price
  const worth = (side === "yes" ? yes : 1 - yes) * PRICE_ONE
  return paid + feePerContract(price, spec.fees, "taker") - worth
}
