/**
 * The strategies of a setup (`BEST_SETUPS` of the catalog), each with the series that it
 * trades: the catalog names coins, and this finds their 15-minute contracts. The card
 * "Our best setup" starts a bot with them and the scores job tests them, so both take
 * them from here. Safe in the browser.
 */
import type { BotStatusDetails } from "@ktrader/core"
import type { PlanMarket } from "@ktrader/core/plan-legs"
import {
  type BestChoice,
  bestFor,
  setKey,
  type StrategySetup,
} from "@ktrader/core/strategy/catalog"

import { UPDOWN_SERIES } from "./coins"

/** One strategy of a setup, as a bot trades it. */
export interface SetupPart extends BestChoice {
  /** The symbol of its coin. */
  coin: string
  market: PlanMarket
}

/**
 * The strategies of a setup for the engine of this bot, and for the newest one with no
 * status. Null when that engine cannot trade one of them, or nobody follows its coin.
 */
export function partsOfSetup(
  { strategies }: Pick<StrategySetup, "strategies">,
  status: Pick<BotStatusDetails, "engine"> | null
): SetupPart[] | null {
  const parts: SetupPart[] = []
  for (const { versions, coin, share, grows } of strategies) {
    const best = bestFor(status, versions)
    const series = UPDOWN_SERIES.find(
      (one) => one.coin.id === coin && one.minutes === 15
    )?.series
    if (best === null || series === undefined) return null
    // A whole stake has nowhere to grow to.
    const market = { series, share, ...(grows && share < 1 && { grows }) }
    parts.push({ ...best, coin, market })
  }
  return parts
}

/** The name under which the test of a setup is kept (`setKey`). */
export const keyOfParts = (
  parts: readonly Pick<SetupPart, "version" | "market">[]
): string =>
  setKey(parts.map(({ version: { hash }, market }) => ({ hash, ...market })))

/**
 * Whether a setup is one strategy with a whole stake. The test of that strategy by itself
 * then says what the setup makes, and there is no test of a set.
 */
export const isOneStrategy = (
  parts: readonly Pick<SetupPart, "market">[]
): boolean => parts.length === 1 && parts[0]?.market.share === 1
