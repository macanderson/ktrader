/**
 * Which ticket of the factory goes out next (`loop.ts`), and what may still be spent: repairs first, then the judge, a
 * test that somebody has begun, the best new idea, and new ideas last. And when the factory stands still (`idleOf`).
 */
import { passedOf } from "./engines"
import { TICKET_JOBS } from "./ledger"
import type { IdeaBody, RowOf, RunCost, TicketJob } from "./ledger"
import { ideasIn, ticketsIn } from "./loop"
import type { Budget, LoopView, LoopWish, Spender, Ticket } from "./loop"
import { LOOP } from "./settings"
import { canDo, needsModel } from "./workers"
import type { WorkerCan } from "./workers"

/* The money */

const LIMITS = ["dayCost", "monthCost", "dayUsage", "monthUsage"] as const
const partOf = (name: keyof Budget): keyof RunCost =>
  name.endsWith("Cost") ? "cost" : "usage"

export interface BudgetState {
  /** With what nobody said counted as the dearest of its kind. */
  spent: Record<keyof Budget, number>
  /** What one more ticket of each job may cost, and the limits that it could pass. Then only repairs and the judge go on. */
  next: Record<TicketJob, Price & { near: (keyof Budget)[] }>
}
interface Price {
  cost: number
  usage: number
}

/**
 * What a run of this kind is taken to cost before anybody knows: the dearest of its kind in the last `LOOP.dearestMs`. An
 * old one is forgotten, or one that cost more than a limit would keep every later one in for ever. With none to go by
 * it is `LOOP.assumed`, and never more than a limit: one that is smaller would let nothing out, and nothing would be learned.
 */
function priceOf({ dearest }: LoopView, budget: Budget, who: Spender): Price {
  const price = (part: keyof RunCost): number =>
    dearest[who]?.[part] ??
    Math.max(
      1,
      Math.min(
        LOOP.assumed[part],
        ...LIMITS.flatMap((name) =>
          partOf(name) === part ? [budget[name] ?? Infinity] : []
        )
      )
    )
  return { cost: price("cost"), usage: price("usage") }
}

/**
 * What was spent, and what may still go out. A limit holds as long as no ticket costs more than the dearest of its job so
 * far: what is out is never taken back for its cost.
 */
export function budgetOf(view: LoopView, budget: Budget): BudgetState {
  const prices = Object.fromEntries(
    ([...TICKET_JOBS, "row"] as const).map((who) => [
      who,
      priceOf(view, budget, who),
    ])
  ) as Record<Spender, Price>
  const spent = Object.fromEntries(
    LIMITS.map((name) => [
      name,
      Object.entries(view.spent[name].unsaid).reduce(
        (sum, [who, runs]) => sum + runs * prices[who as Spender][partOf(name)],
        view.spent[name].sum
      ),
    ])
  ) as Record<keyof Budget, number>
  const near = (job: TicketJob): (keyof Budget)[] =>
    LIMITS.filter((name) => {
      const most = budget[name]
      const part = partOf(name)
      return (
        most !== null &&
        spent[name] + openOf(view, prices, part) + prices[job][part] > most
      )
    })
  return {
    spent,
    next: Object.fromEntries(
      TICKET_JOBS.map((job) => [job, { ...prices[job], near: near(job) }])
    ) as BudgetState["next"],
  }
}

/** What the tickets that are out may still spend: it is not in the ledger yet. */
const openOf = (
  { rows }: LoopView,
  prices: Record<TicketJob, Price>,
  part: keyof RunCost
): number =>
  ticketsIn(rows)
    .filter(({ state }) => state === "leased")
    .reduce((sum, { body: { job, spent } }) => {
      const soFar = spent?.[part] ?? 0
      return sum + Math.max(0, prices[job][part] - soFar)
    }, 0)

/* Which ticket is next */

/** What goes on when the money is nearly spent: a broken part and a false result cost more. */
const ALWAYS: readonly TicketJob[] = ["repair", "judge"]

/**
 * How likely an idea holds, by the record of its engine and of its kind of payer and not by its author's word. Each of
 * the two starts from `LOOP.prior`, and the two count the same. An idea that sleeps has been tried and has not passed.
 */
export function chanceOf(
  idea: Pick<IdeaBody, "engine" | "payer">,
  ideas: readonly RowOf<"idea">[]
): number {
  return Math.sqrt(
    passedOf(ideas, ({ engine }) => engine === idea.engine) *
      passedOf(ideas, ({ payer }) => payer === idea.payer)
  )
}

/**
 * How likely its test sees the edge when it is as large as its author says. A contract at the middle of its prices wins
 * or loses 50 cents, which is the most noise there is, and the test asks for 1.645 errors: one false one in twenty.
 */
