/** A ledger in memory with the loop on top, for its tests: each `step` writes what the loop says and time goes on. */
import { nextRows } from "../ledger-chain"
import { isKind } from "../ledger"
import type { Draft, LedgerRow, Link } from "../ledger"
import { reportTicket, stepOf, takeTicket } from "../loop"
import type { LoopView, LoopWish, Report, Spent } from "../loop"
import { pickTicket } from "../loop-pick"
import { PROGRAM_BATCH, PROGRAM_JUDGE_FORM } from "../settings"

export const JUDGE = { form: PROGRAM_JUDGE_FORM, ...PROGRAM_BATCH }
export const ON: LoopWish = {
  ...{ isOn: true, workers: 2 },
  budget: { dayCost: null, monthCost: null, dayUsage: null, monthUsage: null },
}

/** What the store answers, worked out from every row. `packages/db` does the same in SQL. */
export function viewOf(rows: readonly LedgerRow[], now: number): LoopView {
  const since = (length: number, what: "cost" | "usage"): Spent => {
    const from = new Date(now).toISOString().slice(0, length)
    const values = rows
      .filter(({ ts }) => new Date(ts).toISOString().startsWith(from))
      .map((row) => row[what])
    return {
      sum: values.reduce<number>((sum, one) => sum + (one ?? 0), 0),
      unsaid: values.filter((one) => one === null).length,
    }
  }
  const most = (what: "cost" | "usage"): number | null =>
    Math.max(0, ...rows.map((row) => row[what] ?? 0)) || null
  const last = (fits: (row: LedgerRow) => boolean): number | null =>
    rows.findLast(fits)?.ts ?? null
  return {
    rows: [...new Map(rows.map((row) => [row.id, row])).values()],
    spent: {
      ...{ dayCost: since(10, "cost"), monthCost: since(7, "cost") },
      ...{ dayUsage: since(10, "usage"), monthUsage: since(7, "usage") },
    },
    dearest: { cost: most("cost"), usage: most("usage") },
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
    step(): string[] {
      const steps = stepOf(view(), JUDGE, now)
      write(...steps.map(({ draft }) => draft))
      links.push(...steps.flatMap((one) => one.links))
      return steps.map(({ draft }) => `${draft.id} ${draft.state}`)
    },
    /** A worker asks for a ticket. */
    take(
      holder = "worker-1",
      wish = ON,
      jobs?: Parameters<typeof pickTicket>[2]
    ) {
      const ticket = pickTicket(view(), wish, jobs)
      if (ticket) write(takeTicket(ticket, holder, now))
      return ticket?.id ?? null
    },
    /** Answers why it was not taken, or null. */
    report(id: string, report: Report, holder = "worker-1"): string | null {
      const draft = reportTicket(view(), { id, holder }, report, JUDGE, now)
      if (typeof draft === "string") return draft
      write(draft)
      return null
    },
    /** What a thing is now. */
    of: (id: string): LedgerRow | undefined =>
      rows.findLast((row) => row.id === id),
  }
}
