/**
 * A model over variables: a document, named by the hash of its content. `score.ts` beside it
 * turns one into odds, for the bot, the simulator and a study alike.
 *
 * What was saved is never read with other rules: another shape or another meaning is another
 * `schemaVersion` or another `form.kind`.
 */
import { z } from "zod"

import type { RuleProblem } from "../rules/schema"
import { sortedJson } from "../strategy/canonical"
import { sha256 } from "../strategy/sha256"
import { columnOf, createRegistry } from "../variables/registry"
import type { Registry, Variable } from "../variables/registry"
import type { VariableSettings } from "../variables/settings"

export const MODEL_SCHEMA_VERSION = 1

/** Which variables made the numbers: the form of `KeptRegistry` in packages/live. */
export interface ModelRegistry {
  /** `Registry.id` of these settings and columns. */
  id: string
  variables: VariableSettings
  columns: string[]
}

export interface ModelInput {
  column: string
  of: Variable["of"]
  part: "raw" | "value"
  center: number
  scale: number
  clip: number
  weight: number
}

/** One line on the log-odds. Another form is another member of this union. */
export type ModelForm = {
  kind: "line"
  intercept: number
  inputs: readonly ModelInput[]
}

export interface VariableModel {
  schemaVersion: typeof MODEL_SCHEMA_VERSION
  registry: ModelRegistry
  /** The series that it was fitted on. */
  asset: string
  /** What the inputs correct: a column of the registry in log-odds, or our own pricing model's odds. */
  base: { column: string } | { pricing: "fixed" | "nightly" }
  form: ModelForm
}

// The shapes below are held against these types, so that a field that is added fails here.
const number = z.number()
const name = z.string().min(1)
const numbers = z.array(number)
const stretches = z.array(z.tuple([number, number]))

const ages = {
  book: number,
  trades: number,
  index: number,
  facts: number.optional(),
  minutes: number.optional(),
} satisfies Record<keyof VariableSettings["ageSeconds"], z.ZodType>

const settings = {
  ageSeconds: z.strictObject(ages),
  spansSeconds: numbers,
  bigAbove: number,
  smallBelow: number,
  pastDays: number,
  pastAgeSeconds: number,
  barSeconds: number,
  bars: numbers,
  barReachSeconds: number,
  indexSpansSeconds: numbers.optional(),
  leadingIndexes: z.array(name).optional(),
  minuteSpans: numbers.optional(),
  stockHours: z
    .strictObject({
      week: z.array(stretches),
      days: z.record(z.string(), stretches),
    })
    .optional(),
} satisfies Record<keyof VariableSettings, z.ZodType>

const input = z.strictObject({
  column: name,
  of: z.enum(["market", "index"]),
  part: z.enum(["raw", "value"]),
  center: number,
  scale: number.positive(),
  clip: number.nonnegative(),
  weight: number,
}) satisfies z.ZodType<ModelInput>

const form = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("line"),
    intercept: number,
    inputs: z.array(input).min(1),
  }),
])

const base = z.union(
  [
    z.strictObject({ column: name }),
    z.strictObject({ pricing: z.enum(["fixed", "nightly"]) }),
  ],
  { error: 'Has to be {"column": name} or {"pricing": "fixed" or "nightly"}.' }
)

const model = z.strictObject({
  schemaVersion: z.literal(MODEL_SCHEMA_VERSION),
  registry: z.strictObject({
    id: name,
    variables: z.strictObject(settings),
    columns: z.array(name),
  }),
  asset: name,
  base,
  form,
}) satisfies z.ZodType<VariableModel>

export type ParsedModel =
  { ok: true; model: VariableModel } | { ok: false; problems: RuleProblem[] }

const refused = (field: string, message: string): ParsedModel => ({
  ok: false,
  problems: [{ field, message }],
})

/** Checks a document of unknown origin against its shape and against the code of the variables. */
export function parseModel(document: unknown): ParsedModel {
  const version = (document as { schemaVersion?: unknown } | null)
    ?.schemaVersion
  // First, so that a newer document is not reported as a list of unknown fields.
  if (version !== MODEL_SCHEMA_VERSION)
    return refused(
      "schemaVersion",
      `Has to be ${MODEL_SCHEMA_VERSION}: this code reads no other model.`
    )
  const parsed = model.safeParse(document)
  if (!parsed.success)
    return {
      ok: false,
      problems: parsed.error.issues.map(({ path, message }) => ({
        field: path.join("."),
        message,
      })),
    }
  const problems = problemsOf(parsed.data)
  return problems.length === 0
    ? { ok: true, model: parsed.data }
    : { ok: false, problems }
}

/** What the shape cannot say: the registry, the columns that are read, and whether the sum stays a number. */
function problemsOf({
  registry: kept,
  base,
  form,
}: VariableModel): RuleProblem[] {
  const problems: RuleProblem[] = []
  const say = (field: string, message: string): void => {
    problems.push({ field, message })
  }
  let registry: Registry
  try {
    registry = createRegistry(kept.variables, kept.columns)
  } catch (error) {
    say("registry.variables", (error as Error).message)
    return problems
  }
  const variables = new Map(
    registry.variables.map((one) => [columnOf(one), one])
  )
  kept.columns.forEach((column, i) => {
    if (!variables.has(column))
      say(`registry.columns.${i}`, `The code makes no column ${column}.`)
    if (kept.columns.indexOf(column) !== i)
      say(`registry.columns.${i}`, `${column} is listed twice.`)
  })
  // With a column that is not made the id differs too, and says nothing new.
  if (problems.length === 0 && registry.id !== kept.id)
    say("registry.id", `These settings and columns give "${registry.id}".`)
  if ("column" in base) {
    const variable = variables.get(base.column)
    if (!variable)
      say("base.column", `The registry has no column ${base.column}.`)
    else if (variable.of !== "market" || variable.rawUnit !== "log-odds")
      say("base.column", `${base.column} is not a market's log-odds.`)
  }
  const seen = new Set<string>()
  form.inputs.forEach(({ column, of, part }, i) => {
    const variable = variables.get(column)
    const field = `form.inputs.${i}`
    if (!variable)
      say(`${field}.column`, `The registry has no column ${column}.`)
    else if (variable.of !== of)
      say(`${field}.of`, `${column} is a column of the ${variable.of}.`)
    if (seen.has(`${column} ${part}`))
      say(field, `The ${part} of ${column} is an input already.`)
    seen.add(`${column} ${part}`)
  })
  const widest = form.inputs.reduce(
    (sum, { weight, clip }) => sum + Math.abs(weight) * clip,
    Math.abs(form.intercept)
  )
  if (!Number.isFinite(widest))
    say("form", "Weights and clips this large give a sum without an end.")
  return problems
}

/**
 * The one text of a model: as a strategy's (`canonicalText`), but nothing is rounded, because
 * every digit of a weight counts. Lists keep their order, so the same inputs in another order
 * are another document.
 */
export const canonicalModelText = (document: VariableModel): string =>
  sortedJson(document)

/** The name of a model's document: SHA-256 of its canonical text. */
export const modelHash = (document: VariableModel): string =>
  sha256(canonicalModelText(document))
