/**
 * The loop of the factory: which work there is, who has it, and what may be spent. Code runs it and no model. All that
 * it knows is in the ledger (`ledger.ts`), so any worker and any run of it may die at any moment.
 *
 * It hands out tickets and nothing else. It never starts, stops or changes a bot and knows none: an agent does that
 * through a capability, as an act of its own. `packages/live/src/jobs/factory.test.ts` holds it to that.
 *
 * In this order: what it is told (`LoopWish`) and what it sees (`LoopView`), one step of it (`stepOf`: leases that ran
 * out, sleepers, tickets that are missing, readings in doubt), what a worker does with a ticket (`takeTicket`,
 * `reportTicket`), and when it stands still (`idleOf`). Which ticket is next, and the money: `loop-pick.ts`.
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
  TicketBody,
  TicketJob,
  Wake,
} from "./ledger"
import { readingsDue } from "./readings-due"
import { LOOP } from "./settings"

const HOUR = 3_600_000
const DAY = 24 * HOUR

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

/** What was spent in a time. `unsaid`: rows for which nobody said it. */
export interface Spent {
  sum: number
  unsaid: number
}
export interface LoopView {
  /** The newest row of everything there is. */
  rows: readonly LedgerRow[]
  spent: Record<keyof Budget, Spent>
  /** The most that one row has ever cost. Null when nobody ever said. */
  dearest: { cost: number | null; usage: number | null }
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

/* One step */

const MONTH = (now: number): string => new Date(now).toISOString().slice(0, 7)

/** What failed once more: back in the queue, or asleep when that is too often. */
function failed(
  ticket: Ticket,
  error: string,
  now: number,
  rest?: Pick<Draft, "by" | "cost" | "usage">
): Draft {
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
  { rows }: LoopView,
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
          ticket,
          `${lease.holder} said nothing until its lease ran out.`,
          now,
          {
            ...{ by: LOOP_NAME, cost: null, usage: null },
          }
        )
      )
    if (sleep && hasCome(sleep.wake, ticket, byId, now))
      // It gets one try. Failing again sends it back to sleep.
      write(ticketAfter(ticket, "waiting", { failures: LOOP.failures - 1 }))
  }
  for (const idea of ideasIn(rows))
    if (idea.body.sleep && hasCome(idea.body.sleep.wake, idea, byId, now))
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
          ...{ job, about, task, hasBegun: false, failures: 0, error: null },
          ...{ lease: null, sleep: null, made: [] },
        },
        ...{ by: LOOP_NAME, ...FREE },
      },
      links
    )
  }
  return steps
}

/** Whether what a sleeper waits for has come. Another row counts from when it got there after the sleeper lay down. */
function hasCome(
  wake: Wake | null,
  sleeper: LedgerRow,
  byId: ReadonlyMap<string, LedgerRow>,
  now: number
): boolean {
  if (wake === null) return false
  if ("at" in wake) return wake.at <= now
  const row = byId.get(wake.row)
  return row?.state === wake.state && row.place > sleeper.place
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
          : `It may not read these days: ${readDays.map((day) => new Date(day).toISOString().slice(0, 10)).join(", ")}.`
      }`,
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
      task: `No batch of ${month} held fakes and plants yet. Judge one now, made by makeBatch and checked by checkBatch, and write its check down as a row of the kind plant.`,
    })

  for (const idea of ideasIn(rows)) {
    const id = `test:${idea.id}`
    if (idea.state !== "new" || isThere(id)) continue
    wanted.push({
      ...{ id, job: "test", about: idea.id },
      task: `Run the test that can end this idea: ${idea.body.killTest} It ends when: ${idea.body.killIf}`,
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

export const takeTicket = (
  ticket: Ticket,
  holder: string,
  now: number
): Draft =>
  ticketAfter(
    ticket,
    "leased",
    { hasBegun: true, lease: { holder, until: now + LOOP.leaseMs } },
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
  const ticket = ticketsIn(rows).find((row) => row.id === id)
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
  const { job } = ticket.body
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

/* When it stands still */

/** What is wrong with the factory as a whole, a sentence each. Nothing is late before it was on for that long. */
export function idleOf(
  { rows, last }: LoopView,
  onSince: number,
  now: number
): string[] {
  const isOld = (ts: number | null, most: number): boolean =>
    now - Math.max(onSince, ts ?? 0) > most
  const asleep = ticketsIn(rows).filter(({ state }) => state === "asleep")
  const why =
    asleep.length === 0
      ? ""
      : ` Tickets that failed too often: ${asleep
          .slice(0, 5)
          .map(({ id, body }) => `${id} (${body.error ?? "no error"})`)
          .join(", ")}.`
  return [
    ...(isOld(last.test, LOOP.idleTestMs)
      ? [
          `The factory has finished no test for more than ${(LOOP.idleTestMs / HOUR).toString()} hours.${why}`,
        ]
      : []),
    ...(isOld(last.idea, LOOP.idleIdeaMs)
      ? [
          `The factory has had no new idea for more than ${(LOOP.idleIdeaMs / DAY).toString()} days.`,
        ]
      : []),
  ]
}
