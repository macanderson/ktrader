/** What is different between two rules, part by part in the words of `describe.ts`. */
import type { Rule } from "../rule"
import { ruleInWords } from "./describe"

export interface RuleChange {
  /** The part of the rule, such as "Orders". */
  part: string
  /** Empty where the rule says nothing about it, such as one without a filter. */
  from: string
  to: string
}

/**
 * The size is left out: it is no part of a strategy. Empty for two rules that read the same,
 * such as two that buy once and differ in the pause between purchases.
 */
export function ruleChanges(before: Rule, after: Rule): RuleChange[] {
  const partsOf = (rule: Rule) =>
    new Map(
      ruleInWords(rule)
        .parts.filter(({ label }) => label !== "Size")
        .map(({ label, text }) => [label, text])
    )
  const [old, now] = [partsOf(before), partsOf(after)]
  return [...new Set([...old.keys(), ...now.keys()])].flatMap((part) => {
    const change = { part, from: old.get(part) ?? "", to: now.get(part) ?? "" }
    return change.from === change.to ? [] : [change]
  })
}
