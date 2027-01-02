/**
 * What an agent does with the factory (docs/factory.md): its settings, and the tickets and rows of a worker.
 * `factory-read.ts` reads it. `packages/live/src/jobs/factory.ts` runs its loop. Nothing here knows a bot.
 */
import { BOOK } from "@ktrader/core/factory/settings"
import { ADDRESS, rowOfLine } from "@ktrader/core/factory/ledger"
import type { Draft, Link } from "@ktrader/core/factory/ledger"
import { draftProblem, lineAsKept } from "@ktrader/core/factory/ledger-check"
import { takeTicket, ticketsIn } from "@ktrader/core/factory/loop"
import type { LoopView } from "@ktrader/core/factory/loop"
import { answerTicket } from "@ktrader/core/factory/loop-answer"
import { budgetOf, limitOf, pickTicket } from "@ktrader/core/factory/loop-pick"
import { errorFor } from "@ktrader/core/factory/ticket-work"
import { WORKERS } from "@ktrader/core/factory/workers"
import type { Db } from "@ktrader/db"
import { readExperiment } from "@ktrader/db/experiments"
import {
  addToLedger,
  decideInLedger,
  knownIds,
  NO_FACTORY_LEDGER,
  readFactory,
} from "@ktrader/db/factory-ledger"
import type { Addition } from "@ktrader/db/factory-ledger"
import {
  changeFactorySettings,
  GIVE_ALL,
  isWhole,
  readFactorySettings,
} from "@ktrader/live/factory-loop/settings"
import type { SettingsWish } from "@ktrader/live/factory-loop/settings"
import { sawWorker } from "@ktrader/live/factory-loop/workers"

import type { Answer } from "../http"
import { logError } from "../log"
import { clipped } from "./experiments-read"
import { NO_LEDGER } from "./factory-read"
import { agentOf, type Changes, type Context, no, yes } from "./handler"
import { databaseChange, sentFields } from "./rehearsal"

/** What came of a change is cut at 4,000 letters (`settle`), and a task can be longer. */
const MOST_TASK = 3_000

/* A change that goes by what the ledger says */

type Decided = { additions: Addition[]; says: string }

/** Decides on the ledger as it is and writes, while nobody else can. */
async function decideAndWrite(
  db: Db,
  { tools }: Context,
  decide: (view: LoopView, now: number) => Answer<Decided>
): Promise<Answer<string>> {
  const done = await decideInLedger(
    db,
    () => tools.now(),
    (view, now) => {
      const decided = decide(view, now)
      return { decided, additions: decided.ok ? decided.value.additions : [] }
    }
  )
  if (done === NO_FACTORY_LEDGER) return NO_LEDGER
  return done.decided.ok ? yes(done.decided.value.says) : done.decided
}

/** Why no ticket goes out, in the order in which somebody would look. */
function whyNone(
  view: LoopView,
  settings: Parameters<typeof pickTicket>[1]
): string {
  if (!settings.isOn) return "The factory is off. factory_set turns it on."
  const waiting = ticketsIn(view.rows).filter(
    ({ state }) => state === "waiting"
  )
  const { next } = budgetOf(view, settings.budget)
  const near = new Set(
    waiting.flatMap(({ body: { job } }) =>
      job === "repair" || job === "judge" ? [] : next[job].near
    )
  )
  if (near.size > 0)
    return `One more ticket could pass the limit ${[...near].join(" and ")}. Then only what stays below it goes out, and repairs and the judge. None of that waits for you.`
  return waiting.length === 0
    ? "No ticket waits. The loop looks for new work every five minutes."
    : `${waiting.length.toString()} tickets wait, and none of them is for you now: they are for other jobs, or ${settings.workers.toString()} tickets that need a model are out already, which is the most.`
}

/** The experiment that the answer to a test names. Whether the answer fits is checked later. */
const experimentIn = (answer: unknown): string | undefined =>
  typeof answer === "object" &&
  answer !== null &&
  "experiment" in answer &&
  typeof answer.experiment === "string"
    ? answer.experiment
    : undefined

/* Writing rows */

type Input = Parameters<Changes["factory_write"]["run"]>[0]

/** What is to be written, or what is wrong with it. */
function draftsOf(
  { rows = [], lines = [] }: Input,
  by: string
): Answer<Draft[]> {
  const noLine = lines.findIndex(
    ({ kind, at }) => typeof kind !== "string" || !Number.isInteger(at)
  )
  if (noLine !== -1)
    return no(
      400,
      "wrong_row",
      `lines.${noLine.toString()}: A line of the judge has a kind and a time in at.`
    )
  // `draftProblem` looks at every other part before anything is done with it.
  const drafts = [
    ...rows.map((row) => ({ ...row, by }) as unknown as Draft),
    ...lines.map((line) => rowOfLine(lineAsKept(line) as never, by)),
  ]
  for (const [at, draft] of drafts.entries()) {
    const problem = draftProblem(draft)
    if (problem !== null)
      return no(
        400,
        "wrong_row",
        `${lines.length > 0 ? "lines" : "rows"}.${at.toString()}: ${problem}`
      )
  }
  return yes(drafts)
}

