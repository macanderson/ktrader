/**
 * One ticket from start to end, for a worker of any kind: take it, read what it is about, do it, and give back its form.
 * What does the work is an argument, so a session, a program without a model and the stand-in of a test go the same way.
 * It reaches the factory through the capabilities alone. `worker-cli.ts` runs it at a terminal.
 */
import type { TicketJob } from "@ktrader/core/factory/ledger"
import { LOOP } from "@ktrader/core/factory/settings"
import type { Work } from "@ktrader/core/factory/ticket-work"
import type { WorkerKind } from "@ktrader/core/factory/workers"

/** Calls a capability. Throws `Refused` with its words when it says no, and anything else when nobody knows what came of it. */
export type Call = (name: string, input: object) => Promise<unknown>
export class Refused extends Error {}
/** `factory_take` has none. */
export class NoTicket extends Refused {}

export interface Worked {
  /** In the form of the ticket. Left out for the judge, whose lines are its answer. */
  answer?: unknown
  /** Ids of rows that were written for it. */
  made?: string[]
  /** In millionths of a dollar and in tokens. Null when nobody knows. */
  cost: number | null
  usage: number | null
}
export interface Worker {
  kind: WorkerKind
  /** Left out, everything that its kind can do. */
  jobs?: readonly TicketJob[]
  /** What it throws is why the ticket failed. */
  work: (work: Work) => Promise<Worked>
  /** Calls `beat` again and again until what it gives back is called. */
  every: (ms: number, beat: () => void) => () => void
}
export interface Ended {
  id: string
  job: TicketJob
  /** What `factory_report` said, also when it took nothing because the ticket is somebody else's by now. */
  says: string
}

const saidIn = (answer: unknown): string =>
  typeof answer === "object" && answer !== null && "done" in answer
    ? String(answer.done)
    : ""

const amountIn = (said: number | null): number | null =>
  Number.isSafeInteger(said) && Number(said) >= 0 ? said : null

/** Null when no ticket may go out now. */
export async function workOnce(
  call: Call,
  { kind, jobs, work: doIt, every }: Worker
): Promise<Ended | null> {
  let taken: unknown
  try {
    taken = await call("factory_take", { kind, ...(jobs && { jobs }) })
  } catch (error) {
    if (error instanceof NoTicket) return null
    throw error
  }
  const id = /The ticket (\S+) is yours/.exec(saidIn(taken))?.[1]
  if (id === undefined)
    throw new Error(`factory_take named no ticket: ${saidIn(taken)}`)
  const report = async (input: object): Promise<string> =>
    saidIn(await call("factory_report", { id, ...input }))
  const { work } = (await call("factory_read", { id })) as { work: Work }

  // It spent something by now, and says how much at the end. When it dies first the loop counts the dearest known.
  const stop = every(LOOP.leaseMs / 3, () => {
    report({ how: "working", cost: 0, usage: 0 }).catch(() => {
      // The lease ran out or the network did. The last report says which.
    })
  })
  const { job } = work
  /** Gives the ticket back. Only whoever has the ticket can, so a refusal means that it is gone. */
  const giveBack = async (
    error: unknown,
    spent: Pick<Worked, "cost" | "usage">
  ): Promise<Ended> => {
    const words = error instanceof Error ? error.message : String(error)
    try {
      const says = await report({
        ...{
          how: "failed",
          error: words.trim().slice(0, 4_000) || "No words.",
        },
        // What it cost can be the very thing that was refused.
        ...{ cost: amountIn(spent.cost), usage: amountIn(spent.usage) },
      })
      return { id, job, says }
    } catch (again) {
      if (again instanceof Refused) return { id, job, says: again.message }
      throw again
    }
  }
  let worked: Worked
  try {
    worked = await doIt(work)
  } catch (error) {
    stop()
    return giveBack(error, { cost: null, usage: null })
  }
  stop()
  try {
    return { id, job, says: await report({ how: "done", ...worked }) }
  } catch (error) {
    // Nothing of a refused report is written, so the next worker has to hear why, and the cost is not known yet.
    if (error instanceof Refused) return giveBack(error, worked)
    throw error
  }
}
