/**
 * Everything the Journal page shows, read from wherever it is: the permanent
 * journal in Postgres, and the newest minutes in file storage. A store that is
 * missing or does not answer leaves its part out and says so in `problems`.
 */
import { isChosen, isEveryContract } from "@ktrader/kalshi/contract-choice"
import { notedPayouts } from "@ktrader/db"
import {
  type JournalLine,
  type JournalPage,
  loadJournal,
  loadRecentJournal,
  SCORED_SECONDS_LEFT,
  withPayouts,
} from "@ktrader/live/jobs/readers"
import { heldBack } from "@ktrader/live/jobs/seal"

import type { JournalData } from "@/components/views/journal"
import type { HeldBack } from "@/lib/records"
import { logError } from "@/server/log"

import type { JournalRequest, Show } from "./address"
import { type Permanent, quarterOf, type Sources } from "./sources"

export interface JournalRead {
  /** Null when there is not one prediction to show. */
  data: JournalData | null
  held: HeldBack | null
  /** What could not be read, and what to do about it. */
  problems: string[]
  /** The series of the predictions there are, for the choice of contracts. */
  series: string[]
  /** For the next page of the list. Null when this is the last one. */
  older: string | null
  /** When the newest prediction was written. Null when there is none. */
  ts: number | null
  /** Whether the list comes from the permanent journal or from the last hour in file storage. */
  from: "database" | "recent"
  /** Where file storage keeps its documents. `memory` forgets them. */
  storage: Sources["store"]["kind"]
}

/**
 * What an empty list says. One that could not be read says nothing about what was written.
 * A page of chosen contracts reads ten packed days at most (`MOST_OPENED` in
 * `packages/db/src/journal-queries.ts`), so it can be empty while older days have some.
 */
export function emptyList(
  { show, before }: Pick<JournalRequest, "show" | "before">,
  { problems, older }: Pick<JournalRead, "problems" | "older">
): string {
  if (problems.length > 0) return "The journal could not be read just now."
  if (older !== null)
    return "There is no prediction of this kind on these days. There may be older ones: choose Older."
  if (before !== null) return "There are no older predictions of this kind."
  return show === "calls"
    ? "ktrader has not said buy yet. Wait is the normal answer."
    : "No prediction of this kind has been written yet."
}

/** Rows in the list. */
const MOST = 200
const MINUTE = 60_000
/** As far back as file storage is read, a document for every minute. */
const MOST_MINUTES = 60

export const DATABASE_PROBLEM =
  "The permanent journal did not answer, so scores and older predictions are missing. Load the page again in a minute. If it stays like this, check the database of this deployment."
export const STORAGE_PROBLEM =
  "File storage did not answer, so the newest minutes are missing. Load the page again in a minute."
export const OLD_DAYS_PROBLEM =
  "File storage did not answer, and predictions this old are kept there. Load the page again in a minute."

const isShown = (show: Show, { prediction }: JournalLine): boolean => {
  if (show === "calls") return prediction.verdict.kind === "trade"
  if (show === "all") return true
  const left = (prediction.closeTs - prediction.ts) / 1_000
  return left >= SCORED_SECONDS_LEFT.min && left <= SCORED_SECONDS_LEFT.max
}

/** What Postgres is asked for. `quarter` is its clock: see `quarterOf`. */
export type ReadDatabase = (
  quarter: number,
  request: JournalRequest
) => Promise<JournalPage | null>

/** Straight from Postgres. Null when no database is connected. */
export async function journalFromDatabase(
  { openDb, store, caller }: Permanent,
  quarter: number,
  { show, before, choice, most = MOST }: JournalRequest
): Promise<JournalPage | null> {
  const db = await openDb()
  if (!db) return null
  return loadJournal(db, store, quarter, caller, {
    choice,
    entries: {
      limit: most,
      cursor: before,
      ...(show === "scored" && { secondsLeft: SCORED_SECONDS_LEFT }),
      ...(show === "calls" && { trades: true }),
    },
  })
}

export async function readJournal(
  sources: Sources,
  request: JournalRequest,
  fromDatabase: ReadDatabase = (quarter, asked) =>
    journalFromDatabase(sources, quarter, asked)
): Promise<JournalRead> {
  const { now, store, caller } = sources
  const problems: string[] = []
  const page = await fromDatabase(quarterOf(now), request).catch(() => {
    problems.push(DATABASE_PROBLEM)
    return null
  })
  if (page?.oldDaysMissing) problems.push(OLD_DAYS_PROBLEM)
  // In the permanent journal every minute is a page of its own, so the list of
  // all of them is not mixed with file storage: it would not fit together.
  const wantsRecent =
    request.before === null && (page === null || request.show !== "all")
  // File storage only adds what Postgres does not have yet: everything newer.
  const copied = page?.ts ?? -Infinity
  const minutes = Math.min(
    MOST_MINUTES,
    Math.max(1, Math.ceil((now - copied) / MINUTE))
  )
  const recent = wantsRecent
    ? await loadRecentJournal(store, now, caller, minutes).catch(() => {
        problems.push(STORAGE_PROBLEM)
        return null
      })
    : null
  const fresh = (recent?.entries ?? []).filter(
    (entry) =>
      entry.prediction.ts > copied &&
      isShown(request.show, entry) &&
      isChosen(request.choice, entry.prediction.seriesTicker)
  )
  // Payouts that wait for the next copy into Postgres. Without them such a contract shows as open.
  const noted = await notedPayouts(store).catch((error: unknown) => {
    logError("reading what markets paid", error)
    return new Map<string, number>()
  })
  const entries = withPayouts(
    page ? [...fresh, ...page.entries] : fresh.slice(0, MOST),
    noted
  )
  const ts = Math.max(recent?.ts ?? -Infinity, copied)
  const hasAnything =
    entries.length > 0 ||
    request.show !== "scored" ||
    request.before !== null ||
    !isEveryContract(request.choice) ||
    (page !== null && (page.score !== null || page.tiers.length > 0))
  return {
    data: hasAnything
      ? {
          score: page?.score ?? null,
          bins: page?.bins ?? [],
          picks: page?.picks,
          entries,
          tiers: page?.tiers ?? [],
        }
      : null,
    held: heldBack(now),
    series: [
      ...new Set([
        ...(page?.series ?? []),
        ...(recent?.entries ?? []).map(
          ({ prediction }) => prediction.seriesTicker
        ),
        ...entries.map(({ prediction }) => prediction.seriesTicker),
      ]),
    ],
    problems,
    older: page?.next ?? null,
    ts: Number.isFinite(ts) ? ts : null,
    from: page ? "database" : "recent",
    storage: store.kind,
  }
}