/** The links that come with the rows, and those that a body names by itself. */
function linksOf({ links = [] }: Input, drafts: readonly Draft[]): Link[] {
  return [
    ...links,
    ...drafts.flatMap(({ id, kind, body }) =>
      kind === "lesson"
        ? body.from.map((to): Link => ({ from: id, to, how: "rests_on" }))
        : []
    ),
  ]
}

const wrongLink = (problem: string) => no(400, "wrong_link", problem)

async function checkLinks(
  db: Db,
  links: readonly Link[],
  drafts: readonly Draft[]
): Promise<Answer<null>> {
  const here = new Set(drafts.map(({ id }) => id))
  const stray = links.find(({ from }) => !here.has(from))
  if (stray)
    return wrongLink(
      `A link begins at a row of this call, and ${stray.from} is none.`
    )
  const far = links
    .map(({ to }) => to)
    .filter((to) => !here.has(to) && !ADDRESS.test(to))
  const known = await knownIds(db, [...new Set(far)])
  if (known === NO_FACTORY_LEDGER) return NO_LEDGER
  const missing = far.find((to) => !known.has(to))
  return missing === undefined
    ? yes(null)
    : wrongLink(
        `The ledger has no row ${missing}, and it is no address of a run, a capture or a tape.`
      )
}

async function write(
  db: Db,
  input: Input,
  { tools }: Context,
  by: string
): Promise<Answer<string>> {
  const now = tools.now()
  const view = await readFactory(db, now)
  if (view === NO_FACTORY_LEDGER) return NO_LEDGER
  const drafts = draftsOf(input, by)
  if (!drafts.ok) return drafts
  const links = linksOf(input, drafts.value)
  const checked = await checkLinks(db, links, drafts.value)
  if (!checked.ok) return checked
  const added = await addToLedger(
    db,
    // Each link goes in with the first row of its thing.
    drafts.value.map((draft, at) => ({
      draft,
      links: links.filter(
        ({ from }) =>
          from === draft.id &&
          drafts.value.findIndex(({ id }) => id === from) === at
      ),
    })),
    now,
    { isSafeToRepeat: input.lines !== undefined }
  )
  if (added === NO_FACTORY_LEDGER) return NO_LEDGER
  if (!added.added)
    return no(
      409,
      "changed_meanwhile",
      `Somebody else changed this meanwhile, or its rev is not the next one: ${clipped(added.moved.join(", "), 1_000)}. Nothing was written. Read it with factory_read and decide again.`
    )
  const known = new Map(
    view.rows.flatMap((row) =>
      row.kind === "idea" ? [[row.body.key, row.id] as const] : []
    )
  )
  const again = drafts.value.flatMap((row) => {
    const before =
      row.kind === "idea" && row.rev === 1 && known.get(row.body.key)
    return before ? [`${row.id} has the key of ${before}`] : []
  })
  const left = drafts.value.length - added.rows.length
  return yes(
    [
      `Wrote ${added.rows.length.toString()} rows into the ledger of the factory.`,
      ...(left > 0 ? [`${left.toString()} were there already.`] : []),
      ...(again.length > 0
        ? [
            `The same idea was written down before: ${clipped(again.join(", "), 1_000)}. Say in a lesson what makes another try worth it, or set the new one to dead.`,
          ]
        : []),
    ].join(" ")
  )
}

/** What was given of the settings, without why. */
const wishOf = ({
  isOn,
  workers,
  budget,
}: Pick<
  Parameters<Changes["factory_set"]["run"]>[0],
  "isOn" | "workers" | "budget"
>): SettingsWish => ({
  ...(isOn !== undefined && { isOn }),
  ...(workers !== undefined && { workers }),
  ...(budget !== undefined && { budget }),
})

export const factoryChanges: Pick<
  Changes,
  "factory_set" | "factory_take" | "factory_report" | "factory_write"
