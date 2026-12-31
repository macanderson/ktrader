/**
 * The strategies of a setup (`BEST_SETUPS` of the catalog), each with the series that it
 * trades: the catalog names coins, and this finds the contracts that the rule is for. The
 * card "Our best setup" starts a bot with them and the scores job tests them, so both take
 * them from here. Safe in the browser.
 */
import type { BotStatusDetails, Rule, RuleMarket } from "@ktrader/core"
import type { PlanMarket } from "@ktrader/core/plan-legs"
import {
  BEST_SETUPS,
  type BestChoice,
  bestFor,
  bodyHash,
  setKey,
  type StrategySetup,
} from "@ktrader/core/strategy/catalog"

import { BITCOIN, UPDOWN_SERIES } from "./coins"
import { DEFAULT_SERIES } from "./plan-series"

/** One strategy of a setup, as a bot trades it. */
export interface SetupPart extends BestChoice {
  /** The symbol of its coin. */
  coin: string
  market: PlanMarket
}

/**
 * The series of a coin that a rule for this kind of market trades: its 15-minute contracts,
 * or the hourly ones, which only Bitcoin has here. Undefined when nobody follows them.
 */
const seriesOf = (market: RuleMarket, coin: string): string | undefined => {
  if (market === "updown")
    return UPDOWN_SERIES.find(
      (one) => one.coin.id === coin && one.minutes === 15
    )?.series
  return coin === BITCOIN.id ? DEFAULT_SERIES[market] : undefined
}

/**
 * The strategies of a setup for the engine of this bot, and for the newest one with no
 * status. Null when that engine cannot trade one of them, or nobody follows its contracts.
 */
export function partsOfSetup(
  { strategies }: Pick<StrategySetup, "strategies">,
  status: Pick<BotStatusDetails, "engine"> | null
): SetupPart[] | null {
  const parts: SetupPart[] = []
  for (const { versions, coin, share, grows } of strategies) {
    const best = bestFor(status, versions)
    const series = best ? seriesOf(best.version.rule.market, coin) : undefined
    if (best === null || series === undefined) return null
    // A whole stake has nowhere to grow to.
    const market = { series, share, ...(grows && share < 1 && { grows }) }
    parts.push({ ...best, coin, market })
  }
  return parts
}

/**
 * Whether a strategy is among our best: a setup of `BEST_SETUPS` that this bot's engine
 * can trade has this very rule on this very series. The size of the rule does not count.
 * An agent gives the bot with real money nothing else (`our-best.ts` in the web app).
 */
export function isOurBest(
  rule: Rule,
  series: string,
  status: Pick<BotStatusDetails, "engine"> | null
): boolean {
  const hash = bodyHash(rule)
  return BEST_SETUPS.some((setup) =>
    partsOfSetup(setup, status)?.some(
      ({ version, market }) => version.hash === hash && market.series === series
    )
  )
}

/** The name under which the test of a setup is kept (`setKey`). */
export const keyOfParts = (
  parts: readonly Pick<SetupPart, "version" | "market">[]
): string =>
  setKey(parts.map(({ version: { hash }, market }) => ({ hash, ...market })))
