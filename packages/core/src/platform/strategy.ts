/**
 * A strategy as a package: plain data that can be saved, sent and installed.
 *
 * A package never holds code. Its rule goes through the same rule engine as every other
 * rule, so an unknown package can trade badly but it cannot do anything else.
 */
import { z } from "zod"

import { ruleChecksum } from "../bot"
import { isId } from "../go-live/values"
import type { Rule } from "../rule"
import { parseRule } from "../rules/schema"

export interface StrategyPackage {
  /** The version of this file format. */
  format: 1
  /** Lowercase words with hyphens. One id for all versions, and no other strategy has it. */
  id: string
  /** Counts from 1. A published version never changes: a change is a new version. */
  version: number
  /** What a person reads. */
  name: string
  contractTypeId: string
  /** What the package claims. Whoever imports one has to check it against who sent it. */
  publisher: { kind: "ktrader" } | { kind: "account"; accountId: string }
  /** The model whose odds the rule was made for. */
  modelVersion: string
  rule: Rule
  /** `ruleChecksum(rule)`. */
  checksum: string
}

/** What a customer's bot trades. Both kinds count toward the same profit share. `accessFor` says what each one needs. */
export type BotStrategy =
  /** A strategy that the customer has bought, in one version. */
  | {
      kind: "strategy"
      contractTypeId: string
      strategyId: string
      version: number
    }
  /** A private rule that the customer has built. */
  | {
      kind: "rule"
      contractTypeId: string
      rule: Rule
      /** `ruleChecksum(rule)`. */
      checksum: string
    }

export type ParsedStrategy =
  { ok: true; strategy: StrategyPackage } | { ok: false; problem: string }

/** No colon, because `signalId` puts one after the strategy's id. */
const slug = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
const visible = z.string().refine(isId)

const manifest = z.strictObject({
  format: z.literal(1),
  id: slug,
  version: z.int().min(1),
  name: z
    .string()
    .max(80)
    .regex(/^\S(.*\S)?$/),
  contractTypeId: slug,
  publisher: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("ktrader") }),
    z.strictObject({ kind: z.literal("account"), accountId: visible }),
  ]),
  modelVersion: visible,
  // `parseRule` looks at it.
  rule: z.unknown(),
  checksum: z.string(),
})

const PROBLEMS: Readonly<Record<string, string>> = {
  format: "The package has a format that ktrader does not know.",
  id: "The id of the package has to be lowercase words with hyphens, 64 characters at most.",
  version: "The version of the package has to be a whole number from 1.",
  name: "The package needs a name of 80 characters at most, without spaces around it.",
  contractTypeId: "The package does not name a contract type.",
  publisher: "The package does not say who published it.",
  modelVersion: "The package does not name the model it was made for.",
  rule: "The rule of the package is missing or has the wrong shape.",
  checksum: "The package has no checksum.",
}

/** Checks a package wherever it came from, and gives back a copy with nothing but its known fields. */
export function parseStrategy(input: unknown): ParsedStrategy {
  const no = (problem: string): ParsedStrategy => ({ ok: false, problem })
  const parsed = manifest.safeParse(input)
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0])
    return no(PROBLEMS[field] ?? "This is not a strategy package.")
  }
  const checked = parseRule(parsed.data.rule)
  if (!checked.ok) {
    const [first] = checked.problems
    return no(
      first?.field
        ? `The rule of the package does not work at ${first.field}. ${first.message.replace(/\.?$/, ".")}`
        : "The rule of the package is missing or has the wrong shape."
    )
  }
  const { rule } = checked
  if (parsed.data.checksum !== ruleChecksum(rule))
    return no(
      "The checksum of the package does not fit its rule. The rule was changed, or this version of ktrader would trade it differently."
    )
  return { ok: true, strategy: { ...parsed.data, rule } }
}

/** What is wrong with a package, in one sentence. Null when it can be installed. */
export function strategyProblem(value: unknown): string | null {
  const parsed = parseStrategy(value)
  return parsed.ok ? null : parsed.problem
}
