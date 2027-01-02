/**
 * What a worker gives back for a ticket: one form for each job (`ANSWERS`), and the rows that code makes of it
 * (`rowsOfAnswer`). A worker never writes those rows itself, so text from papers, the web or a model gets no further than
 * into the fields of a form. An answer that does not fit counts as a failure of its ticket (`answerTicket` in `loop-answer.ts`).
 *
 * The judge has no form: its lines are its answer.
 */
import { z } from "zod"

import { sha256 } from "../strategy/sha256"
import { bookOf } from "./book"
import type { BookSettings } from "./book"
import { CHILDREN } from "./engines"
import {
  foundId,
  isKind,
  LEDGER_STATES,
  learnedId,
  linesIn,
  LONGEST_ID,
  mendedId,
  tidyKey,
} from "./ledger"
import type {
  Draft,
  IdeaBody,
  LedgerRow,
  Link,
  RowOf,
  TicketJob,
} from "./ledger"

const text = (most = 4_000) => z.string().trim().min(1).max(most)
const id = z.string().regex(/^\S+$/)
const testDays = z
  .number()
  .gt(0)
  .max(10_000)
  .describe("Days of data that the test needs.")
const killTest = text().describe("The cheapest test that can end it.")
const killIf = text().describe("The result of that test that ends it.")

/** The fields of an idea, without what code adds to them. */
export const ideaCard = z.strictObject({
  mechanism: text().describe("What the edge is, and why it should be there."),
  payer: text(200).describe("Who pays for it, and why they go on doing so."),
  footprint: text().describe("What it leaves in the data."),
  prediction: text().describe("One sentence with a number that can be wrong."),
  ...{ killTest, killIf },
  data: z.array(text(300)).min(1).max(20),
  opens: text().describe("What it opens when it holds: contracts, ideas."),
  paysCents: z.number().gt(0).max(100).describe("A contract, after fees."),
  tradesADay: z.number().gt(0).max(1_000_000),
  chance: z
    .number()
    .min(0)
    .max(1)
    .describe("That it holds. Later it is compared with what came of it."),
  testDays,
  key: text(400)
    .refine(
      (key) => key.split("|").length === 4 && !/\|\s*(\||$)|^\s*\|/.test(key),
      {
        message:
          "It has four parts: payer | footprint | contract | holding time.",
      }
    )
    .describe(
      "payer | footprint | contract | holding time, a few plain words each: the same for every form of one idea."
    ),
})
export type IdeaCard = z.infer<typeof ideaCard>

const tested = {
  found: text().describe(
    "What was seen, with its number, how sure it is and how many versions were tried."
  ),
  experiment: id
    .max(200)
    .describe(
      "The id of its experiment: a question about an edge is registered with experiment_register before its first result."
    ),
}

/** The form of each job. */
export const ANSWERS = {
  ideas: z.strictObject({ ideas: z.array(ideaCard).min(1).max(20) }),
  critique: z.strictObject({ killTest, killIf, testDays }),
  test: z.discriminatedUnion("end", [
    z.strictObject({
      end: z.literal("dead").describe("It saw what ends the idea."),
      ...tested,
    }),
    z.strictObject({
      end: z.literal("asleep").describe("It cannot be told yet."),
      ...tested,
      wake: z
        .union([
          z.strictObject({
            at: z.int().min(0).describe("Milliseconds since 1970."),
          }),
          z.strictObject({
            row: id.max(LONGEST_ID.made),
            state: text(40).describe("When that row of the ledger gets there."),
          }),
        ])
        .nullable()
        .describe("When to try again. null waits for somebody who knows more."),
    }),
    z.strictObject({
      end: z
        .literal("frozen")
        .describe("It passed, and its program is frozen for the judge."),
      ...tested,
      candidate: id
        .max(LONGEST_ID.given)
        .describe(
          "The id of its frozen program, with the key of the idea. Its line has to be in the ledger."
        ),
    }),
  ]),
  learn: z.strictObject({
    lesson: text().describe(
      "What somebody has to know who has an idea like this one."
    ),
    ideas: z
      .array(ideaCard)
      .max(5)
      .describe("New ideas that come from it. None is an answer too."),
  }),
  repair: z.strictObject({
    cause: text().describe("Why the ticket failed."),
    mended: text().describe("What you changed, with its pull request or run."),
  }),
} as const satisfies Partial<Record<TicketJob, z.ZodType>>

