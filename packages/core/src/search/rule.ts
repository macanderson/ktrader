/**
 * A rule of the search as plain data: which conditions have to hold, which side that buys,
 * how the order goes out and how the trade ends. What is looked at and what is done are
 * two parts, so that the search can first ask whether the conditions say anything that the
 * price does not, and only then try ways to trade it.
 *
 * Two rules that always do the same have the same text, and so the same hash
 * (`searchHash`): conditions stand in one order, two on one value become the tighter one,
 * and a rule about NO is a rule about the side it buys (`looks.ts`).
 */
import { hashOf } from "../rules/hash"
import { variableOf } from "./variables"

/** What is done to a variable before it is compared. Times are minutes, and never reach back before the market opened. */
export type Transform =
  | { kind: "now" }
  /** What it is now, minus what it was so many minutes ago. */
  | { kind: "change"; minutes: number }
  /** What it is now, against its usual size in so many minutes before. */
  | { kind: "relative"; minutes: number }

/** A column: one value for each row. Conditions on one column differ only in where they cut it. */
export interface Feature {
  /** As in `SEARCH_VARIABLES`, with its version. */
  variable: string
  /** Zero for a variable without one. */
  lookback: number
  transform: Transform
}

export type Comparison = "at_least" | "above" | "at_most" | "below"

export interface Condition extends Feature {
  comparison: Comparison
  /** In the unit of the variable. */
  threshold: number
}

export type SearchOrder =
  /** Buys at what is offered. */
  | { kind: "take" }
  /**
   * Waits at the best bid for a minute. Bars say only that a trade went through a price, so
   * the search counts such a rule and never sends it on (`tiers.ts`).
   */
  | { kind: "wait" }

export interface SearchExit {
  /** Cents above and below what was paid, and the bid of the side in cents at which everything goes. */
  target: number | null
  stop: number | null
  stopLine: number | null
  /** Seconds after the order, and before the close. */
  after: number | null
  beforeClose: number | null
}

export interface SearchRule {
  form: 1
  /** All of them have to hold. In canonical order. */
  when: Condition[]
  order: SearchOrder
  /** All null: held to the result. */
  exit: SearchExit
  /** The most buys in one market, one a minute at most. */
  most: number
}

export const HOLD: SearchExit = {
  target: null,
  stop: null,
  stopLine: null,
  after: null,
  beforeClose: null,
}

export const isHold = (exit: SearchExit): boolean =>
  Object.values(exit).every((way) => way === null)

/** Buys once at what is offered and holds to the result: how the search first looks at a set of conditions. */
export const plainly = (when: readonly Condition[]): SearchRule => ({
  form: 1,
  when: [...when],
  order: { kind: "take" },
  exit: HOLD,
  most: 1,
})

const transformText = (transform: Transform): string =>
  transform.kind === "now" ? "now" : `${transform.kind}:${transform.minutes}`

/** One name for a column. */
export const featureKey = ({
  variable,
  lookback,
  transform,
}: Feature): string => `${variable}/${lookback}/${transformText(transform)}`

export const conditionKey = (one: Condition): string =>
  `${featureKey(one)}/${one.comparison}/${one.threshold}`

const isLower = ({ comparison }: Condition): boolean =>
  comparison === "at_least" || comparison === "above"

/** Whether `a` asks for more than `b`. Both cut the same column from the same end. */
function isTighter(a: Condition, b: Condition): boolean {
  if (a.threshold !== b.threshold)
    return isLower(a) ? a.threshold > b.threshold : a.threshold < b.threshold
  return a.comparison === "above" || a.comparison === "below"
}

