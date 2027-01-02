/**
 * The two ways to the rows of customers. A customer is a tenant: `tenant.ts` says who works
 * for which, and `tenant-storage.ts` opens everything that a tenant has.
 *
 * `withAccount` works for one account. Postgres itself then refuses the rows of
 * every other one, also when a query forgets to ask for its own.
 * `withOperator` is the only way across accounts, and leaves a line in the audit
 * log each time, also when the work fails.
 *
 * Both are one transaction. The account and the role are set for that
 * transaction only, so the next one on the same connection starts without them.
 *
 * The database handle from `getDb` is neither. Row-level security is forced on
 * every table with an account, so it holds for the owner of the tables too: of
 * those rows the handle reaches only what is the account `owner`'s, in the tables
 * from before there were accounts. It is for that and for market work, which
 * belongs to nobody. A superuser or a login with BYPASSRLS gets around every
 * policy, so the app must not sign in as one once there are customers.
 */
import { sql } from "drizzle-orm"
import { PgTransaction } from "drizzle-orm/pg-core"

import { type Db, getDb } from "./client"
import { app, auditLog, operator as operatorRole } from "./schema"
import type { AccountViewer } from "./viewer"

/** Only this file can make one, so whoever holds one came in through one of the two doors. */
declare const opened: unique symbol

/** An open transaction with one of the two roles. */
export interface Scope {
  readonly db: Db
  readonly [opened]: true
}

/** Work on the rows of one account, by one of its people or by an operator. */
export interface Within extends Scope {
  readonly accountId: string
}

export interface AccountScope extends Within {
  readonly viewer: AccountViewer
}

/** A person who runs ktrader, or one of its jobs. */
export interface Operator {
  readonly operatorId: string
}

export interface OperatorScope extends Scope {
  readonly operator: Operator
}

/** Runs `work` for one account, all of it or nothing. */
export async function withAccount<T>(
  viewer: AccountViewer,
  work: (scope: AccountScope) => Promise<T>,
  db?: Db
): Promise<T> {
  const { accountId, userId } = viewer
  if (!accountId || !userId) throw new Error("There is no account to work for.")
  return (await startingFrom(db)).transaction(async (tx) => {
    await enter(tx, app.name, accountId)
    return work(scoped<AccountScope>({ db: tx, accountId, viewer }))
  })
}

/**
 * Runs `work` with sight of every account, all of it or nothing. `reason` is for
 * whoever reads the audit log later. It is saved before the work starts.
 */
export async function withOperator<T>(
  operator: Operator,
  reason: string,
  work: (scope: OperatorScope) => Promise<T>,
  db?: Db
): Promise<T> {
  if (!operator.operatorId) throw new Error("There is no operator.")
  if (!reason.trim())
    throw new Error("An operator has to say why they look at customers' rows.")
  const start = await startingFrom(db)
  await start.transaction(async (tx) => {
    await enter(tx, operatorRole.name, "")
    await tx.insert(auditLog).values({
      actor: actorOf(operator),
      action: "operator.enter",
      detail: { reason },
    })
  })
  return start.transaction(async (tx) => {
    await enter(tx, operatorRole.name, "")
    return work(scoped<OperatorScope>({ db: tx, operator }))
  })
}

/** Lets an operator use what is made for one account. */
export const within = ({ db }: OperatorScope, accountId: string): Within =>
  scoped<Within>({ db, accountId })

/** How the audit log calls somebody. */
export const actorOf = (who: AccountViewer | Operator): string =>
  "operatorId" in who ? `operator:${who.operatorId}` : `user:${who.userId}`

/** The mark exists for the compiler only. */
const scoped = <T extends Scope>(parts: Omit<T, typeof opened>): T =>
  parts as unknown as T

/** For `tenant-db.ts` alone: makes the rest of a transaction the work of one tenant. */
export const asTenant = (tx: Db, tenant: string): Promise<void> =>
  enter(tx, app.name, tenant)

async function enter(tx: Db, role: string, accountId: string): Promise<void> {
  await tx.execute(
    sql`select set_config('role', ${role}, true), set_config('app.account_id', ${accountId}, true)`
  )
}

async function startingFrom(given: Db | undefined): Promise<Db> {
  const db = given ?? (await getDb())
  if (!db) throw new Error("No database is connected.")
  // Inside a transaction the role would stay on after `work`, for whatever comes next in it.
  if (db instanceof PgTransaction)
    throw new Error("This has to be the start of a transaction, not a part.")
  return db
}
