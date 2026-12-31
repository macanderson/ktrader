/**
 * Which strategy versions have a paper bot of their own. Every version gets one, so that
 * what its tests promise is held against trades on prices of the day. This only says what is
 * missing. Making a bot is an act of the owner or of an agent, and no timer does it.
 */
import type { BotPlan } from "../bot"
import { rulesOf } from "../plan-legs"
import { versionOf } from "../strategy/catalog"
import type { BotList } from "./list"

/** The version that a plan trades and nothing else, like `above-98@1`, on whichever contracts and at any size. Null for several, for a rule of the owner's own, and without a plan. */
export function onlyVersionOf(plan: BotPlan | null): string | null {
  if (plan === null) return null
  const ids = new Set(rulesOf(plan).map((rule) => versionOf(rule)?.id ?? null))
  const [only = null] = ids
  return ids.size === 1 ? only : null
}

/**
 * Those of `versions` that no paper bot is there for, in their order. One is there when a
 * paper bot in use trades that version alone, also while it is stopped. One that was put away
 * counts for good for the version that it traded alone last (`putAway` notes it), or else
 * for the one that it was made for: somebody ended it, so nobody makes it again.
 * One that did not get its strategy when it was made counts too, or each try would add one.
 *
 * @param plans By bot in use: what it was told to trade.
 */
export function versionsWithoutBot(
  versions: readonly string[],
  bots: BotList,
  plans: ReadonlyMap<string, BotPlan | null>
): string[] {
  const covered = new Set(
    bots
      .filter(({ side }) => side === "paper")
      .map(({ id, version, archivedTs }) => {
        const plan = plans.get(id) ?? null
        return archivedTs !== null || plan === null
          ? version
          : onlyVersionOf(plan)
      })
  )
  return versions.filter((version) => !covered.has(version))
}
