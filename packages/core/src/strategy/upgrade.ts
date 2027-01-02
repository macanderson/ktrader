/**
 * Reads a body that was saved at any time, in the shape of today.
 *
 * What is stored never changes, and neither does its hash: `contentHash` works on the
 * body as it was written. Only the copy that this returns is in the new shape.
 */
import { z } from "zod"

import type { Rule } from "../rule"
import { parseRule } from "../rules/schema"
import type { ParsedRule } from "../rules/schema"
import { badBody, isRecord, SCHEMA_VERSION } from "./body"
import type { ParsedBody, StrategyBody } from "./body"
import type { AnyBody } from "./canonical"

/** A body at some schema version. Only the step that starts from that version knows its fields. */
export interface OldBody extends AnyBody {
  readonly [field: string]: unknown
}

/**
 * One step, from one schema version to the next. It gives back a new object and leaves
 * the old one alone. A field that is new gets the value with which every old body
 * trades exactly as before. The schema version is set by whoever runs the step.
 */
export type Upgrade = (body: OldBody) => Readonly<Record<string, unknown>>

/** The steps by the schema version they start from. A step that was in use never changes again. */
export const UPGRADES: Readonly<Record<number, Upgrade>> = {}

/** Runs the steps from the version of the body up to `to`. */
export function upgradeBody(
  body: OldBody,
  to: number,
  upgrades: Readonly<Record<number, Upgrade>>
): OldBody {
  let current = body
  for (let version = body.schemaVersion; version < to; version++) {
    const upgrade = upgrades[version]
    if (!upgrade)
      throw new Error(`Schema version ${version} has no step to the next one.`)
    current = { ...upgrade(current), schemaVersion: version + 1 }
  }
  return current
}

/**
 * A stored body in the shape of today.
 *
 * It checks that every field is there and of the right kind, but not today's bounds.
 * Those were checked by `parseBody` before the body was saved, and a bound that gets
 * tighter later must not stop a bot that trades an older version.
 */
export function readBody(stored: unknown): ParsedBody {
  if (!isRecord(stored)) return badBody("", "This is not a strategy.")
  const { schemaVersion } = stored
  if (
    typeof schemaVersion !== "number" ||
    !Number.isSafeInteger(schemaVersion) ||
    schemaVersion < 1
  )
    return badBody("schemaVersion", "Has to be a whole number from 1.")
  if (schemaVersion > SCHEMA_VERSION)
    return badBody(
      "schemaVersion",
      `This strategy was written by a newer ktrader. This one reads up to version ${SCHEMA_VERSION}.`
    )
  const body = upgradeBody(
    { ...stored, schemaVersion },
    SCHEMA_VERSION,
    UPGRADES
  )
  const checked = shape.safeParse(body)
  if (!checked.success)
    return {
      ok: false,
      problems: checked.error.issues.map(({ path, message }) => ({
        field: path.join("."),
        message,
      })),
    }
  // The shape has just been checked, and fields that it does not know are kept.
  return { ok: true, body: body as unknown as StrategyBody }
}

/**
 * The shape of a saved rule that does not name one. Rules were saved without a schema
 * version while there was only this one.
 */
const FIRST_VERSION: number = 1

/** What is in storage for a rule that `readRule` had to bring into the shape of today. */
const originals = new WeakMap<Rule, unknown>()

/**
 * A rule that was saved with its size, in the shape of today: the bot's plan and run,
 * the saved rules and the record of backtests. It takes the same steps as a body.
 *
 * Then it is checked like a new rule, bounds and unknown fields too. Nobody else looks
 * at a rule between the store and the bot, so what does not add up must stop here.
 *
 * A rule that has the shape of today already comes back as the object it was.
 */
