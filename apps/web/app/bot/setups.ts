/**
 * The setups of the Strategies page (`BEST_SETUPS` in the catalog) as plans of one
 * bot, and the command that gives it one. No markup.
 */
import {
  type BotPlan,
  type BotStatusDetails,
  knowsGrowth,
  knowsSets,
} from "@ktrader/core"
import { planKey } from "@ktrader/core/plan-key"
import { freeLegId, type PlanLeg, someGrow } from "@ktrader/core/plan-legs"
import {
  BEST_SETUPS,
  bodyHash,
  type CatalogVersion,
  type StrategySetup,
} from "@ktrader/core/strategy/catalog"
import { keyOfParts, partsOfSetup } from "@ktrader/kalshi/setup-parts"

import type { BotCommand } from "./api"
import { planOfLegs, strategyOf } from "./plan-set"
import type { BotSide } from "./side"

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

/**
 * The setups for a bot, without those that would give it a strategy that the owner
 * deleted (`gone`, by `bodyHash`). One that this bot cannot trade yet stays: `setupWords`
 * names it as what a newer bot trades.
 */
export const setupsWithout = (
  gone: readonly string[],
  status: Parameters<typeof planOfSetup>[1]
): StrategySetup[] =>
  BEST_SETUPS.filter(
    (setup) =>
      !planOfSetup(setup, status)?.legs.some(({ rule }) =>
        gone.includes(bodyHash(rule))
      )
  )

/**
 * What the button of a setup sends. The bot on paper starts over on the setup, whatever it
 * trades. The bot with real money gets the strategies alone: only its owner's own start,
 * settings, and limits say when and how much it trades. The server refuses them once the bot
 * has another plan than `held`.
 *
 * @param held The plan that the page read.
 */
export function commandOfSetup(
  { plan, legs }: Pick<SetupPlan, "plan" | "legs">,
  side: BotSide,
  held: BotPlan | null
): Extract<BotCommand, { kind: "start_over" | "assign" | "assign_set" }> {
  if (plan.kind === "rule") {
    const strategy = strategyOf(plan.rule)
    return side === "real"
      ? { kind: "assign", strategy, onPlan: planKey(held) }
      : { kind: "start_over", strategy }
  }
  const sent = legs.map(({ id, rule, markets }) => ({
    id,
    strategy: strategyOf(rule),
    markets,
  }))
  return side === "real"
    ? { kind: "assign_set", legs: sent, onPlan: planKey(held) }
    : { kind: "start_over", legs: sent }
}
