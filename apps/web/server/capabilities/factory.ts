/**
 * What an agent does with the factory (docs/factory.md): reading it, its settings, and the tickets and rows of a
 * worker. `packages/live/src/jobs/factory.ts` runs its loop. Nothing here knows a bot.
 */
import { BOOK } from "@ktrader/core/factory/settings"
import { ADDRESS, linesIn, rowOfLine } from "@ktrader/core/factory/ledger"
import type { Draft, LedgerRow, Link } from "@ktrader/core/factory/ledger"
import { draftProblem } from "@ktrader/core/factory/ledger-check"
import { reportTicket, takeTicket, ticketsIn } from "@ktrader/core/factory/loop"
import type { LoopView } from "@ktrader/core/factory/loop"
import { budgetOf, pickTicket } from "@ktrader/core/factory/loop-pick"
import { readingsDue } from "@ktrader/core/factory/readings-due"
import type { Db } from "@ktrader/db"
import {
  addToLedger,
  knownIds,
  NO_FACTORY_LEDGER,
  readFactory,
  readLedgerThing,
} from "@ktrader/db/factory-ledger"
import type { Addition } from "@ktrader/db/factory-ledger"
import {
  changeFactorySettings,
  factoryProblems,
  GIVE_ALL,
  isWhole,
  readFactorySettings,
} from "@ktrader/live/factory-loop/settings"
import type { SettingsWish } from "@ktrader/live/factory-loop/settings"

import type { Answer } from "../http"
import { registryDb, clipped } from "./experiments-read"
import {
  agentOf,
  type Changes,
  type Context,
  no,
  type Reader,
  yes,
} from "./handler"
import { databaseChange, sentFields } from "./rehearsal"

const NO_LEDGER = no(
  503,
  "no_ledger",
  "The database has no ledger of the factory yet. Update the backend: that runs its migration."
)
/** What came of a change is cut at 4,000 letters (`settle`), and a task can be longer. */
const MOST_TASK = 3_000
/** Workers write at the same time. Whoever came second looks again. */
const TRIES = 5

/* Reading */

/** A thing in a list: all of it but what ties its row to the others. */
const short = ({ id, rev, ts, kind, state, body, by }: LedgerRow) => ({
  ...{ id, kind, state, rev, ts: new Date(ts).toISOString(), by, body },
})

export const readFactoryState: Reader<"factory_read"> = async (
  { id, kind, state, text, most },
  context
) => {
  const db = await registryDb(context)
  if (!db.ok) return db
  if (id !== undefined) {
    const thing = await readLedgerThing(db.value, id)
    if (thing === NO_FACTORY_LEDGER) return NO_LEDGER
    return thing.rows.length + thing.links.length === 0
      ? no(404, "no_row", `The ledger of the factory has nothing called ${id}.`)
      : yes(thing)
  }
  const { store } = context.tools
  const now = context.tools.now()
  const [view, settings, problems] = await Promise.all([
    readFactory(db.value, now),
    readFactorySettings(store).catch(() => null),
    factoryProblems(store),
  ])
  if (view === NO_FACTORY_LEDGER) return NO_LEDGER
  const newest = view.rows.toReversed()
  if (kind !== undefined || state !== undefined || text !== undefined) {
    const words = text?.toLowerCase()
    const found = newest.filter(
      (row) =>
        (kind === undefined || row.kind === kind) &&
        (state === undefined || row.state === state) &&
        (words === undefined ||
          `${row.id} ${JSON.stringify(row.body)}`.toLowerCase().includes(words))
    )
    return yes({ found: found.length, rows: found.slice(0, most).map(short) })
  }
  const counts: Record<string, Record<string, number>> = {}
  for (const row of view.rows) {
    const states = (counts[row.kind] ??= {})
    states[row.state] = (states[row.state] ?? 0) + 1
  }
  const open = ticketsIn(newest).filter(
    (ticket) => ticket.state !== "done" && ticket.state !== "dropped"
  )
  return yes({
    // Null when the document is damaged, which `problems` says.
    settings,
    problems,
    budget: settings && budgetOf(view, settings.budget),
    nextTicket: settings && (pickTicket(view, settings)?.id ?? null),
    counts,
    openTickets: open.length,
    tickets: open.slice(0, most).map(short),
    readingsDue: readingsDue(linesIn(view.rows), BOOK).slice(0, most),
  })
}

