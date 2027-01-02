/**
 * Names a plan as it stands, so that a change which was made for one plan never replaces
 * another ("No button undoes a change that its page has not seen" in `docs/bot.md`).
 *
 * The page names it and the server or the bot compares it, minutes later and in another
 * version of the code. So a plan keeps its name: a test holds some of them.
 */
import { type BotControl, type BotPlan, ruleChecksum } from "./bot"
import { legsKey } from "./plan-legs"

const rulesKey = (plan: BotPlan | null): string =>
  plan === null
    ? "none"
    : plan.kind === "set"
      ? `set-${legsKey(plan.legs)}`
      : `rule-${ruleChecksum(plan.rule)}`

/**
 * Names a plan as it stands. A command that was made for one plan carries it (`onPlan`), so
 * that it is refused once the bot has another plan. Null is a bot that was assigned nothing.
 * The paper run has a name of its own: any change ends it for good, so a page that saw its
 * rule assigned in the ordinary way does not know of it.
 */
export const planKey = (plan: BotPlan | null): string =>
  plan?.kind === "rule" && plan.counted
    ? `counted-${ruleChecksum(plan.rule)}`
    : rulesKey(plan)

/** Whether a bot with this plan trades what is wanted already, on the paper run or not. */
export const tradesAlready = (plan: BotPlan | null, wanted: BotPlan): boolean =>
  rulesKey(plan) === rulesKey(wanted)

/** Whether a change was made for another plan than the one that it would replace. */
export const isForAnother = (
  onPlan: string | undefined,
  { plan }: Pick<BotControl, "plan">
): boolean => onPlan !== undefined && planKey(plan) !== onPlan

/**
 * What to do with a change that puts `wanted` on duty and was made for `onPlan`:
 * - `assign`: the bot still has that plan, or the change names none and replaces any.
 * - `done`: the bot trades `wanted` by now. The same change was carried out before and its
 *   answer was lost, so a paper run that began since goes on.
 * - `refuse`: the bot has another plan, which nobody saw when the change was made.
 */
export const assignStep = (
  onPlan: string | undefined,
  control: Pick<BotControl, "plan">,
  wanted: BotPlan
): "assign" | "done" | "refuse" =>
  !isForAnother(onPlan, control)
    ? "assign"
    : tradesAlready(control.plan, wanted)
      ? "done"
      : "refuse"
