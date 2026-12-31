/**
 * What the pages read from Postgres, kept for the rest of the quarter of an
 * hour it was read in. The database gets new rows that often and sleeps in
 * between: a page that asked on every visit would keep it awake for nothing.
 *
 * `quarter` is the start of that quarter of an hour and names the answer, so a
 * new one is read as soon as the next begins. A read that fails is not kept.
 */
import type { ContractChoice } from "@ktrader/kalshi/contract-choice"
import type { JournalPage, Scores } from "@ktrader/live/jobs/readers"
import { cacheLife } from "next/cache"

import { scoresFromDatabase } from "@/app/lab/load"

import type { Show } from "./address"
import { journalFromDatabase } from "./load"
import { openDatabase } from "./sources"

/** The Journal page. Null when no database is connected. */
export async function cachedJournal(
  sample: string | null,
  quarter: number,
  show: Show,
  before: string | null,
  choice: ContractChoice
): Promise<JournalPage | null> {
  "use cache"
  cacheLife({ stale: 60, revalidate: 900, expire: 3600 })
  return journalFromDatabase(() => openDatabase(sample), quarter, {
    show,
    before,
    choice,
  })
}

/** The score lines of the Lab page. Null when no database is connected. */
export async function cachedScores(
  sample: string | null,
  quarter: number
): Promise<Scores | null> {
  "use cache"
  cacheLife({ stale: 60, revalidate: 900, expire: 3600 })
  return scoresFromDatabase(() => openDatabase(sample), quarter)
}