> = {
  factory_set: {
    prepare: async ({ isOn, workers, budget }, { tools }) => {
      if (isOn === undefined && workers === undefined && budget === undefined)
        return no(
          400,
          "nothing",
          "Say what to change: isOn, workers or budget."
        )
      const summary =
        isOn === undefined
          ? "Change what the factory may spend."
          : `Switch the loop of the factory ${isOn ? "on" : "off"}. No bot changes.`
      const wish = wishOf({ isOn, workers, budget })
      const isDamaged = await readFactorySettings(tools.store).then(
        () => false,
        () => true
      )
      return isDamaged && !isWhole(wish)
        ? no(409, "damaged", GIVE_ALL)
        : yes({ summary, details: sentFields(wish) })
    },
    async run(input, context) {
      const { store, now } = context.tools
      await changeFactorySettings(
        store,
        wishOf(input),
        agentOf(context).agentId,
        now()
      )
      const saved = await readFactorySettings(store)
      return yes(
        `The factory is ${saved.isOn ? "on" : "off"}, with ${saved.workers.toString()} workers that may use a model. Its limits: ${JSON.stringify(saved.budget)}.`
      )
    },
    next: () =>
      "factory_read says how it stands. The loop runs every five minutes.",
  },

  factory_take: databaseChange<"factory_take">({
    summary: "Take the next ticket of the factory.",
    next: () =>
      'Read it: factory_read {"id":"<the ticket>"} has your role, what you may know and the form of the answer in work. Then do it. factory_report {"id":"<the ticket>","how":"working","cost":null,"usage":null} at least every ten minutes keeps it yours.',
    async work(db, { jobs, kind }, context) {
      const { store, now: time } = context.tools
      const settings = await readFactorySettings(store)
      const name = agentOf(context).agentId
      const can = WORKERS[kind]
      // Also when there is nothing for it: then it is there and waits. Nobody is refused because of this note.
      await sawWorker(
        store,
        {
          name,
          kind,
          jobs: can.jobs.filter((job) => jobs?.includes(job) ?? true),
        },
        time()
      ).catch((error: unknown) => {
        logError("keeping who works for the factory", error)
      })
      return decideAndWrite(db, context, (view, now) => {
        const ticket = pickTicket(view, settings, jobs, { name, can })
        if (!ticket) return no(409, "no_ticket", whyNone(view, settings))
        const limit = limitOf(view, settings.budget, ticket.body.job)
        const draft = takeTicket(ticket, name, now, limit)
        const { about, job, task } = ticket.body
        const error = errorFor(ticket)
        return yes({
          additions: [{ draft }],
          says: [
            `The ticket ${ticket.id} is yours (${job}${about === null ? "" : `, about ${about}`}). ${clipped(task, MOST_TASK)}`,
            ...(error === null ? [] : [error]),
          ].join(" "),
        })
      })
    },
  }),

  factory_report: databaseChange<"factory_report">({
    summary: "Report on a ticket of the factory.",
    next: ({ how, id }) =>
      how === "working"
        ? `Go on, and report on ${id} again within ten minutes.`
        : "factory_take has the next one.",
    async work(
      db,
      { id, how, error, cost, usage, made = [], answer },
      context
    ) {
      const known = await knownIds(db, made)
      if (known === NO_FACTORY_LEDGER) return NO_LEDGER
      const missing = made.find((one) => !known.has(one))
      if (missing !== undefined)
        return no(
          400,
          "no_row",
          `made: the ledger has no row ${missing}. Write it with factory_write first.`
        )
      const experiment = experimentIn(answer)
      if (
        experiment !== undefined &&
        (await readExperiment(db, context.viewer, experiment)) === null
      )
        return no(
          400,
          "no_experiment",
          `answer.experiment: The registry has no experiment ${experiment}. A question about an edge is registered with experiment_register before its first result.`
        )
      const holder = agentOf(context).agentId
      const report = {
        ...{ how, cost, usage, made, answer },
        ...(error !== undefined && { error }),
      }
      return decideAndWrite(db, context, (view, now) => {
        const said = answerTicket(view, { id, holder }, report, BOOK, now)
        if (typeof said === "string") return no(409, "not_taken", said)
        const links = made.map((from): Link => ({
          ...{ from, to: id, how: "came_from" },
        }))
        const written = said.steps.filter(({ draft }) => draft.id !== id)
        const state = said.steps.at(-1)?.draft.state ?? "gone"
        return yes({
          additions: said.steps.map((step) =>
            step.draft.id === id
              ? { ...step, links: [...step.links, ...links] }
              : step
          ),
          says: [
            `The ticket ${id} is ${state} now.`,
            ...(written.length > 0
              ? [
                  `Written: ${clipped(written.map(({ draft }) => `${draft.id} ${draft.state}`).join(", "), 1_500)}.`,
                ]
              : []),
            ...said.says.map((one) => clipped(one, 500)),
          ].join(" "),
        })
      })
    },
  }),

  factory_write: databaseChange<"factory_write">({
    summary: "Write into the ledger of the factory.",
    next: () =>
      "factory_read has each of them by its id. factory_report ends the ticket that they are for.",
    work: (db, input, context) =>
      write(db, input, context, agentOf(context).agentId),
  }),
}
