/**
 * Whether a rule that follows every change of the market (`Rule.pace`) may trade real money.
 *
 * Every bot can react to each change, and a bot on paper may do so at once. With real money it
 * waits for the side-by-side test: two paper bots with the same rule, one at each pace, on the
 * same windows (`records/paired.ts`). The owner asked for this order, and it is the one gate of
 * the code between the owner and a strategy (docs/adr, "A rule that follows every change").
 *
 * To open it for one rule, once its test has ended:
 *
 * 1. Record the result: `experiment_record_result` of the experiment that was registered before.
 * 2. When it met its bar, add a line to `PASSED` in a pull request of its own that names the
 *    experiment. The hash is `bodyHash` of the rule at the pace that passed, so another rule, or
 *    the same one with other numbers, stays closed.
 * 3. Once that version runs on the bot's server, choose the strategy for the bot like any other.
 *    Opening the gate moves no bot.
 *
 * The web app asks it before a bot with real money gets a rule or is started on one, and the bot
 * asks it again for itself: a command can be older than the app that reads it.
 */
import type { BotPlan } from "../bot"
import type { RunMode } from "../orders"
import { rulesOf } from "../plan-legs"
import type { Rule } from "../rule"
import { followsChanges } from "../rule"
import { bodyHash } from "./catalog"

export interface PassedPace {
  /** `bodyHash` of the rule that passed, at its new pace. */
  hash: string
  /** The experiment that says so, as `experiment_read` finds it. */
  experiment: string
}

/** Empty until the first test has passed. */
export const PASSED: readonly PassedPace[] = []

/** Why this rule may not trade real money yet, as one or two sentences. Null for every rule that may. */
export function paceProblem(
  rule: Rule,
  passed: readonly PassedPace[] = PASSED
): string | null {
  if (!followsChanges(rule)) return null
  const hash = bodyHash(rule)
  if (passed.some((one) => one.hash === hash)) return null
  return "This strategy decides at every change of the market, and that pace has not passed its test against the same strategy once a turn. Until then it trades on paper only. Choose the version that decides in its turns for real money."
}

/** The same for everything that a bot is told to trade. Only real money asks: paper and the demo exchange are where such a rule is tried. */
export function planPaceProblem(
  plan: BotPlan | null,
  mode: RunMode
): string | null {
  if (plan === null || mode !== "live") return null
  for (const rule of rulesOf(plan)) {
    const problem = paceProblem(rule)
    if (problem !== null) return problem
  }
  return null
}
