/**
 * What the history part of the Flow page reads on the server: what each order
 * size did in finished markets, and the past orders of the two biggest size
 * classes. From Postgres, which changes once in a quarter of an hour.
 *
 * The sealed weeks are left out by the reader itself (`loadFlowHistory`), going
 * by who asks and the moment that is passed in. Nothing here reads a clock.
 */
import type { ParentOrder } from "@ktrader/core"
import type { Db, DocumentStore, TierDay, TierTotal } from "@ktrader/db"
import { loadFlowHistory } from "@ktrader/live/jobs/readers"
import type { Caller } from "@ktrader/live/jobs/seal"

const QUARTER = 15 * 60_000

/** Plain data: it crosses from the server to the browser as it is. */
export interface FlowHistoryData {
  /** The moment it was read for: the start of a quarter of an hour. */
  ts: number
  /** Midnight in New York at the start of the first day counted. */
  from: number
  /** Largest size first. */
  totals: TierTotal[]
  /** Day by day, newest first. */
  days: TierDay[]
  /** Orders of the two biggest size classes, newest first. */
  whales: ParentOrder[]
}

export type FlowHistoryReading =
  | { state: "ready"; history: FlowHistoryData }
  /** No database is connected. */
  | { state: "missing" }
  /** There is one, and it did not answer. */
  | { state: "unreachable" }

/**
 * The start of the quarter of an hour a moment lies in. The journal reaches
 * Postgres once in each, so one reading per quarter is as fresh as it gets.
 */
export const quarterOf = (now: number): number =>
  Math.floor(now / QUARTER) * QUARTER

/** The history as it may be shown at `now`. Rejects when the database cannot be reached. */
export async function readFlowHistory(
  db: Db,
  store: DocumentStore,
  now: number,
  caller: Caller
): Promise<FlowHistoryData> {
  const { from, totals, days, whales } = await loadFlowHistory(
    db,
    store,
    now,
    caller
  )
  return {
    ts: now,
    from,
    totals,
    days,
    whales,
  }
}

/**
 * Never rejects: a database that is down is something the page says, not a
 * broken page.
 *
 * @param read Resolves with null when no database is connected.
 */
export async function flowHistoryReading(
  read: () => Promise<FlowHistoryData | null>
): Promise<FlowHistoryReading> {
  try {
    const history = await read()
    return history ? { state: "ready", history } : { state: "missing" }
  } catch {
    return { state: "unreachable" }
  }
}
