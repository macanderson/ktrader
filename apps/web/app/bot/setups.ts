/**
 * The setups of the card "Our best setup" (`BEST_SETUPS` in the catalog) as plans of one
 * bot. The catalog names coins, and this finds their series. No markup.
 */
import {
  type BotPlan,
  type BotStatusDetails,
  knowsGrowth,
  knowsSets,
} from "@ktrader/core"
import { freeLegId, type PlanLeg, someGrow } from "@ktrader/core/plan-legs"
import {
  bestFor,
  type CatalogVersion,
  type StrategySetup,
} from "@ktrader/core/strategy/catalog"
import { UPDOWN_SERIES } from "@ktrader/kalshi/coins"

import { planOfLegs } from "./plan-set"

/** The ticker of a coin's 15-minute contracts. Undefined for a coin that is not followed. */
const seriesOf = (coin: string): string | undefined =>
  UPDOWN_SERIES.find((one) => one.coin.id === coin && one.minutes === 15)
    ?.series

export interface SetupPlan {
  /** The strategies, each named after its coin. The plan of one alone has no names. */
  legs: PlanLeg[]
  plan: BotPlan
  /** What a newer bot would trade in place of one of them. */
  better: CatalogVersion[]
}

/** The plan that a setup makes for a bot. Null when that bot cannot trade it. */
export function planOfSetup(
  { strategies }: Pick<StrategySetup, "strategies">,
  status: Pick<BotStatusDetails, "engine" | "sets" | "grows"> | null
): SetupPlan | null {
  const legs: PlanLeg[] = []
  const better: CatalogVersion[] = []
  for (const { versions, coin, share, grows } of strategies) {
    const best = bestFor(status, versions)
    const series = seriesOf(coin)
    if (best === null || series === undefined) return null
    const id = freeLegId(legs, coin)
    const market = { series, share, ...(grows && share < 1 && { grows }) }
    legs.push({ id, rule: best.version.rule, markets: [market] })
    if (best.better !== null) better.push(best.better)
  }
  const plan = planOfLegs(legs)
  const isTooOld =
    plan.kind === "set" &&
    (!knowsSets(status) || (someGrow(legs) && !knowsGrowth(status)))
  return isTooOld ? null : { legs, plan, better }
}
