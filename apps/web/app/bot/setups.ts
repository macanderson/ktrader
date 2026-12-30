/**
 * The setups of the card "Our best setup" (`BEST_SETUPS` in the catalog) as plans of one
 * bot. No markup.
 */
import {
  type BotPlan,
  type BotStatusDetails,
  knowsGrowth,
  knowsSets,
} from "@ktrader/core"
import { freeLegId, type PlanLeg, someGrow } from "@ktrader/core/plan-legs"
import type {
  CatalogVersion,
  StrategySetup,
} from "@ktrader/core/strategy/catalog"
import { keyOfParts, partsOfSetup } from "@ktrader/kalshi/setup-parts"

import { planOfLegs } from "./plan-set"

export interface SetupPlan {
  /** The strategies, each named after its coin. The plan of one alone has no names. */
  legs: PlanLeg[]
  plan: BotPlan
  /** What a newer bot would trade in place of one of them. */
  better: CatalogVersion[]
  /** The name under which its nightly test is kept. */
  key: string
}

/** The plan that a setup makes for a bot. Null when that bot cannot trade it. */
export function planOfSetup(
  setup: Pick<StrategySetup, "strategies">,
  status: Pick<BotStatusDetails, "engine" | "sets" | "grows"> | null
): SetupPlan | null {
  const parts = partsOfSetup(setup, status)
  if (parts === null) return null
  const legs: PlanLeg[] = []
  for (const { version, coin, market } of parts)
    legs.push({
      id: freeLegId(legs, coin),
      rule: version.rule,
      markets: [market],
    })
  const plan = planOfLegs(legs)
  const isTooOld =
    plan.kind === "set" &&
    (!knowsSets(status) || (someGrow(legs) && !knowsGrowth(status)))
  return isTooOld
    ? null
    : {
        legs,
        plan,
        better: parts.flatMap(({ better }) => better ?? []),
        key: keyOfParts(parts),
      }
}
