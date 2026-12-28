/**
 * Picks the rule that may trade the next window.
 *
 * Only a rule whose edge is very likely real can be picked. Of those, the one goes
 * first that is expected to earn most at the size it has earned by then. That size
 * shrinks with the doubt about the edge (Baker and McHale, "Optimal Betting Under
 * Parameter Uncertainty", Decision Analysis, 2013).
 */
import type { Choice, Standing } from "../playbook"
import { outlook } from "./belief"
import type { Belief, BeliefSettings, Outlook } from "./belief"

export interface PlaybookSettings extends BeliefSettings {
  /** A rule may trade from this chance on that its edge is above zero. */
  trust: number
}

/** The part of the full size that is wise as long as the edge itself is uncertain. */
const shareOf = ({ edge, doubt }: Outlook): number =>
  edge > 0 ? edge ** 2 / (edge ** 2 + doubt ** 2) : 0

/** What a contract of full size is expected to earn at the size the rule may trade. */
const worth = (standing: Standing): number =>
  standing.edge > 0 ? standing.edge * shareOf(standing) : standing.edge

export function choose(
  beliefs: ReadonlyMap<string, Belief>,
  set: PlaybookSettings,
  ts: number,
  inputs: readonly number[]
): Choice {
  const standings = Array.from(beliefs, ([ruleId, belief]): Standing => ({
    ruleId,
    results: belief.results,
    ...outlook(belief, set, ts, inputs),
  })).sort((a, b) => worth(b) - worth(a))
  const best = standings.find(({ chance }) => chance >= set.trust)
  return {
    ruleId: best?.ruleId ?? null,
    share: best ? shareOf(best) : 0,
    standings,
  }
}