export type AnswerJob = keyof typeof ANSWERS
export const hasForm = (job: TicketJob): job is AnswerJob =>
  Object.hasOwn(ANSWERS, job)
/** As JSON Schema, for a worker of any kind. */
export const formOf = (job: TicketJob): Record<string, unknown> | null =>
  hasForm(job) ? z.toJSONSchema(ANSWERS[job], { io: "input" }) : null

/** What an answer comes to. Without `problem` it fits. */
export interface AnswerRows {
  /** In the order in which they are written. */
  drafts: Draft[]
  links: Link[]
  /** What the worker should know, such as ideas that were there. */
  says: string[]
}

const FREE = { cost: 0, usage: 0 } as const
const NO_ROWS: AnswerRows = { drafts: [], links: [], says: [] }

/** The id of an idea comes from its key: the same work done twice gives the same one. */
export const ideaIdOf = (key: string): string =>
  `idea:${sha256(tidyKey(key)).slice(0, 16)}`

const problemsIn = ({ issues }: z.ZodError): string =>
  issues
    .slice(0, 10)
    .map(({ path, message }) => `${path.join(".") || "answer"}: ${message}`)
    .join(" ")

interface Worked {
  ticket: RowOf<"ticket">
  rows: readonly LedgerRow[]
  judge: BookSettings
  /** The worker: its name stands on every row. */
  by: string
}

