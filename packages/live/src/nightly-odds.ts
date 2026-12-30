/**
 * Puts the odds of the nightly numbers beside the usual ones of past markets, as
 * `MarketBars.nightly`. Rules that ask for them (`entry.numbers`) are tested on those,
 * and everything else goes on with the usual ones.
 *
 * Whoever loads markets from Kalshi gets both at once (`createBarsLoader`). Days that
 * were saved before their coin had nights get theirs later (`jobs/nightly-days.ts`).
 */
import type { MarketBars } from "@ktrader/core"
import type { ModelNight, Numbers } from "@ktrader/core/pricing/nightly"
import { pastForecasts } from "@ktrader/core/pricing/past-forecasts"
import type { MinuteClose } from "@ktrader/core/pricing/volatility"

const DAY = 86_400_000

/** The midnight whose night holds just before `closeTs`. */
export const midnightBefore = (closeTs: number): number =>
  Math.floor((closeTs - 1) / DAY) * DAY

/** Whether each of these markets has the odds that these numbers give. The usual ones are always there. */
export const haveOddsOf = (
  markets: readonly MarketBars[],
  numbers: Numbers | undefined
): boolean =>
  numbers !== "nightly" || markets.every(({ nightly }) => nightly !== undefined)

/**
 * `minutes` and `nights` are those of the markets' coin, oldest first. The minutes
 * begin at least a day before the first market.
 *
 * A market that the nights do not cover from its open to its close stays as it is. An
 * older night would give it odds that go into datasets and lessons for good, although
 * the right night is only late.
 */
export function withNightlyOdds(
  markets: readonly MarketBars[],
  minutes: readonly MinuteClose[],
  nights: readonly ModelNight[]
): MarketBars[] {
  const first = nights[0]?.ts ?? Infinity
  const last = nights.at(-1)?.ts ?? -Infinity
  const covered = markets.filter(
    ({ openTs, closeTs }) => first < openTs && midnightBefore(closeTs) <= last
  )
  const said = pastForecasts(covered, minutes, nights)
  const nightlyOf = new Map(covered.map((market, i) => [market, said[i]]))
  return markets.map((market) => {
    const nightly = nightlyOf.get(market)
    return nightly ? { ...market, nightly } : market
  })
}
