/**
 * Which tickets there should be (`wantedOf`): a repair of each ticket that sleeps, the readings that the judge owes, its
 * batch of the month, and for each idea its critique, its test and the lesson from it. And one ticket for new ideas while
 * few tests wait. `loop.ts` writes them down.
 */
import type { BookSettings } from "./book"
import { ENGINES, nextEngine } from "./engines"
import type { Engine } from "./engines"
import { foundId, linesIn } from "./ledger"
import type { LedgerRow, Link, RowOf, TicketJob } from "./ledger"
import { ideasIn, ticketsIn } from "./loop"
import type { LoopView, Ticket } from "./loop"
import { readingsDue, readingsUnderWay } from "./readings-due"
import { LOOP } from "./settings"
import { canDo } from "./workers"
import type { Present } from "./workers"

const DAY = 86_400_000
const MONTH = (now: number): string => new Date(now).toISOString().slice(0, 7)

/** A ticket that should be there. */
export interface Wanted {
  id: string
  job: TicketJob
  about: string | null
  /** For `ideas`. */
  engine?: string
  task: string
  links?: readonly Link[]
}

export const isOpen = ({ state }: Ticket): boolean =>
  state === "waiting" || state === "leased" || state === "asleep"

export const repairOf = ({ id }: Ticket): string => `repair:${id}`
const testOf = (idea: string): string => `test:${idea}`
const critiqueOf = (idea: string): string => `critique:${idea}`

/** So that a ticket can never be too long to be written, whatever came in with the rows that it is about. */
export const cut = (text: string, most: number): string =>
  text.length <= most
    ? text
    : // Half a letter of two parts is no text, and the database refuses it.
      `${text.slice(0, most).replace(/[\uD800-\uDBFF]$/, "")} [cut]`

/** Who asked for a ticket lately, and who wrote which idea. */
export interface Around {
  there: readonly Present[]
  authors: LoopView["authors"]
}
const NOBODY: Around = { there: [], authors: [] }

/**
 * Nobody is the critic of an idea of their own. The newest row of an idea does not say whose it is: the loop writes one
 * when it wakes the idea.
 */
export const isAuthor = (
  authors: LoopView["authors"],
  idea: string | null,
  name: string
): boolean => authors.some(({ id, by }) => id === idea && by === name)

/**
 * Whether somebody should look for the cheapest test of this idea before it is run: it is new, a model wrote it, and
 * somebody is there who can do it and is not its author. Without one the test goes on with what the author said, and also
 * when nobody took the critique for `LOOP.critiqueMs`: one that asks for tickets may still never take this one.
 */
const isForCritic = (
  { id, state, body }: RowOf<"idea">,
  rows: readonly LedgerRow[],
  { there, authors }: Around,
  now: number
): boolean =>
  state === "new" &&
  (ENGINES.find(({ name }) => name === body.engine)?.needsModel ?? true) &&
  !rows.some(
    (row) =>
      row.id === foundId(id) ||
      (row.id === critiqueOf(id) &&
        row.state === "waiting" &&
        row.ts + LOOP.critiqueMs <= now)
  ) &&
  there.some(
    (one) => !isAuthor(authors, id, one.name) && canDo(one, { job: "critique" })
  )

/** Whose turn it is to have ideas, among the engines that somebody who is there can work for. */
function engineFor(
  rows: readonly LedgerRow[],
  there: readonly Present[]
): Engine | null {
  const can = ({ name: engine }: Engine): boolean =>
    there.some((one) => canDo(one, { job: "ideas", engine }))
  const ofSomebody = ENGINES.filter(can)
  const had = ticketsIn(rows)
    .filter(({ body }) => body.job === "ideas")
    .map(({ id, body }) => ({ at: Number(id.split(":")[1]), body }))
    .sort((a, b) => a.at - b.at)
  return nextEngine(
    // While nobody has asked yet, the first one who does will most likely be a session.
    ofSomebody.length > 0
      ? ofSomebody
      : ENGINES.filter(({ needsModel }) => needsModel),
    ideasIn(rows),
    had.flatMap(({ body }) => body.engine ?? [])
  )
}

