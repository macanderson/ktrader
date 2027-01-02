/**
 * What a row of the ledger of the factory may hold (`ledger.ts`): one check for each kind, and which state goes with
 * which body. The writer refuses every other row.
 */
import { z } from "zod"

import {
  idProblem,
  LEDGER_KINDS,
  LEDGER_STATES,
  LONGEST_ID,
  stateOfLine,
  TICKET_JOBS,
} from "./ledger"
import type { Bodies, Draft, LedgerKind } from "./ledger"

const text = z.string().trim().min(1).max(20_000)
const idUpTo = (most: number) =>
  z
    .string()
    .regex(
      new RegExp(`^\\S{1,${most.toString()}}$`),
      `Has to be 1 to ${most.toString()} characters without a space.`
    )
const id = idUpTo(LONGEST_ID.made)
const ids = z.array(id).max(10_000)
/** Rows get longer ids out of those of candidates, so these are shorter. */
const candidate = idUpTo(LONGEST_ID.given)
const candidates = z.array(candidate).max(10_000)
const ts = z.int().min(0)
const count = z.int().min(0)
const days = z.array(z.int().min(0)).max(10_000)
const sleep = z
  .strictObject({
    why: text,
    wake: z
      .union([
        z.strictObject({ at: ts }),
        z.strictObject({ row: id, state: text }),
      ])
      .nullable(),
  })
  .nullable()
const word = z.enum(["passed", "not passed", "broken"])
const line = { form: text, judge: text, at: ts }
const answers = z.array(z.strictObject({ id: candidate, admittedAt: ts }))
const numbers = z.unknown()

const plantCheck = z.strictObject({
  at: ts,
  statedRate: z.number().min(0).max(1),
  fakes: count,
  fakesPassed: z.array(z.string()),
  fakesBroken: z.array(z.string()),
  plantsFound: z.array(z.string()),
  plantsMissed: z.array(z.string()),
  canary: z.enum(["quiet", "alarm", "blind"]).optional(),
})

const runCost = z.strictObject({
  cost: count.nullable(),
  usage: count.nullable(),
})
const base64 = z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/, "Has to be sealed.")

/** Each has to take exactly what its type above says: `satisfies` holds the two together. */
const BODIES = {
  idea: z.strictObject({
    mechanism: text,
    payer: text,
    footprint: text,
    prediction: text,
    killTest: text,
    killIf: text,
    data: z.array(text).min(1),
    opens: text,
    paysCents: z.number().gt(0).max(100),
    tradesADay: z.number().gt(0).max(1_000_000),
    chance: z.number().min(0).max(1),
    testDays: z.number().gt(0).max(10_000),
    key: text,
    engine: text,
    sleep,
  }),
  freeze: z.strictObject({
    ...line,
    kind: z.literal("freeze"),
    id: candidate,
    key: text,
    program: text,
    commit: text,
    parameters: z.array(z.string()),
    variables: z.array(z.string()),
    trades: z.array(text).min(1),
    reads: z.array(text),
    orders: z.enum(["take", "wait"]),
    numbers: z.literal("nightly").nullable(),
    warmDays: count,
    mostContracts: count,
    pace: z.strictObject({
      trades: z.number().min(0),
      days: z.number().min(0),
    }),
    openUntil: ts.nullable(),
  }),
  reading: z.discriminatedUnion("kind", [
    z.strictObject({
      ...line,
      kind: z.literal("started"),
      ids: candidates,
      days,
      seed: z.number(),
      isReplay: z.boolean(),
    }),
    z.strictObject({
      ...line,
      kind: z.literal("reading"),
      of: ts,
      tries: count,
      results: z.array(
        z.strictObject({
          id: candidate,
          word,
          sees: z.number().nullable(),
        })
      ),
      check: plantCheck,
      admits: z.boolean(),
      numbers,
    }),
    z.strictObject({
      ...line,
      kind: z.literal("refused"),
      of: ts,
      id: candidate,
      why: text,
      hasRead: z.boolean(),
    }),
  ]),
  verdict: z.discriminatedUnion("kind", [
    z.strictObject({
      ...line,
      kind: z.literal("forward"),
      day: z.int().min(0),
      earned: candidates,
      stopped: candidates,
      live: z.enum(["saved", "recorded"]),
      agreed: answers,
      doubted: answers,
      missing: z.array(z.strictObject({ id: candidate, why: text })),
      numbers,
    }),
    z.strictObject({
      ...line,
      kind: z.literal("witness"),
      of: ts,
      words: z.array(z.strictObject({ id: candidate, word })),
      earned: candidates,
      stopped: candidates,
      agreed: answers,
      doubted: answers,
      missing: candidates,
    }),
  ]),
  scan: z.strictObject({
    commit: text,
    seed: z.number(),
    rulesTried: count,
    bar: z.number(),
    familiesKept: z.array(text),
  }),
  plant: z.strictObject({
    batch: id,
    form: text,
    judge: text,
    key: z.strictObject({
      sealed: z.literal(1),
      key: base64,
      iv: base64,
      tag: base64,
      body: base64,
    }),
    check: plantCheck.nullable(),
  }),
  lesson: z.strictObject({ text, from: ids }),
  ticket: z.strictObject({
    job: z.enum(TICKET_JOBS),
    about: id.nullable(),
    engine: text.optional(),
    task: text,
    hasBegun: z.boolean(),
    runs: count,
    spent: runCost.nullable(),
    failures: count,
    error: text.nullable(),
    lease: z
      .strictObject({ holder: text, until: ts, limit: runCost.optional() })
      .nullable(),
    sleep,
    made: ids,
  }),
} satisfies { [Kind in LedgerKind]: z.ZodType<Bodies[Kind]> }

