/**
 * One reading of the history for every quarter of an hour, kept between
 * visits. Postgres changes once in a quarter, and waking it for every visit
 * would use up the database's free hours.
 */
import { getDb, getDocuments } from "@ktrader/db"
import { cacheLife } from "next/cache"

import { requireOwnerPage } from "@/app/owner"
import {
  type FlowHistoryData,
  type FlowHistoryReading,
  flowHistoryReading,
  quarterOf,
  readFlowHistory,
} from "@/app/flow/history"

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
  const db = await getDb()
  return db && readFlowHistory(db, getDocuments(), quarter, "person")
}

/**
 * The history as it may be shown right now, for the owner only: anybody else
 * is sent to the sign-in page. The one place that reads the clock: call it
 * after `connection()`, when a visitor asks. Never rejects for the owner.
 */
export async function currentFlowHistory(): Promise<FlowHistoryReading> {
  await requireOwnerPage()
  const quarter = quarterOf(Date.now())
  return flowHistoryReading(() => keptFlowHistory(quarter))
}
