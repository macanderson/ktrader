/**
 * The loop of the factory: which work there is, who has it, and what may be spent. Code runs it and no model. All that
 * it knows is in the ledger (`ledger.ts`), so any worker and any run of it may die at any moment.
 *
 * It hands out tickets and nothing else. It never starts, stops or changes a bot and knows none: an agent does that
 * through a capability, as an act of its own. `packages/live/src/jobs/factory.test.ts` holds it to that.
 *
 * In this order: what it is told (`LoopWish`) and what it sees (`LoopView`), one step of it (`stepOf`: leases that ran
 * out, sleepers, tickets that are missing, readings in doubt), and what a worker does with a ticket (`takeTicket`,
 * `reportTicket`). Which ticket is next, the money, and when it stands still: `loop-pick.ts`.
 *
 * WORKERS ASK FOR A TICKET, and nobody sends them one: then the loop needs no address of them, and none is lost
 * between the two.
 */
import { bookOf } from "./book"
import type { BookSettings } from "./book"
import { isKind, linesIn } from "./ledger"
import type {
  Draft,
  LedgerRow,
  Link,
  RowOf,
  RunCost,
  TicketBody,
  TicketJob,
  Wake,
} from "./ledger"
import { readingsDue, readingsUnderWay } from "./readings-due"
import { LOOP } from "./settings"

const DAY = 86_400_000

/** What a person or an agent sets. Null is no limit: the code has none of its own. */
export interface LoopWish {
  isOn: boolean
  /** How many tickets that need a model may be out at once. With 0, tests and the judge go on. */
  workers: number
  /** By the UTC day and month, in millionths of a dollar and in tokens. */
  budget: Budget
}
export interface Budget {
  dayCost: number | null
  monthCost: number | null
  dayUsage: number | null
  monthUsage: number | null
}

/** Who spends: the tickets of each job, and rows that are no ticket, such as an idea that an engine paid for itself. */
export type Spender = TicketJob | "row"
/**
 * What was spent in a time. `unsaid`: in how many runs of a ticket, and in how many other rows, somebody did not say it.
 * A run counts once, however often its worker reported.
 */
export interface Spent {
  sum: number
  unsaid: Partial<Record<Spender, number>>
}
export interface LoopView {
  /** The newest row of everything there is. */
  rows: readonly LedgerRow[]
  spent: Record<keyof Budget, Spent>
  /**
   * The most that one run of a ticket has cost in the last `LOOP.dearestMs`, with all its reports together, and the most of
   * one other row. Left out, or null, when nobody said it in that time.
   */
  dearest: Partial<Record<Spender, RunCost>>
  /** At which place each row that somebody sleeps for last got to a state. */
  got: readonly { id: string; state: string; place: number }[]
  /** When a test was last done, and when an idea last came in. A later row of the two hides it. Null for never. */
  last: { test: number | null; idea: number | null }
}

/** A row that is to be written, with the links that come with it. */
export interface Step {
  draft: Draft
  links: readonly Link[]
}

/** Who writes what the loop does by itself. */
export const LOOP_NAME = "factory-loop"
const FREE = { cost: 0, usage: 0 } as const

export type Ticket = RowOf<"ticket">
export const ticketsIn = (rows: readonly LedgerRow[]): Ticket[] =>
  rows.filter((row) => isKind(row, "ticket"))
export const ideasIn = (rows: readonly LedgerRow[]): RowOf<"idea">[] =>
  rows.filter((row) => isKind(row, "idea"))

const isOpen = ({ state }: Ticket): boolean =>
  state === "waiting" || state === "leased" || state === "asleep"

/** The next row of a ticket. */
const ticketAfter = (
  { id, rev, body }: Ticket,
  state: Ticket["state"],
  changes: Partial<TicketBody>,
  rest: Pick<Draft, "by" | "cost" | "usage"> = { by: LOOP_NAME, ...FREE }
): Draft => ({
  ...{ id, rev: rev + 1, kind: "ticket", state },
  body: { ...body, lease: null, sleep: null, ...changes },
  ...rest,
})

/** So that a ticket can never be too long to be written, whatever came in with the rows that it is about. */
const cut = (text: string, most: number): string =>
  text.length <= most
    ? text
    : // Half a letter of two parts is no text, and the database refuses it.
      `${text.slice(0, most).replace(/[\uD800-\uDBFF]$/, "")} [cut]`