/** Every kind of line with the names of its fields. */
const LINE_FIELDS = new Map<unknown, readonly string[]>(
  [BODIES.freeze, ...BODIES.reading.options, ...BODIES.verdict.options].map(
    ({ shape }) => [shape.kind.value, Object.keys(shape)]
  )
)

/**
 * A line of the judge as this ledger keeps it. Its own ledger in git also says who ran it and where its program lies: that
 * stays there, and the moment of the line finds it again. What is wrong with the rest, `draftProblem` says.
 */
export function lineAsKept(
  line: Readonly<Record<string, unknown>>
): Record<string, unknown> {
  const fields = LINE_FIELDS.get(line.kind) ?? Object.keys(line)
  return Object.fromEntries(
    Object.entries(line).filter(([name]) => fields.includes(name))
  )
}

const HEAD = z.object({
  id,
  rev: z.int().min(1),
  by: text,
  cost: z.int().min(0).nullable(),
  usage: z.int().min(0).nullable(),
})

/** What is wrong with the state of a whole body, or null. */
function stateProblem({ kind, state, body }: Draft): string | null {
  if (!(LEDGER_STATES[kind] as readonly string[]).includes(state))
    return `A row of the kind ${kind} has one of these states: ${LEDGER_STATES[kind].join(", ")}. It cannot be "${state}".`
  if (kind === "idea" || kind === "ticket")
    if ((state === "asleep") !== (body.sleep !== null))
      return "It has a sleep when it is asleep, and only then."
  if (kind === "ticket" && (state === "leased") !== (body.lease !== null))
    return "It has a lease when it is leased, and only then."
  if (kind === "plant" && (state === "checked") !== (body.check !== null))
    return "It has a check when it is checked, and only then."
  if (kind === "reading" || kind === "freeze" || kind === "verdict") {
    const first = stateOfLine(body)
    if (state !== first && !(first === "counts" && state === "in doubt"))
      return `A line "${body.kind}" has the state "${first}".`
  }
  return null
}

/** Why a row cannot be written, in plain words, or null. Whoever reads JSON from outside asks this first. */
export function draftProblem(draft: unknown): string | null {
  const head = HEAD.safeParse(draft)
  if (!head.success) return problemsIn(head.error)
  const kind = z
    .object({ kind: z.enum(LEDGER_KINDS), body: z.unknown() })
    .safeParse(draft)
  if (!kind.success) return problemsIn(kind.error)
  const body = z
    .object({ body: BODIES[kind.data.kind] })
    .safeParse({ body: kind.data.body })
  if (!body.success) return problemsIn(body.error)
  return idProblem(head.data.id, kind.data.kind) ?? stateProblem(draft as Draft)
}

const problemsIn = ({ issues }: z.ZodError): string =>
  issues
    .slice(0, 10)
    .map(({ path, message }) => `${path.join(".") || "The row"}: ${message}`)
    .join(" ")
