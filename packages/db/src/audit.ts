/**
 * Who did what. The log is only added to: Postgres refuses a change and a
 * removal, from everybody.
 *
 * A line is part of the work it is about: when that fails, the line is gone too.
 * The one that `withOperator` writes stays.
 */
import { and, eq, getTableColumns } from "drizzle-orm"

import {
  newestFirst,
  olderThan,
  type Page,
  type PageRequest,
  pageSize,
  toPage,
} from "./paging"
import { auditLog } from "./schema"
import {
  type AccountScope,
  actorOf,
  type OperatorScope,
  type Within,
} from "./tenancy"

export interface AuditEntry {
  id: string
  /** Null for something that is about no single account. */
  accountId: string | null
  /** `user:<id>` or `operator:<id>`. */
  actor: string
  action: string
  target: string | null
  ts: number
  detail: Record<string, unknown>
}

/** What was done, as in `bot.arm`, to what, and anything else worth knowing. Never a key or a password. */
export interface Noted {
  action: string
  target?: string
  detail?: Record<string, unknown>
}

/** Notes what one of the account's own people did. */
export async function noteForAccount(
  { db, accountId, viewer }: AccountScope,
  { action, target, detail = {} }: Noted
): Promise<void> {
  await db
    .insert(auditLog)
    .values({ accountId, actor: actorOf(viewer), action, target, detail })
}

/** Notes what an operator did, and to which account. */
export async function noteForOperator(
  { db, operator }: OperatorScope,
  { accountId, action, target, detail = {} }: Noted & { accountId?: string }
): Promise<void> {
  await db
    .insert(auditLog)
    .values({ accountId, actor: actorOf(operator), action, target, detail })
}

/** Newest first. Customers see what their own people did, not what an operator noted. */
export const listAudit = (
  scope: Within,
  request?: PageRequest
): Promise<Page<AuditEntry>> => list(scope, scope.accountId, request)

/** The whole log, newest first. */
export const listAllAudit = (
  scope: OperatorScope,
  request?: PageRequest
): Promise<Page<AuditEntry>> => list(scope, null, request)

async function list(
  { db }: Within | OperatorScope,
  accountId: string | null,
  { cursor, limit }: PageRequest = {}
): Promise<Page<AuditEntry>> {
  const size = pageSize(limit)
  const rows = await db
    .select(getTableColumns(auditLog))
    .from(auditLog)
    .where(
      and(
        accountId === null ? undefined : eq(auditLog.accountId, accountId),
        olderThan(auditLog.ts, auditLog.id, cursor)
      )
    )
    .orderBy(...newestFirst(auditLog.ts, auditLog.id))
    .limit(size + 1)
  return toPage(rows, size, (entry) => entry)
}