/** The newest row is not all that counts: a state can come and go between two runs of the loop. */
export const waitsFor = (row: LedgerRow): { row: string } | null => {
  const wake =
    row.kind === "idea" || row.kind === "ticket" ? row.body.sleep?.wake : null
  return wake && "row" in wake ? wake : null
}

/* One step */

const MONTH = (now: number): string => new Date(now).toISOString().slice(0, 7)

/** What failed once more: back in the queue, or asleep when that is too often. */
function failed(
  ticket: Ticket,
  reason: string,
  now: number,
  rest: Pick<Draft, "by" | "cost" | "usage">
): Draft {
  const error = cut(reason, LOOP.errorLetters)
  const failures = ticket.body.failures + 1
  if (failures < LOOP.failures)
    return ticketAfter(ticket, "waiting", { failures, error }, rest)
  const wake: Wake =
    ticket.body.job === "repair"
      ? { at: now + LOOP.repairSleepMs }
      : { row: repairOf(ticket), state: "done" }
  const why = `It failed ${failures.toString()} times in a row.`
  return ticketAfter(
    ticket,
    "asleep",
    { failures, error, sleep: { why, wake } },
    rest
  )
}

const repairOf = ({ id }: Ticket): string => `repair:${id}`

/** A ticket that should be there. */
interface Wanted {
  id: string
  job: TicketJob
  about: string | null
  task: string
  links?: readonly Link[]
}

/**
 * What the loop does by itself at `now`, in rows. Asked again on what comes out of it, it answers nothing more, but
 * for what a row woke: that is the next step.
 */
export function stepOf(
  { rows, got }: LoopView,
  judge: BookSettings,
  now: number
): Step[] {
  const byId = new Map(rows.map((row) => [row.id, row]))
  const steps: Step[] = []
  const write = (draft: Draft, links: readonly Link[] = []): void =>
    void steps.push({ draft, links })

  for (const ticket of ticketsIn(rows)) {
    const { lease, sleep } = ticket.body
    // A worker that died spent something, and nobody can say how much.
    if (lease && lease.until <= now)
      write(
        failed(
          withCost(ticket, NOT_SAID),
          `${lease.holder} said nothing until its lease ran out.`,
          now,
          { by: LOOP_NAME, ...NOT_SAID }
        )
      )
    if (sleep && hasCome(sleep.wake, ticket, got, now))
      // It gets one try. Failing again sends it back to sleep.
      write(
        ticketAfter(ticket, "waiting", {
          ...{ failures: LOOP.failures - 1, spent: null },
        })
      )
  }
  for (const idea of ideasIn(rows))
    if (idea.body.sleep && hasCome(idea.body.sleep.wake, idea, got, now))
      write({
        ...{ id: idea.id, rev: idea.rev + 1, kind: "idea", state: "new" },
        ...{ body: { ...idea.body, sleep: null }, by: LOOP_NAME, ...FREE },
      })

  const { doubted } = bookOf(linesIn(rows), judge)
  for (const row of rows) {
    if (!isKind(row, "reading") || row.body.kind !== "reading") continue
    const state = doubted.has(row.body.at) ? "in doubt" : "counts"
    if (row.state !== state)
      write({
        ...{ id: row.id, rev: row.rev + 1, kind: "reading", state },
        ...{ body: row.body, by: LOOP_NAME, ...FREE },
      })
  }

  // Nobody has begun, and what it was for is done or dead by now.
  const needed = new Set(
    wantedOf(
      rows.filter((row) => row.kind !== "ticket"),
      judge,
      now
    ).map(({ id }) => id)
  )
  for (const ticket of ticketsIn(rows))
    if (
      ticket.state === "waiting" &&
      !ticket.body.hasBegun &&
      (ticket.body.job === "test" || ticket.body.job === "judge") &&
      !needed.has(ticket.id)
    )
      write(ticketAfter(ticket, "dropped", {}))

  for (const { id, job, about, task, links } of wantedOf(rows, judge, now)) {
    const known = byId.get(id)
    write(
      {
        ...{ id, rev: (known?.rev ?? 0) + 1, kind: "ticket", state: "waiting" },
        body: {
          ...{ job, about, task: cut(task, LOOP.taskLetters), hasBegun: false },
          runs: known && isKind(known, "ticket") ? known.body.runs : 0,
          ...{ spent: null, failures: 0, error: null },
          ...{ lease: null, sleep: null, made: [] },
        },
        ...{ by: LOOP_NAME, ...FREE },
      },
      links
    )
  }
  return steps
}

/**
 * Whether what a sleeper waits for has come. Another row counts when it got there after the sleeper lay down, also when it
 * has gone on to another state since.
 */
