/**
 * Reads a body that was saved at any time, in the shape of today.
 *
 * What is stored never changes, and neither does its hash: `contentHash` works on the
 * body as it was written. Only the copy that this returns is in the new shape.
 */
import { z } from "zod"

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
  market: z.enum(["updown", "above", "range"]),
  entry: z.discriminatedUnion("kind", [
    z.looseObject({
      kind: z.literal("edge"),
      minEdge: number,
      odds: z.enum(["blended", "model"]),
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
    z.looseObject({ kind: z.literal("take"), maxSlippage: number }),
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
})