/* A change that goes by what the ledger says */

type Decided = { additions: Addition[]; says: string }

/** Decides on the ledger as it is, writes, and decides again when somebody was faster. */
async function decideAndWrite(
  db: Db,
  { tools }: Context,
  decide: (view: LoopView, now: number) => Answer<Decided>
): Promise<Answer<string>> {
  for (let attempt = 1; attempt <= TRIES; attempt++) {
    const now = tools.now()
    const view = await readFactory(db, now)
    if (view === NO_FACTORY_LEDGER) return NO_LEDGER
    const decided = decide(view, now)
    if (!decided.ok) return decided
    const added = await addToLedger(db, decided.value.additions, now)
    if (added === NO_FACTORY_LEDGER) return NO_LEDGER
    if (added.added) return yes(decided.value.says)
  }
  return no(
    409,
    "busy",
    "Others wrote to the ledger at the same time. Nothing was written. Ask again."
  )
}

/** Why no ticket goes out, in the order in which somebody would look. */
function whyNone(
  view: LoopView,
  settings: Parameters<typeof pickTicket>[1]
): string {
  if (!settings.isOn) return "The factory is off. factory_set turns it on."
  const { near } = budgetOf(view, settings.budget)
  if (near.length > 0)
    return `One more ticket could pass the limit ${near.join(" and ")}, so only repairs and the judge go out, and none of them waits.`
  const waiting = ticketsIn(view.rows).filter(
    ({ state }) => state === "waiting"
  )
  return waiting.length === 0
    ? "No ticket waits. The loop looks for new work every five minutes."
    : `${waiting.length.toString()} tickets wait, and none of them is for you now: they are for other jobs, or ${settings.workers.toString()} tickets that need a model are out already, which is the most.`
}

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
    ...lines.map((line) => rowOfLine(line as never, by)),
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
      'Do it. factory_report {"id":"<the ticket>","how":"working","cost":null,"usage":null} at least every ten minutes keeps it yours.',
    async work(db, { jobs }, context) {
      const settings = await readFactorySettings(context.tools.store)
      return decideAndWrite(db, context, (view, now) => {
        const ticket = pickTicket(view, settings, jobs)
        if (!ticket) return no(409, "no_ticket", whyNone(view, settings))
        const draft = takeTicket(ticket, agentOf(context).agentId, now)
        const { about, job, task, error } = ticket.body
        return yes({
          additions: [{ draft }],
          says: [
            `The ticket ${ticket.id} is yours (${job}${about === null ? "" : `, about ${about}`}). ${clipped(task, MOST_TASK)}`,
            ...(error === null
              ? []
              : [`It failed before: ${clipped(error, 500)}`]),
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
    async work(db, { id, how, error, cost, usage, made = [] }, context) {
      const known = await knownIds(db, made)
      if (known === NO_FACTORY_LEDGER) return NO_LEDGER
      const missing = made.find((one) => !known.has(one))
      if (missing !== undefined)
        return no(
          400,
          "no_row",
          `made: the ledger has no row ${missing}. Write it with factory_write first.`
        )
      const holder = agentOf(context).agentId
      const report = {
        how,
        cost,
        usage,
        made,
        ...(error !== undefined && { error }),
      }
      return decideAndWrite(db, context, (view, now) => {
        const draft = reportTicket(view, { id, holder }, report, BOOK, now)
        if (typeof draft === "string") return no(409, "not_taken", draft)
        const links = made.map((from): Link => ({
          ...{ from, to: id, how: "came_from" },
        }))
        return yes({
          additions: [{ draft, links }],
          says: `The ticket ${id} is ${draft.state} now.`,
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
