/**
 * A version 2 of the rule that does not exist: it has one more field, and the field is
 * required. The tests of everything that reads a saved rule put it in the place of today's.
 */
import type { Rule } from "../rule"
import type { ParsedRule } from "../rules/schema"
import type { OldBody } from "./upgrade"

export const NEXT_VERSION = 2

/** The rule of version 2. */
export type NextRule = Rule & { patience: number }

/** The step from version 1. */
export const addPatience = (body: OldBody): OldBody => ({
  ...body,
  patience: 0,
})

/** `parseRule` of version 2, made from today's. A rule without the new field is refused. */
export const parseNextRule =
  (parseRule: (input: unknown) => ParsedRule) =>
  (input: unknown): ParsedRule => {
    if (typeof input !== "object" || input === null) return parseRule(input)
    const { patience, ...rest } = input as Record<string, unknown>
    if (typeof patience !== "number")
      return {
        ok: false,
        problems: [{ field: "patience", message: "Has to be a number." }],
      }
    const parsed = parseRule(rest)
    if (!parsed.ok) return parsed
    const rule: NextRule = { ...parsed.rule, patience }
    return { ok: true, rule }
  }
