/**
 * Every signal and how it turned out. Signals are market work: the same for
 * everybody, written by the engine with the plain database handle, and never
 * changed. Customers read those they may have.
 */
import type { Side } from "@ktrader/core"
import { and, eq, getTableColumns, gt } from "drizzle-orm"

import type { Db } from "./client"
import {
  newestFirst,
  olderThan,
  type Page,
  type PageRequest,
  pageSize,
  toPage,
} from "./paging"
import { chunks, omit, ROWS_AT_ONCE } from "./rows"
import { signalResults, signals } from "./schema"
import type { Scope } from "./tenancy"

export type StoredSignal = typeof signals.$inferSelect

export interface StoredResult {
  signalId: string
  /** The side that won. */
  result: Side
  /** For one contract, after fees, in millionths of a dollar. */
  profit: number
  settledTs: number
}

export interface SignalWithResult extends StoredSignal {
  /** Null until the contract is settled. */
  result: Omit<StoredResult, "signalId"> | null
}

/** Safe to repeat: a signal that is there already is left alone. Publish one only after this. */
export async function recordSignals(
  db: Db,
  list: readonly StoredSignal[]
): Promise<void> {
  for (const rows of chunks(list, ROWS_AT_ONCE))
    await db.insert(signals).values(rows).onConflictDoNothing()
}

/** Safe to repeat: the first result of a signal stays. */
export async function recordSignalResults(
  db: Db,
  list: readonly StoredResult[]
): Promise<void> {
  for (const rows of chunks(list, ROWS_AT_ONCE))
    await db.insert(signalResults).values(rows).onConflictDoNothing()
}

export interface SignalQuery extends PageRequest {
  contractTypeId?: string
  strategyId?: string
  /** Only signals given after this moment, for somebody who was away. */
  after?: number
}

/**
 * Newest first. Customers get what Postgres lets them see: with a live signals
 * grant for the contract type, the signals of its strategies on sale and of a
 * strategy they hold a grant for.
 */
export async function listSignals(
  { db }: Scope,
  { contractTypeId, strategyId, after, cursor, limit }: SignalQuery = {}
): Promise<Page<SignalWithResult>> {
  const size = pageSize(limit)
  const rows = await db
    .select({
      ...getTableColumns(signals),
      result: omit(getTableColumns(signalResults), "signalId"),
    })
    .from(signals)
    .leftJoin(signalResults, eq(signalResults.signalId, signals.id))
    .where(
      and(
        contractTypeId === undefined
          ? undefined
          : eq(signals.contractTypeId, contractTypeId),
        strategyId === undefined
          ? undefined
          : eq(signals.strategyId, strategyId),
        after === undefined ? undefined : gt(signals.ts, after),
        olderThan(signals.ts, signals.id, cursor)
      )
    )
    .orderBy(...newestFirst(signals.ts, signals.id))
    .limit(size + 1)
  return toPage(rows, size, (signal) => signal)
}
