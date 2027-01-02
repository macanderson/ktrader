/**
 * What changes around a statement: putting one into the library of reports, and the lines that
 * somebody enters because no list of Kalshi has them. The pages and the capabilities share it.
 */
import type { ArtifactCard } from "@ktrader/capabilities/artifact"
import { newYorkDay } from "@ktrader/core"
import type { LedgerTransfer } from "@ktrader/core/records/statement-cash"
import type { TenantStorage } from "@ktrader/db"
import { changeEntered, readKeptHistory } from "@ktrader/db/statement-kept"

import type { ReadyStatement } from "../app/reports/api"
import { type Entry, MOST_ENTRIES, transfersOf } from "../app/reports/entries"
import { forgetLedger } from "../app/reports/load"
import { statementReport } from "../app/reports/report"
import { beginningOf } from "./artifacts/fill"
import { saveVersion } from "./artifacts/store"
import type { Answer } from "./http"

/** So many of the newest lines of each list. The library keeps a report to read, and the file for a spreadsheet has every line. */
const MOST_LINES = 1_000

type Shelf = Pick<TenantStorage, "store" | "viewer">

const no = (error: string): Answer<never> => ({
  ok: false,
  status: 400,
  refusal: { reason: "bad_request", error },
})

/** Keeps a statement as it is now. What changes in the account later does not change it. */
export async function keepStatement(
  ready: ReadyStatement,
  { store, viewer }: Shelf,
  {
    now,
    id,
    conversation = null,
  }: { now: number; id: string; conversation?: string | null }
): Promise<ArtifactCard> {
  const artifact = statementReport(ready, { madeTs: now, most: MOST_LINES })
  await saveVersion(
    { store, viewer },
    {
      id,
      after: null,
      artifact,
      conversation,
      begins: beginningOf(artifact.blocks),
    }
  )
  const { title, kind, period, madeTs } = artifact
  return { id, version: 1, title, kind, period, madeTs }
}

export const readEntries = async ({
  store,
  viewer,
}: Shelf): Promise<LedgerTransfer[]> =>
  (await readKeptHistory(store, viewer)).entered.toSorted((a, b) => b.ts - a.ts)

/** Adds them all or none. Answers how many were new. */
export async function addEntries(
  entries: readonly Entry[],
  { store, viewer }: Shelf,
  now: number
): Promise<Answer<{ added: number; there: number }>> {
  const made = transfersOf(entries, newYorkDay(now))
  if ("problem" in made) return no(made.problem)
  let added = 0
  let isFull = false
  await changeEntered(store, viewer, (entered) => {
    const known = new Set(entered.map(({ id }) => id))
    const fresh = made.transfers.filter(({ id }) => !known.has(id))
    isFull = entered.length + fresh.length > MOST_ENTRIES
    added = isFull ? 0 : fresh.length
    return isFull ? [...entered] : [...entered, ...fresh]
  })
  if (isFull)
    return no(
      `That would be more than ${MOST_ENTRIES} entries. Remove some that are wrong first.`
    )
  forgetLedger()
  return {
    ok: true,
    value: { added, there: made.transfers.length - added },
  }
}

export async function removeEntry(
  id: string,
  { store, viewer }: Shelf
): Promise<Answer<LedgerTransfer>> {
  let gone: LedgerTransfer | undefined
  await changeEntered(store, viewer, (entered) => {
    gone = entered.find((one) => one.id === id)
    return entered.filter((one) => one.id !== id)
  })
  forgetLedger()
  return gone
    ? { ok: true, value: gone }
    : {
        ok: false,
        status: 404,
        refusal: {
          reason: "no_entry",
          error: "No line with this id was entered.",
        },
      }
}
