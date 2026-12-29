/**
 * What a strategy says, without how much money goes into it.
 *
 * Thousands of bots can follow one strategy, each with a size of its own. So the size
 * is no part of the body, and changing it makes no new strategy.
 */
import type { Rule, Sizing } from "../rule"
import { parseRule } from "../rules/schema"
import type { RuleProblem } from "../rules/schema"
import { roundBody } from "./canonical"

/**
 * The shape in which bodies are written today. It goes up by one when a field is
 * renamed, removed, required or read in a new way, together with a step in
 * `upgrade.ts`, a rounding in `canonical.ts` and an example in `frozen.ts`. Saved rules
 * go by the same number: `readRule` in `upgrade.ts`.
 */
export const SCHEMA_VERSION = 1

/** A `Rule` without its size, with the shape it is written in and what it trades. */
export type StrategyBody = Omit<Rule, "size"> & {
  schemaVersion: typeof SCHEMA_VERSION
  /** Lowercase words with hyphens, for example `btc-15m`. */
  contractTypeId: string
}

/** The body of a rule. Its size is left out: it can be kept as a suggestion. */
export function toBody(rule: Rule, contractTypeId: string): StrategyBody {
  const { size: _size, ...settings } = rule
  const body: StrategyBody = {
    ...settings,
    schemaVersion: SCHEMA_VERSION,
    contractTypeId,
  }
  return roundBody(body)
}

/**
 * The rule that the engine trades for a bot with this size. The numbers are rounded
 * like in the hash, so two bodies with one hash always trade the same.
 *
 * Not every size goes with every body: a strategy that buys in turns needs a fixed
 * number of contracts. So check the result with `parseRule` when a bot gets its size.
 */
export function toRule(body: StrategyBody, sizing: Sizing): Rule {
  const {
    schemaVersion: _schemaVersion,
    contractTypeId: _contractTypeId,
    ...settings
  } = roundBody(body)
  return { ...settings, size: sizing }
}

export type ParsedBody =
  { ok: true; body: StrategyBody } | { ok: false; problems: RuleProblem[] }

/** Only there because a rule cannot be checked without a size. */
const ANY_SIZE: Sizing = { kind: "contracts", contracts: 1 }

/**
 * Checks a body written in the shape of today, field by field and as a whole. Use it
 * before a body is saved. What was saved before is read with `readBody`.
 */
export function parseBody(input: unknown): ParsedBody {
  if (!isRecord(input)) return badBody("", "This is not a strategy.")
  const { schemaVersion, contractTypeId, ...settings } = input
  if (schemaVersion !== SCHEMA_VERSION)
    return badBody("schemaVersion", `Has to be ${SCHEMA_VERSION}.`)
  if (!isSlug(contractTypeId))
    return badBody(
      "contractTypeId",
      "Has to be lowercase words with hyphens, 64 characters at most."
    )
  if (Object.hasOwn(settings, "size"))
    return badBody("size", "A strategy has no size. Each bot has its own.")
  // Checked as it will trade: rounding can bring two prices together.
  const { schemaVersion: _schemaVersion, ...rounded } = roundBody({
    ...settings,
    schemaVersion: SCHEMA_VERSION,
  })
  const parsed = parseRule({ ...rounded, size: ANY_SIZE })
  return parsed.ok
    ? { ok: true, body: toBody(parsed.rule, contractTypeId) }
    : parsed
}

export const badBody = (field: string, message: string): ParsedBody => ({
  ok: false,
  problems: [{ field, message }],
})

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const isSlug = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= 64 &&
  /^[a-z0-9]+(-[a-z0-9]+)*$/.test(value)
