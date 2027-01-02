/**
 * `factory_read`: how the factory stands, one thing of its ledger with its history, or what a worker is told about its
 * ticket (`work`). Whoever has new ideas or looks for the test of one reads its own ticket alone: `blindOf`.
 */
import { BOOK } from "@ktrader/core/factory/settings"
import { linesIn } from "@ktrader/core/factory/ledger"
import type { LedgerRow } from "@ktrader/core/factory/ledger"
import { ticketsIn } from "@ktrader/core/factory/loop"
import { budgetOf, pickTicket } from "@ktrader/core/factory/loop-pick"
import { readingsDue } from "@ktrader/core/factory/readings-due"
import { blindOf, workOf } from "@ktrader/core/factory/ticket-work"
import {
  NO_FACTORY_LEDGER,
  readFactory,
  readLedgerThing,
} from "@ktrader/db/factory-ledger"
import {
  factoryProblems,
  readFactorySettings,
} from "@ktrader/live/factory-loop/settings"
import { workersThere } from "@ktrader/live/factory-loop/workers"

import { registryDb } from "./experiments-read"
import { no, type Reader, yes } from "./handler"

export const NO_LEDGER = no(
  503,
  "no_ledger",
  "The database has no ledger of the factory yet. Update the backend: that runs its migration."
)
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
  const { store } = context.tools
  const now = context.tools.now()
  const { via, agentId = via } = context
  if (id !== undefined || agentId !== undefined) {
    const view = await readFactory(db.value, now)
    if (view === NO_FACTORY_LEDGER) return NO_LEDGER
    const blind = agentId === undefined ? null : blindOf(view.rows, agentId)
    // Its author and its critic learn nothing from the history of the ticket either, but who had it before.
    if (blind)
      return id === blind.id
        ? yes({ work: workOf(blind, view.rows) })
        : no(
            409,
            "blind",
            `You have the ticket ${blind.id}, and what was tried before would spoil it. Read that one alone, and the rest once you have reported on it. Another worker in this session needs a name of its own in KTRADER_AGENT.`
          )
    if (id !== undefined) {
      const thing = await readLedgerThing(db.value, id)
      if (thing === NO_FACTORY_LEDGER) return NO_LEDGER
      const ticket = ticketsIn(view.rows).find((row) => row.id === id)
      return thing.rows.length + thing.links.length === 0
        ? no(
            404,
            "no_row",
            `The ledger of the factory has nothing called ${id}.`
          )
        : yes({
            ...thing,
            ...(ticket &&
              !["done", "dropped"].includes(ticket.state) && {
                work: workOf(ticket, view.rows),
              }),
          })
    }
  }
  const [view, settings, problems, workers] = await Promise.all([
    readFactory(db.value, now),
    readFactorySettings(store).catch(() => null),
    factoryProblems(store),
    workersThere(store, { workers: 1 }, now).catch(() => []),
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
    workers,
    openTickets: open.length,
    tickets: open.slice(0, most).map(short),
    readingsDue: readingsDue(linesIn(view.rows), BOOK).slice(0, most),
  })
}
