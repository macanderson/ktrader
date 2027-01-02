/**
 * Which ticket of the factory goes out next (`loop.ts`), and what may still be spent: repairs first, then the judge, a
 * test that somebody has begun, the best new idea, and new ideas last.
 */
import { TICKET_JOBS } from "./ledger"
import type { IdeaBody, RowOf, TicketJob } from "./ledger"
import { ideasIn, ticketsIn } from "./loop"
import type { Budget, LoopView, LoopWish, Ticket } from "./loop"
import { LOOP } from "./settings"

/* The money */

export interface BudgetState {
  /** With what nobody said counted as the dearest known. */
  spent: Record<keyof Budget, number>
  /** What one more ticket may cost: the dearest known. */
  next: { cost: number; usage: number }
  /** The limits that one more ticket could pass. Then only repairs and the judge go on. */
  near: (keyof Budget)[]
}

/** @param out Tickets that are out now. What they spend is not in the ledger yet. */
export function budgetOf(
  { spent, dearest, rows }: LoopView,
  budget: Budget
): BudgetState {
  const out = ticketsIn(rows).filter(({ state }) => state === "leased").length
  const next = {
    cost: dearest.cost ?? LOOP.assumed.cost,
    usage: dearest.usage ?? LOOP.assumed.usage,
  }
  const names = ["dayCost", "monthCost", "dayUsage", "monthUsage"] as const
  const each = (name: keyof Budget): number =>
    name.endsWith("Cost") ? next.cost : next.usage
  const sums = Object.fromEntries(
    names.map((name) => [
      name,
      spent[name].sum + spent[name].unsaid * each(name),
    ])
  ) as Record<keyof Budget, number>
  return {
    spent: sums,
    next,
    near: names.filter((name) => {
      const most = budget[name]
      return most !== null && sums[name] + (out + 1) * each(name) > most
    }),
  }
}

/* Which ticket is next */

/** These need a model. The others are run by code. */
const NEEDS_MODEL: readonly TicketJob[] = ["repair", "ideas"]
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
  const share = (fits: (body: IdeaBody) => boolean): number => {
    const tried = ideas.filter(
      ({ state, body }) => state !== "new" && state !== "testing" && fits(body)
    )
    const passed = tried.filter(
      ({ state }) => state !== "dead" && state !== "asleep"
    )
    return (
      (passed.length + LOOP.prior.passed) / (tried.length + LOOP.prior.tried)
    )
  }
  return Math.sqrt(
    share(({ engine }) => engine === idea.engine) *
      share(({ payer }) => payer === idea.payer)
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

/** The best ticket that waits, for a worker that can do `jobs`. Null when none may go out now. */
export function pickTicket(
  view: LoopView,
  { isOn, workers, budget }: LoopWish,
  jobs: readonly TicketJob[] = TICKET_JOBS
): Ticket | null {
  if (!isOn) return null
  const tickets = ticketsIn(view.rows)
  const ideas = ideasIn(view.rows)
  const isNear = budgetOf(view, budget).near.length > 0
  const withModel = tickets.filter(
    ({ state, body }) => state === "leased" && NEEDS_MODEL.includes(body.job)
  ).length
  const worth = (ticket: Ticket): number => {
    const idea = ideas.find(({ id }) => id === ticket.body.about)
    return idea ? worthOf(idea, ideas) : 0
  }
  const [best] = tickets
    .filter(
      ({ state, body: { job } }) =>
        state === "waiting" &&
        jobs.includes(job) &&
        (!isNear || ALWAYS.includes(job)) &&
        (withModel < workers || !NEEDS_MODEL.includes(job))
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
