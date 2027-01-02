/** A ledger in memory with the loop on top, for its tests: each `step` writes what the loop says and time goes on. */
import { nextRows } from "../ledger-chain"
import { isKind } from "../ledger"
import type { Draft, LedgerRow, Link, RunCost } from "../ledger"
import { reportTicket, stepOf, takeTicket, waitsFor } from "../loop"
import type { LoopView, LoopWish, Report, Spender, Spent } from "../loop"
import { answerTicket } from "../loop-answer"
import { limitOf, pickTicket } from "../loop-pick"
import { BOOK, LOOP } from "../settings"
import { workOf } from "../ticket-work"
import type { Present, WorkerCan } from "../workers"

export const ON: LoopWish = {
  ...{ isOn: true, workers: 2 },
  budget: { dayCost: null, monthCost: null, dayUsage: null, monthUsage: null },
}

const spenderOf = (row: LedgerRow): Spender =>
  isKind(row, "ticket") ? row.body.job : "row"

/** What the store answers, worked out from every row. `packages/db` does the same in SQL. */
export function viewOf(rows: readonly LedgerRow[], now: number): LoopView {
  const since = (length: number, what: keyof RunCost): Spent => {
    const from = new Date(now).toISOString().slice(0, length)
    const all = rows.filter(({ ts }) =>
      new Date(ts).toISOString().startsWith(from)
    )
    const runs = new Map(
      all
        .filter((row) => row[what] === null)
        .map((row) => [
          isKind(row, "ticket")
            ? `${row.id} ${row.body.runs.toString()}`
            : row.place.toString(),
          spenderOf(row),
        ])
    )
    const unsaid: Spent["unsaid"] = {}
    for (const who of runs.values()) unsaid[who] = (unsaid[who] ?? 0) + 1
    return { sum: all.reduce((sum, row) => sum + (row[what] ?? 0), 0), unsaid }
  }
  const dearest: LoopView["dearest"] = {}
  for (const row of rows) {
    if (row.ts < now - LOOP.dearestMs) continue
    const most = (dearest[spenderOf(row)] ??= { cost: null, usage: null })
    for (const what of ["cost", "usage"] as const) {
      const one = isKind(row, "ticket") ? row.body.spent?.[what] : row[what]
      // What is under way, or is no ticket, and has cost nothing says nothing about the next one.
      const says = isKind(row, "ticket") && row.state !== "leased" ? 0 : 1
      if (one != null && one >= says)
        most[what] = Math.max(most[what] ?? 0, one)
    }
  }
  const newest = [...new Map(rows.map((row) => [row.id, row])).values()]
  const awaited = new Set(newest.flatMap((row) => waitsFor(row)?.row ?? []))
  const got = new Map(
    rows
      .filter(({ id }) => awaited.has(id))
      .map(({ id, state, place }) => [`${id} ${state}`, { id, state, place }])
  )
  const last = (fits: (row: LedgerRow) => boolean): number | null =>
    rows.findLast(fits)?.ts ?? null
  return {
    rows: newest,
    spent: {
      ...{ dayCost: since(10, "cost"), monthCost: since(7, "cost") },
      ...{ dayUsage: since(10, "usage"), monthUsage: since(7, "usage") },
    },
    dearest,
    got: [...got.values()],
    authors: [
      ...new Map(
        rows
          .filter(
            (row) =>
              isKind(row, "idea") && (row.rev === 1 || row.state === "new")
          )
          .map(({ id, by }) => [`${id} ${by}`, { id, by }])
      ).values(),
    ],
    last: {
      test: last(
        (row) =>
          isKind(row, "ticket") &&
          row.state === "done" &&
          row.body.job === "test"
      ),
      idea: last((row) => isKind(row, "idea") && row.rev === 1),
    },
  }
}

export function madeUpLoop(start: number) {
  const rows: LedgerRow[] = []
  const links: Link[] = []
  let now = start
  const write = (...drafts: Draft[]): void =>
    void rows.push(...nextRows(rows.at(-1) ?? null, drafts, now))
  const view = (): LoopView => viewOf(rows, now)
  return {
    rows,
    links,
    write,
    view,
    now: () => now,
    wait: (ms: number): void => void (now += ms),
    /** One run of the loop. Answers the ids of what it wrote. */
    step(there: readonly Present[] = []): string[] {
      const steps = stepOf(view(), BOOK, now, there)
      write(...steps.map(({ draft }) => draft))
      links.push(...steps.flatMap((one) => one.links))
      return steps.map(({ draft }) => `${draft.id} ${draft.state}`)
    },
    /** A worker asks for a ticket. */
    take(
      holder = "worker-1",
      wish = ON,
      jobs?: Parameters<typeof pickTicket>[2],
      can?: WorkerCan
    ) {
      const asking = { name: holder, ...(can && { can }) }
      const ticket = pickTicket(view(), wish, jobs, asking)
      if (ticket)
        write(
          takeTicket(
            ticket,
            holder,
            now,
            limitOf(view(), wish.budget, ticket.body.job)
          )
        )
      return ticket?.id ?? null
    },
    /** Answers why it was not taken, or null. */
    report(id: string, report: Report, holder = "worker-1"): string | null {
      const draft = reportTicket(view(), { id, holder }, report, BOOK, now)
      if (typeof draft === "string") return draft
      write(draft)
      return null
    },
    /** Ends a ticket with an answer in its form. Answers what the worker hears: nothing when all is well. */
    answer(
      id: string,
      answer: unknown,
      holder = "worker-1",
      cost: RunCost = { cost: 1_000, usage: 10 }
    ): string[] {
      const report = { how: "done", ...cost, answer } as const
      const said = answerTicket(view(), { id, holder }, report, BOOK, now)
      if (typeof said === "string") return [said]
      write(...said.steps.map(({ draft }) => draft))
      links.push(...said.steps.flatMap((one) => one.links))
      return said.says
    },
    /** What a worker is told about its ticket. */
    workOf(id: string) {
      const row = rows.findLast((one) => one.id === id)
      if (!row || !isKind(row, "ticket")) throw new Error(`no ticket ${id}`)
      return workOf(row, view().rows)
    },
    /** What a thing is now. */
    of: (id: string): LedgerRow | undefined =>
      rows.findLast((row) => row.id === id),
  }
}