function hasCome(
  wake: Wake | null,
  sleeper: LedgerRow,
  got: LoopView["got"],
  now: number
): boolean {
  if (wake === null) return false
  if ("at" in wake) return wake.at <= now
  return got.some(
    ({ id, state, place }) =>
      id === wake.row && state === wake.state && place > sleeper.place
  )
}

const DATE = (day: number): string => new Date(day).toISOString().slice(0, 10)
/** Days, the oldest first, with those that follow each other as one span: a hundred dates would fill a task. */
function spansOf(days: readonly number[]): string {
  const spans: [number, number][] = []
  for (const day of days) {
    const last = spans.at(-1)
    if (last && day === last[1] + DAY) last[1] = day
    else spans.push([day, day])
  }
  return spans
    .map(([from, to]) =>
      from === to ? DATE(from) : `${DATE(from)} to ${DATE(to)}`
    )
    .join(", ")
}

/** The tickets that there should be and that are neither open nor done. */
function wantedOf(
  rows: readonly LedgerRow[],
  judge: BookSettings,
  now: number
): Wanted[] {
  const tickets = new Map(ticketsIn(rows).map((row) => [row.id, row]))
  const isThere = (id: string): boolean => {
    const ticket = tickets.get(id)
    return ticket !== undefined && isOpen(ticket)
  }
  const wanted: Wanted[] = []

  for (const ticket of tickets.values()) {
    if (ticket.state !== "asleep" || ticket.body.job === "repair") continue
    const id = repairOf(ticket)
    const before = tickets.get(id)
    if (isThere(id) || (before && before.place > ticket.place)) continue
    wanted.push({
      ...{ id, job: "repair", about: ticket.id },
      task: `Find out why this ticket fails and mend the cause. Its last error: ${ticket.body.error ?? "none"}`,
      links: [{ from: id, to: ticket.id, how: "came_from" }],
    })
  }

  for (const { id: candidate, why, reading, waitsFor, readDays } of readingsDue(
    linesIn(rows),
    judge
  )) {
    if (waitsFor === "another judge") continue
    const id = `judge:${candidate}:${reading?.toString() ?? "new"}`
    if (isThere(id)) continue
    wanted.push({
      ...{ id, job: "judge", about: candidate },
      task: `${waitsFor === null ? "Read" : "Freeze again for the judge of today, then read"} the candidate ${candidate} (${why}). ${
        readDays.length === 0
          ? "It may read every day that no seal shuts."
          : `It may not read these days: ${spansOf(readDays)}.`
      }`,
    })
  }

  // Whoever began a reading ends it. This is for one that nobody has: a runner that died, or lines that came in alone.
  for (const { at, ids } of readingsUnderWay(linesIn(rows), judge)) {
    const id = `judge:started:${at.toString()}`
    const isCared = [...tickets.values()].some(
      (ticket) =>
        isOpen(ticket) &&
        ticket.body.hasBegun &&
        ticket.body.job === "judge" &&
        ids.includes(ticket.body.about ?? "")
    )
    if (at + LOOP.answerMs > now || isCared || isThere(id)) continue
    wanted.push({
      ...{ id, job: "judge", about: `started:${at.toString()}` },
      task: `A reading was started at ${new Date(at).toISOString()} and has no answer. Do the same start again, and write its lines down. It waits for: ${ids.join(", ")}`,
    })
  }

  const month = MONTH(now)
  const plants = `plants:${month}`
  if (
    new Date(now).getUTCDate() >= LOOP.plantsFromDay &&
    !isThere(plants) &&
    !hadPlants(rows, month)
  )
    wanted.push({
      ...{ id: plants, job: "judge", about: month },
      task: `No batch of ${month} held fakes and plants yet. Judge one now, made by makeBatch and checked by checkBatch, and write its check down as a row of the kind plant, with the form ${judge.form} and an id such as batch:${month}.`,
    })

  for (const idea of ideasIn(rows)) {
    const id = `test:${idea.id}`
    // One that is being tested still has no result. When its ticket is gone it would wait for one for ever.
    if (!["new", "testing"].includes(idea.state) || isThere(id)) continue
    wanted.push({
      ...{ id, job: "test", about: idea.id },
      task: `Run the test that can end this idea: ${cut(idea.body.killTest, LOOP.partLetters)} It ends when: ${cut(idea.body.killIf, LOOP.partLetters)}`,
      links: [{ from: idea.id, to: id, how: "tested_by" }],
    })
  }

  const open = [...tickets.values()].filter(isOpen)
  const tests = [
    ...open.filter(
      ({ body, state }) => body.job === "test" && state !== "asleep"
    ),
    ...wanted.filter(({ job }) => job === "test"),
  ]
  if (
    tests.length < LOOP.ideasAhead &&
    !open.some(({ body }) => body.job === "ideas")
  ) {
    const before = [...tickets.values()].filter(
      ({ body }) => body.job === "ideas"
    )
    wanted.push({
      ...{ id: `ideas:${(before.length + 1).toString()}`, job: "ideas" },
      about: null,
      task: "Come up with new ideas and write each down as a row of the kind idea. Look first whether its key was tried.",
    })
  }
  return wanted
}

