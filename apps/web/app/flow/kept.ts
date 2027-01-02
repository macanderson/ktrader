/**
 * One reading of the history for every quarter of an hour, kept between
 * visits. Postgres changes once in a quarter, and waking it for every visit
 * would use up the database's free hours.
 */
import { cacheLife } from "next/cache"

import { requireUserPage } from "@/app/owner"
import {
  type FlowHistoryData,
  type FlowHistoryReading,
  flowHistoryReading,
  quarterOf,
  readFlowHistory,
} from "@/app/flow/history"
import { systemStorage } from "@/server/storage"

/**
 * The history as it may be shown in the quarter of an hour that starts at
 * `quarter` (`quarterOf`). Null when no database is connected. Rejects when it
 * cannot be reached, and then nothing is kept.
 *
 * The moment is part of what is kept, so a reading from before the sealed weeks
 * are opened can never be handed out after it, or the other way round.
 */
async function keptFlowHistory(
  quarter: number
): Promise<FlowHistoryData | null> {
  "use cache: remote"
  cacheLife({ stale: 300, revalidate: 900, expire: 3_600 })
  const { store, openDb } = await systemStorage()
  const db = await openDb()
  return db && readFlowHistory(db, store, quarter, "person")
}

/**
 * The history as it may be shown right now, for whoever is signed in: anybody else
 * is sent to the sign-in page. The one place that reads the clock: call it
 * after `connection()`, when a visitor asks. Never rejects for them.
 */
export async function currentFlowHistory(): Promise<FlowHistoryReading> {
  await requireUserPage()
  const quarter = quarterOf(Date.now())
  return flowHistoryReading(() => keptFlowHistory(quarter))
}