/** The one way to write a rule down. Null when its conditions shut each other out. */
export function canonicalRule(rule: SearchRule): SearchRule | null {
  const kept = new Map<string, Condition>()
  for (const one of rule.when) {
    const key = `${featureKey(one)}/${isLower(one) ? "from" : "to"}`
    const other = kept.get(key)
    if (!other || isTighter(one, other)) kept.set(key, one)
  }
  for (const [key, from] of kept) {
    if (!key.endsWith("/from")) continue
    const to = kept.get(`${featureKey(from)}/to`)
    if (!to) continue
    const isOpen = from.comparison === "above" || to.comparison === "below"
    if (from.threshold > to.threshold) return null
    if (from.threshold === to.threshold && isOpen) return null
  }
  return {
    form: 1,
    when: [...kept.values()]
      .map(({ variable, lookback, transform, comparison, threshold }) => ({
        variable,
        lookback,
        transform,
        comparison,
        // Minus zero and zero cut at the same place.
        threshold: threshold + 0,
      }))
      .sort((a, b) => (conditionKey(a) < conditionKey(b) ? -1 : 1)),
    order: rule.order,
    exit: rule.exit,
    most: rule.most,
  }
}

/** The name of a rule in canonical form. */
export const searchHash = (rule: SearchRule): string => hashOf(rule)

/** Why this is no rule that the search can score, in plain words. Null when it is one. */
export function searchRuleProblem(
  rule: SearchRule,
  looks: number
): string | null {
  const { when, order, exit, most } = rule
  if (when.length === 0) return "A rule needs at least one condition."
  for (const { variable, lookback, threshold, transform } of when) {
    const { lookbacks, id } = variableOf(variable)
    if (lookbacks ? !lookbacks.includes(lookback) : lookback !== 0)
      return `${id} has no lookback of ${lookback} minutes.`
    if (!Number.isFinite(threshold)) return `${id} is compared with no number.`
    if (
      transform.kind !== "now" &&
      !(Number.isInteger(transform.minutes) && transform.minutes >= 1)
    )
      return `${id} is compared with a time that is no whole number of minutes.`
  }
  if (!(Number.isInteger(most) && most >= 1 && most <= looks))
    return `A rule buys 1 to ${looks} times in a market.`
  const onlyLine = isHold({ ...exit, stopLine: null })
  if (most > 1 && !onlyLine)
    return "A rule that buys more than once holds to the result, or sells at a stop line."
  if (most > 1 && order.kind === "wait")
    return "A rule whose orders wait buys once."
  return null
}

const COMPARED: Record<Comparison, string> = {
  at_least: "at least",
  above: "above",
  at_most: "at most",
  below: "below",
}

/** A condition in words, for the Lab and for the record of a round. */
export function conditionWords(one: Condition): string {
  const { words, unit } = variableOf(one.variable)
  const over = one.lookback > 0 ? ` in ${one.lookback} min` : ""
  const changed =
    one.transform.kind === "now"
      ? ""
      : one.transform.kind === "change"
        ? `, its change in ${one.transform.minutes} min`
        : `, against the usual of ${one.transform.minutes} min`
  const limit = Number(one.threshold.toPrecision(4))
  return `${words}${over}${changed}: ${COMPARED[one.comparison]} ${limit}${unit === "flag" ? "" : ` ${unit}`}`
}

export function searchRuleWords({
  when,
  order,
  exit,
  most,
}: SearchRule): string {
  const ways = [
    exit.target === null ? null : `up ${exit.target}¢`,
    exit.stop === null ? null : `down ${exit.stop}¢`,
    exit.stopLine === null ? null : `the bid at ${exit.stopLine}¢`,
    exit.after === null ? null : `after ${exit.after} s`,
    exit.beforeClose === null ? null : `${exit.beforeClose} s before the close`,
  ].filter((way) => way !== null)
  return [
    when.map(conditionWords).join("; "),
    order.kind === "take" ? "buys at the offer" : "waits at the bid",
    most === 1 ? "once" : `up to ${most} times`,
    ways.length === 0 ? "holds to the result" : `sells at ${ways.join(" or ")}`,
  ].join(" | ")
}
