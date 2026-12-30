/**
 * What the Bot page says about a plan of several strategies: the name of each
 * one, the coins it trades and each coin's share of the stake. No markup.
 */
import type { Rule } from "@ktrader/core"
import type { PlanLeg, PlanMarket } from "@ktrader/core/plan-legs"
import { versionName, versionOf } from "@ktrader/core/strategy/catalog"
import { coinOfTicker } from "@ktrader/kalshi/coins"

const OWN_RULE = "A rule of your own"

/** "Learned odds 2: every minute" for a version of the catalog. */
export function legName(rule: Rule): string {
  const version = versionOf(rule)
  return version ? versionName(version) : OWN_RULE
}

/** "Ethereum" for a series of a coin that is followed, and the series itself for any other. */
export const seriesName = (series: string): string =>
  coinOfTicker(series)?.name ?? series

/** "50%" for half the stake. One decimal at most, and none where it would be a zero. */
export const shareWords = (share: number): string =>
  `${Number((share * 100).toFixed(1))}%`

/** "Bitcoin, Ethereum, and Solana". */
const listed = (names: readonly string[]): string =>
  names.length < 3
    ? names.join(" and ")
    : `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`

/** "Bitcoin and Ethereum": where one strategy trades. */
export const coinsOf = (markets: readonly PlanMarket[]): string =>
  listed(markets.map(({ series }) => seriesName(series)))

/** One line for the whole plan: "Favourites 1: every minute on Bitcoin and Ethereum", or "3 strategies". */
export function setName(legs: readonly PlanLeg[]): string {
  const [only] = legs
  if (only === undefined) return "No strategy"
  if (legs.length > 1) return `${legs.length} strategies`
  return `${legName(only.rule)} on ${coinsOf(only.markets)}`
}
