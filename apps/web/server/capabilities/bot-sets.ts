/**
 * Several strategies for one bot, as a program names them: how such a request turns into what
 * the Bot page would send, and back. Reads only: `bot-runs.ts` carries a request out.
 */
import type { InputOf } from "@ktrader/capabilities/registry"
import type { BotPlan, BotStatusDetails, Rule } from "@ktrader/core"
import { knowsGrowth, knowsSets } from "@ktrader/core"
import type { PlanLeg, PlanMarket } from "@ktrader/core/plan-legs"
import { freeLegId, setProblem, someGrow } from "@ktrader/core/plan-legs"
import { numbersOf } from "@ktrader/core/pricing/nightly"
import { versionOf } from "@ktrader/core/strategy/catalog"
import { coinOfTicker, PACKAGE_SERIES } from "@ktrader/kalshi/coins"

import type { BotTools } from "../../app/api/bot/service"
import type { SetLeg } from "../../app/bot/plan-set"
import {
  legsFor,
  percentOf,
  planOfLegs,
  seriesFor,
  shareOf,
} from "../../app/bot/plan-set"
import { OLD_FOR_GROWTH, OLD_FOR_SETS } from "../../app/bot/plan-words"
import type { BotSide } from "../../app/bot/side"
import { isStrategyRef, ruleOf } from "../../app/strategies/names"
import type { Answer } from "../http"

import { no, yes } from "./handler"

export type Wanted = InputOf<"bot_assign_strategies">["strategies"]

/** What a program reads of a strategy's markets, in the words that it asks with. */
export const plainMarkets = (markets: readonly PlanMarket[]) =>
  markets.map(({ series, share, grows = false }) => ({
    series,
    sharePercent: percentOf(share),
    grows,
  }))

/** The strategies the way the Bot page sends them. One without a name gets one after its coin. */
function legsOfWanted(wanted: Wanted, held: BotPlan | null): SetLeg[] {
  const taken = wanted.flatMap(({ id }) => (id === null ? [] : [{ id }]))
  const kept = held?.kind === "set" ? held.legs : []
  return wanted.map(({ id, strategy, markets }) => {
    const name =
      id ??
      freeLegId(taken, coinOfTicker(markets[0]?.series ?? "")?.id ?? undefined)
    if (id === null) taken.push({ id: name })
    const before = kept.find((leg) => leg.id === name)?.markets ?? []
    return {
      id: name,
      strategy,
      markets: markets.map(({ series, sharePercent, grows }) => {
        // A share that was left as it is stays the very share that the plan holds.
        const was = before.find((one) => one.series === series)?.share
        const share =
          was !== undefined && percentOf(was) === sharePercent
            ? was
            : (shareOf(sharePercent) ?? 0)
        return { series, share, ...(grows && share < 1 && { grows }) }
      }),
    }
  })
}

/**
 * Series that a version may trade on paper beside those of `seriesFor`, by the id of the version.
 * Its edge there is not proven, so a bot with real money is refused. The pages do not offer them.
 */
const ON_PAPER: Readonly<Record<string, readonly string[]>> = {
  "above-98@2": ["KXDOGE15M"],
  "above-98@3": ["KXDOGE15M"],
  // Every window counts for the comparison of the paces, whether the rule earns there or not.
  "pace-test@1": ["KXDOGE15M"],
  "pace-test@2": ["KXDOGE15M"],
  "pace-test@3": ["KXDOGE15M"],
  "pace-test@4": ["KXDOGE15M"],
}

/** Why a rule cannot trade a series here: it is not offered (`seriesFor`), not open on paper, and not in the plan. */
function seriesProblem(
  rule: Rule,
  { id, markets }: PlanLeg,
  held: BotPlan | null,
  side: BotSide
): string | null {
  const before =
    held?.kind === "set"
      ? held.legs.find((leg) => leg.id === id)?.markets
      : undefined
  const fits = [
    ...seriesFor(rule.market),
    ...(side === "paper" ? (ON_PAPER[versionOf(rule)?.id ?? ""] ?? []) : []),
    // No saved day has the odds of a package, so there is no test that could offer these.
    ...(side === "paper" &&
    rule.market === "updown" &&
    numbersOf(rule) === "package"
      ? PACKAGE_SERIES.map(({ series }) => series)
      : []),
    ...(before ?? []).map(({ series }) => series),
  ]
  const wrong = markets.find(({ series }) => !fits.includes(series))
  return wrong === undefined
    ? null
    : `This strategy cannot trade the series ${wrong.series}. It can trade: ${fits.join(", ")}.`
}

/** What the request comes to: what to send, and the plan that the server makes of it. */
export async function planOfWanted(
  wanted: Wanted,
  held: BotPlan | null,
  side: BotSide,
  status: BotStatusDetails | null,
  tools: BotTools
): Promise<Answer<{ legs: SetLeg[]; plan: BotPlan }>> {
  const legs = legsOfWanted(wanted, held)
  const found = await legsFor(legs, held, (strategy) =>
    isStrategyRef(strategy) ? ruleOf(strategy, tools) : Promise.resolve(null)
  )
  if (found === null)
    return no(
      404,
      "no_such_strategy",
      "There is no strategy with one of these names."
    )
  const problem =
    setProblem(found) ??
    found
      .map((leg) => seriesProblem(leg.rule, leg, held, side))
      .find((one) => one !== null) ??
    null
  if (problem !== null) return no(409, "bad_plan", problem)
  const plan = planOfLegs(found)
  if (plan.kind === "set" && !knowsSets(status))
    return no(409, "old_bot", OLD_FOR_SETS)
  if (plan.kind === "set" && someGrow(plan.legs) && !knowsGrowth(status))
    return no(409, "old_bot", OLD_FOR_GROWTH)
  return yes({ legs, plan })
}
