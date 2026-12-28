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
 * `upgrade.ts`, a rounding in `canonical.ts` and an example in `frozen.json`.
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
  return roundBody({
    ...settings,
    schemaVersion: SCHEMA_VERSION,
    contractTypeId,
  })
}

/**
 * The rule that the engine trades for a bot with this size. The numbers are rounded
 * like in the hash, so two bodies with one hash always trade the same.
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
  const no = (field: string, message: string): ParsedBody => ({
    ok: false,
    problems: [{ field, message }],
  })
  if (typeof input !== "object" || input === null || Array.isArray(input))
    return no("", "This is not a strategy.")
  const { schemaVersion, contractTypeId, ...settings }: Record<string, unknown> =
    { ...input }
  if (schemaVersion !== SCHEMA_VERSION)
    return no("schemaVersion", `Has to be ${SCHEMA_VERSION}.`)
  if (!isSlug(contractTypeId))
    return no(
      "contractTypeId",
      "Has to be lowercase words with hyphens, 64 characters at most."
    )
  if (Object.hasOwn(settings, "size"))
    return no("size", "A strategy has no size. Each bot has its own.")
  // Checked as it will trade: rounding can bring two prices together.
  const parsed = parseRule({
    ...withoutVersion(roundBody({ ...settings, schemaVersion })),
    size: ANY_SIZE,
  })
  return parsed.ok
    ? { ok: true, body: toBody(parsed.rule, contractTypeId) }
    : parsed
}

const isSlug = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= 64 &&
  /^[a-z0-9]+(-[a-z0-9]+)*$/.test(value)