/** The rows of an answer, or why it does not fit. Code decides what each answer does to its idea. */
export function rowsOfAnswer(
  sent: unknown,
  { ticket, rows, judge, by }: Worked
): AnswerRows | string {
  const { job, about } = ticket.body
  const pay = { by, ...FREE }
  const rowOf = (wanted: string | null): LedgerRow | undefined =>
    rows.find((row) => row.id === wanted)
  const nextRev = (wanted: string): number => (rowOf(wanted)?.rev ?? 0) + 1
  const lesson = (
    name: string,
    words: string,
    from: readonly string[]
  ): Draft => ({
    ...{ id: name, rev: nextRev(name), kind: "lesson", state: "holds" },
    ...{ body: { text: words, from }, ...pay },
  })
  const restsOn = (from: string, to: string): Link => ({
    ...{ from, to, how: "rests_on" },
  })
  const read = <Job extends AnswerJob>(
    of: Job
  ): z.infer<(typeof ANSWERS)[Job]> | string => {
    const fits = ANSWERS[of].safeParse(sent)
    return fits.success
      ? (fits.data as z.infer<(typeof ANSWERS)[Job]>)
      : problemsIn(fits.error)
  }

  if (job === "judge")
    return "answer: The judge has none. Its lines go in with factory_write."
  if (job === "ideas") {
    const answer = read("ideas")
    if (typeof answer === "string") return answer
    const made = newIdeas(answer.ideas, rows, {
      ...{ engine: ticket.body.engine ?? by, by },
    })
    return made.drafts.length > 0
      ? made
      : `Nothing of it is new. ${made.says.join(" ")}`
  }
  if (job === "repair") {
    const answer = read("repair")
    if (typeof answer === "string") return answer
    if (about === null) return NO_ROWS
    const name = mendedId(about)
    const words = `${answer.cause}\n\nMended: ${answer.mended}`
    return {
      drafts: [lesson(name, words, [about])],
      ...{ links: [restsOn(name, about)], says: [] },
    }
  }

  const idea = rowOf(about)
  if (!idea || !isKind(idea, "idea"))
    return `answer: The ledger has no idea ${about ?? ""}.`
  const after = (
    state: RowOf<"idea">["state"],
    changes: Partial<IdeaBody> = {}
  ): Draft => ({
    ...{ id: idea.id, rev: idea.rev + 1, kind: "idea", state },
    ...{ body: { ...idea.body, sleep: null, ...changes }, ...pay },
  })

  if (job === "critique") {
    const answer = read("critique")
    if (typeof answer === "string") return answer
    return idea.state === "new"
      ? { ...NO_ROWS, drafts: [after("new", answer)] }
      : { ...NO_ROWS, says: [`${idea.id} is ${idea.state} by now.`] }
  }
  if (job === "learn") {
    const answer = read("learn")
    if (typeof answer === "string") return answer
    const name = learnedId(idea.id)
    const children = newIdeas(answer.ideas, rows, { engine: CHILDREN, by })
    return {
      drafts: [
        lesson(name, answer.lesson, [idea.id, foundId(idea.id)]),
        ...children.drafts,
      ],
      links: [
        ...[idea.id, foundId(idea.id)].map((to) => restsOn(name, to)),
        ...children.drafts.map(({ id: from }): Link => ({
          ...{ from, to: idea.id, how: "came_from" },
        })),
      ],
      says: children.says,
    }
  }

  const answer = read("test")
  if (typeof answer === "string") return answer
  const found = foundId(idea.id)
  const written = lesson(found, answer.found, [idea.id])
  const links = [
    ...[idea.id, `experiment:${answer.experiment}`].map((to) =>
      restsOn(found, to)
    ),
  ]
  if (answer.end === "dead")
    return {
      drafts: [written, after("dead")],
      links: [...links, { from: idea.id, to: found, how: "killed_by" }],
      says: [],
    }
  if (answer.end === "asleep") {
    const { wake } = answer
    if (wake && "row" in wake) {
      const other = rowOf(wake.row)
      if (!other) return `wake.row: The ledger has no row ${wake.row}.`
      if (
        !(LEDGER_STATES[other.kind] as readonly string[]).includes(wake.state)
      )
        return `wake.state: A row of the kind ${other.kind} never is "${wake.state}".`
    }
    return {
      drafts: [
        written,
        after("asleep", { sleep: { why: answer.found, wake } }),
      ],
      ...{ links, says: [] },
    }
  }
  const standing = bookOf(linesIn(rows), judge).candidates.get(answer.candidate)
  if (!standing)
    return `candidate: The ledger has no frozen program ${answer.candidate}. Freeze it and write its line with factory_write first.`
  if (tidyKey(standing.frozen.key) !== tidyKey(idea.body.key))
    return `candidate: ${answer.candidate} was frozen with the key "${standing.frozen.key}", and the idea has "${idea.body.key}". Freeze it with the key of the idea.`
  if (standing.state === "broken")
    return `candidate: ${answer.candidate} is broken. Mend the program and freeze it again: that gives it another id.`
  const freeze = rows.findLast(
    (row) => isKind(row, "freeze") && row.body.id === answer.candidate
  )
  return {
    drafts: [written, after("frozen")],
    links: [
      ...links,
      ...(freeze
        ? [{ from: idea.id, to: freeze.id, how: "tested_by" } as const]
        : []),
    ],
    says: [],
  }
}

/** Cards as rows, without those whose key was there: they have their verdict, or wait for it. */
function newIdeas(
  cards: readonly IdeaCard[],
  rows: readonly LedgerRow[],
  { engine, by }: { engine: string; by: string }
): AnswerRows {
  const known = new Set(
    rows.flatMap((row) => (isKind(row, "idea") ? [tidyKey(row.body.key)] : []))
  )
  const drafts: Draft[] = []
  const says: string[] = []
  const seen = new Set<string>()
  for (const card of cards) {
    const key = tidyKey(card.key)
    if (known.has(key) || seen.has(key)) {
      // Its author may have the next ticket for ideas too, so it does not hear what came of the other one.
      says.push(
        `"${key}" is ${known.has(key) ? "known already" : "in it twice"}.`
      )
      continue
    }
    seen.add(key)
    drafts.push({
      ...{ id: ideaIdOf(key), rev: 1, kind: "idea", state: "new" },
      ...{ body: { ...card, key, engine, sleep: null }, by, ...FREE },
    })
  }
  return { drafts, links: [], says }
}