/**
 * Whether a ticket that waits is for nothing by now. What somebody has begun is kept where a part of the work may be
 * there: a critique and ideas have none.
 */
export function isVain(
  { id, state, body }: Ticket,
  rows: readonly LedgerRow[],
  needed: ReadonlySet<string>,
  around: Around,
  now: number
): boolean {
  if (state !== "waiting") return false
  const { job, about, hasBegun } = body
  if (job === "test" || job === "judge" || job === "learn")
    return !hasBegun && !needed.has(id)
  if (job === "critique") {
    const idea = ideasIn(rows).find((row) => row.id === about)
    const isTested = ticketsIn(rows).some(
      (ticket) => ticket.id === testOf(about ?? "") && isOpen(ticket)
    )
    return !idea || isTested || !isForCritic(idea, rows, around, now)
  }
  // Nobody who is there can work for this engine, and for another one somebody could.
  const canHaveIdeas = (engine?: string): boolean =>
    around.there.some((one) =>
      engine === undefined
        ? one.jobs.includes("ideas")
        : canDo(one, { job: "ideas", engine })
    )
  return (
    job === "ideas" &&
    body.engine !== undefined &&
    canHaveIdeas() &&
    !canHaveIdeas(body.engine)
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
export function wantedOf(
  rows: readonly LedgerRow[],
  judge: BookSettings,
  now: number,
  around: Around = NOBODY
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
    const id = testOf(idea.id)
    // One that is being tested still has no result. When its ticket is gone it would wait for one for ever.
    if (!["new", "testing"].includes(idea.state) || isThere(id)) continue
    const critique = tickets.get(critiqueOf(idea.id))
    if (isForCritic(idea, rows, around, now)) {
      if (!critique || critique.state === "dropped")
        wanted.push({
          ...{ id: critiqueOf(idea.id), job: "critique", about: idea.id },
          task: "Name the cheapest test that can end this idea, the result that ends it, and how many days of data it needs. When the author's test is already the cheapest one, give it back.",
          links: [{ from: critiqueOf(idea.id), to: idea.id, how: "came_from" }],
        })
      // A critique that fails again and again keeps no idea from its test.
      if (!critique || !["done", "asleep"].includes(critique.state)) continue
    }
    wanted.push({
      ...{ id, job: "test", about: idea.id },
      task: `Run the test that can end this idea: ${cut(idea.body.killTest, LOOP.partLetters)} It ends when: ${cut(idea.body.killIf, LOOP.partLetters)}`,
      links: [{ from: idea.id, to: id, how: "tested_by" }],
    })
  }

  for (const idea of ideasIn(rows)) {
    const id = `learn:${idea.id}`
    const before = tickets.get(id)
    if (
      !["dead", "probation", "proven"].includes(idea.state) ||
      !rows.some((row) => row.id === foundId(idea.id)) ||
      (before && (isOpen(before) || before.place > idea.place))
    )
      continue
    wanted.push({
      ...{ id, job: "learn", about: idea.id },
      task: "Say what somebody has to know who has an idea like this one, and which new ideas follow from what was found.",
      links: [{ from: id, to: idea.id, how: "came_from" }],
    })
  }

  const open = [...tickets.values()].filter(isOpen)
  // An idea that waits for its critique waits for its test too.
  const isAhead = (job: TicketJob): boolean =>
    job === "test" || job === "critique"
  const tests = [
    ...open.filter(
      ({ body, state }) => isAhead(body.job) && state !== "asleep"
    ),
    ...wanted.filter(({ job }) => isAhead(job)),
  ]
  if (
    tests.length < LOOP.ideasAhead &&
    !open.some(({ body }) => body.job === "ideas")
  ) {
    const before = [...tickets.values()].filter(
      ({ body }) => body.job === "ideas"
    )
    const engine = engineFor(rows, around.there)
    wanted.push({
      ...{ id: `ideas:${(before.length + 1).toString()}`, job: "ideas" },
      ...{ about: null, ...(engine && { engine: engine.name }) },
      task: "Come up with new ideas from your starting point. Each says what the edge is, who pays for it and the cheapest test that ends it.",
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