export function powerOf({
  paysCents,
  tradesADay,
  testDays,
}: Pick<IdeaBody, "paysCents" | "tradesADay" | "testDays">): number {
  const errors = (paysCents * Math.sqrt(tradesADay * testDays)) / 50
  return shareBelow(errors - 1.645)
}

/** The normal distribution, to 0.00001: Abramowitz and Stegun, 26.2.16. */
function shareBelow(errors: number): number {
  const t = 1 / (1 + 0.33267 * Math.abs(errors))
  const above =
    (Math.exp((-errors * errors) / 2) / Math.sqrt(2 * Math.PI)) *
    t *
    (0.4361836 + t * (-0.1201676 + t * 0.937298))
  return errors > 0 ? 1 - above : above
}

/** Chance times power for each day that the test needs. Days stand for its cost: data and computing grow with them. */
export const worthOf = (
  { body }: RowOf<"idea">,
  ideas: readonly RowOf<"idea">[]
): number => (chanceOf(body, ideas) * powerOf(body)) / body.testDays

/** Who asks for a ticket. Left out, it can do everything and has written nothing. */
export interface Asking {
  name?: string
  can?: WorkerCan
}

/**
 * The best ticket that waits, for a worker that wants to do one of `jobs`. Null when none may go out now. Nobody is the
 * critic of an idea that it wrote itself.
 */
export function pickTicket(
  view: LoopView,
  { isOn, workers, budget }: LoopWish,
  jobs: readonly TicketJob[] = TICKET_JOBS,
  { name, can }: Asking = {}
): Ticket | null {
  if (!isOn) return null
  const tickets = ticketsIn(view.rows)
  const ideas = ideasIn(view.rows)
  const { next } = budgetOf(view, budget)
  const withModel = tickets.filter(
    ({ state, body }) => state === "leased" && needsModel(body)
  ).length
  const worth = (ticket: Ticket): number => {
    const idea = ideas.find(({ id }) => id === ticket.body.about)
    return idea ? worthOf(idea, ideas) : 0
  }
  const [best] = tickets
    .filter(
      ({ state, body }) =>
        state === "waiting" &&
        jobs.includes(body.job) &&
        (can === undefined || canDo(can, body)) &&
        (next[body.job].near.length === 0 || ALWAYS.includes(body.job)) &&
        (withModel < workers || !needsModel(body)) &&
        !(body.job === "critique" && isBy(ideas, body.about, name))
    )
    .map((ticket) => ({ ticket, worth: worth(ticket) }))
    .sort(
      (a, b) =>
        TICKET_JOBS.indexOf(a.ticket.body.job) -
          TICKET_JOBS.indexOf(b.ticket.body.job) ||
        Number(b.ticket.body.hasBegun) - Number(a.ticket.body.hasBegun) ||
        b.worth - a.worth ||
        a.ticket.place - b.ticket.place
    )
  return best?.ticket ?? null
}

const isBy = (
  ideas: readonly RowOf<"idea">[],
  about: string | null,
  name: string | undefined
): boolean =>
  name !== undefined && ideas.some(({ id, by }) => id === about && by === name)

/**
 * What a run of this job may spend: what is left of the limits beside what is out. Null is no limit: none is set, or it is
 * a job that goes on also when the money is nearly spent.
 */
export function limitOf(
  view: LoopView,
  budget: Budget,
  job: TicketJob
): RunCost {
  const { spent, next } = budgetOf(view, budget)
  const left = (part: keyof RunCost): number | null => {
    const rooms = LIMITS.flatMap((name) => {
      const most = budget[name]
      if (most === null || partOf(name) !== part) return []
      const out = openOf(view, next, part)
      return [Math.max(0, most - spent[name] - out)]
    })
    return ALWAYS.includes(job) || rooms.length === 0
      ? null
      : Math.min(...rooms)
  }
  return { cost: left("cost"), usage: left("usage") }
}

/* When it stands still */

const HOUR = 3_600_000
const DAY = 24 * HOUR

/** What is wrong with the factory as a whole, a sentence each. Nothing is late before it was on for that long. */
export function idleOf(
  view: LoopView,
  { onSince, budget }: { onSince: number; budget: Budget },
  now: number
): string[] {
  const { rows, last } = view
  const { next } = budgetOf(view, budget)
  /** A limit that holds the work up is the first thing to look at. */
  const held = (job: TicketJob): string =>
    next[job].near.length === 0
      ? ""
      : ` One more could pass the limit ${next[job].near.join(" and ")}, so none goes out.`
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
          `The factory has finished no test for more than ${(LOOP.idleTestMs / HOUR).toString()} hours.${held("test")}${why}`,
        ]
      : []),
    ...(isOld(last.idea, LOOP.idleIdeaMs)
      ? [
          `The factory has had no new idea for more than ${(LOOP.idleIdeaMs / DAY).toString()} days.${held("ideas")}`,
        ]
      : []),
  ]
}
