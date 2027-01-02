/**
 * A copy of the ledger of the factory for each UTC day, in the document store: `factory/ledger/<day>.json`. A copy is
 * only ever made where there is none, so it is the witness that the chain of hashes needs: a ledger whose newest rows
 * were cut off is a sound one by itself (`chainProblem`).
 */
import type { LedgerRow, Link } from "@ktrader/core/factory/ledger"
import { chainProblem } from "@ktrader/core/factory/ledger-chain"
import type { LastRow } from "@ktrader/core/factory/ledger-chain"
import type { Db, DocumentStore } from "@ktrader/db"
import { fromJson } from "@ktrader/db/documents"
import {
  listLedger,
  listLinks,
  NO_FACTORY_LEDGER,
} from "@ktrader/db/factory-ledger"
import type { NoFactoryLedger } from "@ktrader/db/factory-ledger"

const FOLDER = "factory/ledger/"
const DAY = 86_400_000
/** A row takes its time before it is written down. One from just before midnight has to be there by then. */
const WAIT_MS = 30 * 60_000
/** How many rows are read at once. */
const ROWS = 5_000

interface Copy {
  day: string
  rows: LedgerRow[]
  /** Those that begin at one of these rows, as they were when the copy was made. */
  links: Link[]
}

const dayOf = (ts: number): string => new Date(ts).toISOString().slice(0, 10)
const nameOf = (day: string): string => `${FOLDER}${day}.json`

/** The names are days, so the last one is the newest. */
async function newestCopy(store: DocumentStore): Promise<string | null> {
  let newest: string | null = null
  let next: string | null = null
  do {
    const page = await store.list(FOLDER, next)
    newest = page.documents.at(-1)?.name ?? newest
    next = page.next
  } while (next !== null)
  return newest
}

/** The last row of a copy. Throws for one that is damaged: then nobody can say where the next one begins. */
async function lastRowOf(store: DocumentStore, name: string): Promise<LastRow> {
  const found = await store.read(name)
  const copy = found && (fromJson(found.body) as Partial<Copy> | undefined)
  const last = copy?.rows?.at(-1)
  if (!last || !Number.isInteger(last.place) || typeof last.hash !== "string")
    throw new Error(`The copy ${name} of the ledger cannot be read.`)
  return last
}

export type Copied =
  | { days: string[]; problem: null }
  /** The ledger is not the one that was copied, or its chain is broken. Nothing was copied then. */
  | { days: string[]; problem: string }

/** Copies every day that ended half an hour ago or longer since the last copy. Days without a row get none. */
export async function copyLedger(
  store: DocumentStore,
  db: Db,
  now: number
): Promise<Copied | NoFactoryLedger> {
  const end = Math.floor((now - WAIT_MS) / DAY) * DAY
  const newest = await newestCopy(store)
  let last = newest === null ? null : await lastRowOf(store, newest)
  if (last && newest !== null) {
    const [row] = orNone(
      await listLedger(db, {
        ...{ after: last.place - 1, before: now + DAY, limit: 1 },
      })
    )
    if (row?.place !== last.place || row.hash !== last.hash)
      return {
        days: [],
        problem: `The ledger of the factory does not have the row at place ${last.place.toString()} as ${newest} has it. Rows were taken out or changed.`,
      }
  }
  const days: string[] = []
  let waiting: LedgerRow[] = []
  const save = async (): Promise<void> => {
    const [first] = waiting
    if (!first) return
    const day = dayOf(first.ts)
    const copy: Copy = {
      ...{ day, rows: waiting },
      links: await listLinks(db, [...new Set(waiting.map(({ id }) => id))]),
    }
    // Null when another run has made it meanwhile, with the same rows: the day is over.
    await store.compareAndSwap(nameOf(day), JSON.stringify(copy), null)
    days.push(day)
    waiting = []
  }
  for (;;) {
    const rows = await listLedger(db, {
      ...{ after: last?.place ?? 0, before: end, limit: ROWS },
    })
    if (rows === NO_FACTORY_LEDGER) return rows
    const problem = chainProblem(last, rows)
    if (problem !== null)
      return { days, problem: `The ledger of the factory: ${problem}` }
    for (const row of rows) {
      const [first] = waiting
      if (first && dayOf(first.ts) !== dayOf(row.ts)) await save()
      waiting.push(row)
      last = row
    }
    if (rows.length < ROWS) break
  }
  await save()
  return { days, problem: null }
}

const orNone = (rows: LedgerRow[] | NoFactoryLedger): LedgerRow[] =>
  rows === NO_FACTORY_LEDGER ? [] : rows
