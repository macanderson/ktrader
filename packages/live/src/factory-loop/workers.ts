/**
 * Which workers asked the factory for a ticket lately. A document and no table: it says who is there and never what was
 * done, so losing it costs no more than a critique that is not asked for until the next one asks.
 */
import type { TicketJob } from "@ktrader/core/factory/ledger"
import { TICKET_JOBS } from "@ktrader/core/factory/ledger"
import { LOOP } from "@ktrader/core/factory/settings"
import { WORKER_KINDS, WORKERS } from "@ktrader/core/factory/workers"
import type { Present, WorkerKind } from "@ktrader/core/factory/workers"
import { jsonDocument, updateDocument } from "@ktrader/db"
import type { DocumentStore } from "@ktrader/db"
import { isId, isMoment, listOf, shape } from "@ktrader/db/check"

interface Asked {
  name: string
  kind: WorkerKind
  jobs: TicketJob[]
  ts: number
}
const isAsked = shape<Asked>({
  name: isId,
  kind: (value): value is WorkerKind =>
    WORKER_KINDS.some((one) => one === value),
  jobs: listOf((value): value is TicketJob =>
    TICKET_JOBS.some((one) => one === value)
  ),
  ts: isMoment,
})
const areAsked = shape<{ asked: Asked[] }>({ asked: listOf(isAsked) })

export const factoryWorkers = jsonDocument<{ asked: Asked[] }>(
  "factory/workers.json",
  (saved) => (areAsked(saved) ? saved : null)
)

/** Asking again within this time writes nothing. */
const OFTEN_MS = 5 * 60_000

/** Keeps that this worker is there. */
export const sawWorker = (
  store: DocumentStore,
  worker: Omit<Asked, "ts">,
  now: number
): Promise<void> =>
  updateDocument(store, factoryWorkers, (saved) => {
    const all = saved?.asked ?? []
    const before = all.find(({ name }) => name === worker.name)
    const isSame =
      before !== undefined &&
      before.ts > now - OFTEN_MS &&
      before.kind === worker.kind &&
      before.jobs.join() === worker.jobs.join()
    if (isSame) return null
    const others = all.filter(
      ({ name, ts }) => name !== worker.name && ts > now - LOOP.thereMs
    )
    return { asked: [...others, { ...worker, ts: now }] }
  })

/** Who is there. Of those that need a model none, while the settings want none. A document that cannot be read counts as nobody. */
export async function workersThere(
  store: DocumentStore,
  { workers }: { workers: number },
  now: number
): Promise<Present[]> {
  const { value } = await factoryWorkers.load(store)
  return (value?.asked ?? [])
    .filter(
      ({ kind, ts }) =>
        ts > now - LOOP.thereMs && (workers > 0 || !WORKERS[kind].hasModel)
    )
    .map(({ name, kind, jobs }) => ({
      ...{ name, kind, jobs, hasModel: WORKERS[kind].hasModel },
    }))
}