export function readRule(stored: unknown): ParsedRule {
  if (!isRecord(stored)) return parseRule(stored)
  // Only a body names its contract type. The steps need one, so it gets a blank below.
  if (Object.hasOwn(stored, "contractTypeId"))
    return refused("contractTypeId", "A rule has no contract type.")
  const { size, schemaVersion = FIRST_VERSION, ...settings } = stored
  const read = readBody({ ...settings, schemaVersion, contractTypeId: "" })
  if (!read.ok) return read
  const {
    schemaVersion: _schemaVersion,
    contractTypeId: _contractTypeId,
    ...upgraded
  } = read.body
  const checked = parseRule({ ...upgraded, size })
  if (!checked.ok) return checked
  if (schemaVersion === SCHEMA_VERSION && !("schemaVersion" in stored))
    return { ok: true, rule: stored as unknown as Rule }
  originals.set(checked.rule, stored)
  return checked
}

const refused = (field: string, message: string): ParsedRule => ({
  ok: false,
  problems: [{ field, message }],
})

/**
 * What to save for a new rule: the rule, and its schema version once there is more
 * than the first. Without it, a later reader would take the rule for an old one.
 */
export const newRuleToStore = (rule: Rule): unknown =>
  SCHEMA_VERSION === FIRST_VERSION
    ? rule
    : { ...rule, schemaVersion: SCHEMA_VERSION }

/**
 * What to save for a rule in a document that is written again as a whole. A rule that
 * came out of `readRule` goes back exactly as it was stored, so the hash next to it
 * still names it. A copy with changes is a new rule.
 */
export const ruleToStore = (rule: Rule): unknown =>
  originals.get(rule) ?? newRuleToStore(rule)

const number = z.number()
const optional = number.nullable()
const stance = z.enum(["follow", "fade"])

/**
 * The fields of today and their kinds. Unknown fields pass: a version that needs a
 * newer engine says so in `minEngineVersion`.
 */
const shape = z.looseObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  contractTypeId: z.string(),
  version: z.literal(1),
  market: z.enum(["updown", "above", "range", "ladder"]),
  entry: z.discriminatedUnion("kind", [
    z.looseObject({
      kind: z.literal("edge"),
      minEdge: number,
      maxEdge: number.optional(),
      odds: z.enum(["blended", "model"]),
      numbers: z.enum(["nightly", "package", "variables"]).optional(),
      modelVersion: z.string().optional(),
      waitsForMinute: z.literal(true).optional(),
    }),
    z.looseObject({
      kind: z.literal("price_move"),
      move: number,
      seconds: number,
      stance,
    }),
    z.looseObject({
      kind: z.literal("bitcoin_move"),
      bps: number,
      seconds: number,
      stance,
    }),
    z.looseObject({
      kind: z.literal("leader"),
      pick: z.enum(["leader", "trailer"]),
    }),
    z.looseObject({ kind: z.literal("last_window"), sd: number, stance }),
    z.looseObject({
      kind: z.literal("big_orders"),
      dollars: number,
      seconds: number,
      stance,
    }),
    z.looseObject({
      kind: z.literal("always"),
      side: z.enum(["yes", "no", "both"]),
    }),
  ]),
  filters: z.looseObject({
    secondsLeft: z.looseObject({ min: number, max: number }),
    price: z.looseObject({ min: number, max: number }),
    maxSpread: number,
    hours: z.looseObject({ from: number, to: number }).nullable(),
    skipNews: z.boolean(),
  }),
  order: z.discriminatedUnion("kind", [
    z.looseObject({
      kind: z.literal("take"),
      maxSlippage: number,
      upTo: z.literal("edge").optional(),
      bidFirst: number.optional(),
      bidAt: z.literal("below_offer").optional(),
    }),
    z.looseObject({
      kind: z.literal("wait"),
      offset: number,
      cancelAfter: number,
      cancelOnMove: optional,
    }),
  ]),
  exit: z.looseObject({
    target: optional,
    stop: optional,
    after: optional,
    beforeClose: optional,
    onReversal: z.boolean(),
    targetStyle: z.enum(["wait", "take"]),
  }),
  maxEntries: number,
  cooldown: number,
  every: number.optional(),
  stakeModelVersion: z.string().optional(),
})
