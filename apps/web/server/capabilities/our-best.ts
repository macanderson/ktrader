/** The guard of an agent with real money: only strategies of `BEST_SETUPS`. The other one is `callProblem` of core. */
import type { BotPlan, BotStatusDetails } from "@ktrader/core"
import { legsOf } from "@ktrader/core/plan-legs"
import { bodyHash } from "@ktrader/core/strategy/catalog"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"
import { isOurBest } from "@ktrader/kalshi/setup-parts"

import type { Answer } from "../http"

import { nameOf } from "./change-words"
import { no } from "./handler"

/** Every strategy of a plan on every series it trades, a name each. */
const tradedBy = (of: BotPlan | null) =>
  of === null
    ? []
    : legsOf(of, DEFAULT_SERIES).flatMap(({ rule, markets }) =>
        markets.map(({ series }) => ({
          rule,
          series,
          key: `${bodyHash(rule)} ${series}`,
        }))
      )

/**
 * Why an agent may not put this plan on a bot with real money. Null when each strategy
 * is one of our best, or is on that bot already, where a person may have put it. On paper
 * an agent tries whatever it likes: that is how the next best one is found.
 */
export function notOurBest(
  next: BotPlan,
  held: BotPlan | null,
  status: Pick<BotStatusDetails, "engine"> | null
): Answer<never> | null {
  const has = new Set(tradedBy(held).map(({ key }) => key))
  const other = tradedBy(next).find(
    ({ rule, series, key }) => !has.has(key) && !isOurBest(rule, series, status)
  )
  return other === undefined
    ? null
    : no(
        403,
        "not_our_best",
        `${nameOf(other.rule)} on ${other.series} is not one of our best strategies, so an agent cannot give it to a bot with real money. bot_status lists the best ones under bestSetups. On paper every strategy can run.`
      )
}