/** Whether a batch with fakes and plants in it was checked in this month. Every batch of the judge has them. */
const hadPlants = (rows: readonly LedgerRow[], month: string): boolean =>
  rows
    .flatMap(({ kind, body }) =>
      kind === "plant"
        ? [body.check]
        : kind === "reading" && body.kind === "reading"
          ? [body.check]
          : []
    )
    .some((check) => check && check.fakes > 0 && MONTH(check.at) === month)

/* What a worker does with one */

const NOT_SAID: RunCost = { cost: null, usage: null }

/** The ticket with one more report in what its run has cost. What nobody said once stays unknown for the whole run. */
function withCost(ticket: Ticket, { cost, usage }: RunCost): Ticket {
  const before = ticket.body.spent ?? { cost: 0, usage: 0 }
  const plus = (a: number | null, b: number | null): number | null =>
    a === null || b === null ? null : a + b
  const spent = {
    cost: plus(before.cost, cost),
    usage: plus(before.usage, usage),
  }
  return { ...ticket, body: { ...ticket.body, spent } }
}

export const takeTicket = (
  ticket: Ticket,
  holder: string,
  now: number
): Draft =>
  ticketAfter(
    ticket,
    "leased",
    {
      ...{ hasBegun: true, runs: ticket.body.runs + 1, spent: null },
      lease: { holder, until: now + LOOP.leaseMs },
    },
    { by: holder, ...FREE }
  )

export interface Report {
  /** "working" keeps the lease for another `LOOP.leaseMs`. */
  how: "working" | "done" | "failed"
  /** For "failed": what went wrong. */
  error?: string
  /** Since its last report. Null when nobody said, which counts as the dearest known. */
  cost: number | null
  usage: number | null
  /** Ids of the rows that came out of it. */
  made?: readonly string[]
}

/** The next row of a ticket that a worker reports on, or why it is not taken. */
export function reportTicket(
  { rows }: LoopView,
  { id, holder }: { id: string; holder: string },
  { how, error, cost, usage, made = [] }: Report,
  judge: BookSettings,
  now: number
): Draft | string {
  const found = ticketsIn(rows).find((row) => row.id === id)
  const ticket = found && withCost(found, { cost, usage })
  if (!ticket) return `There is no ticket ${id}.`
  const { lease } = ticket.body
  if (lease?.holder !== holder)
    return `${holder} does not have the ticket ${id} any more. Its lease ran out, or it was given back. Take a new one.`
  const rest = { by: holder, cost, usage }
  const all = { made: [...new Set([...ticket.body.made, ...made])] }
  if (how === "working")
    return ticketAfter(
      ticket,
      "leased",
      { ...all, lease: { holder, until: now + LOOP.leaseMs } },
      rest
    )
  if (how === "failed")
    return failed(
      { ...ticket, body: { ...ticket.body, ...all } },
      error ?? "The worker did not say why.",
      now,
      rest
    )
  // Without this the next step would ask for the very same work again.
  const { job, about } = ticket.body
  const hasNoAnswer =
    job === "judge" &&
    readingsUnderWay(linesIn(rows), judge).some(
      ({ at, ids }) =>
        about === `started:${at.toString()}` || ids.includes(about ?? "")
    )
  if (hasNoAnswer)
    return "The reading that this ticket is about has started and has no answer yet. Write its lines down first. When it broke off, do the same start again."
  const isWanted =
    (job === "test" || job === "judge") &&
    wantedOf(
      rows.filter((row) => row.id !== id),
      judge,
      now
    ).some((one) => one.id === id)
  if (isWanted)
    return `The ledger still asks for what this ticket is about. Write down what came of it first: ${ticket.body.task}`
  return ticketAfter(ticket, "done", { ...all, failures: 0, error: null }, rest)
}
