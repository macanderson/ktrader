/**
 * Customers' keys at an exchange. They come here encrypted, and this file never
 * sees one that is not. The role for customers can put a key in and cannot read
 * it back: only an operator scope can, and that is the bot's.
 */
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm"

import { noteForAccount, noteForOperator } from "./audit"
import type { ConnectionState, KeyType } from "./platform-words"
import { bots, tradingConnections } from "./schema"
import type { AccountScope, OperatorScope, Within } from "./tenancy"

export interface TradingConnection {
  accountId: string
  id: string
  exchange: "kalshi" | "kalshi_demo"
  /** Null for a key that is not locked to one. */
  subaccount: number | null
  /** What the customer calls it. */
  keyName: string
  /** What the exchange lets the key do. */
  scopes: string[]
  /** The last time the exchange accepted it. */
  checkedTs: number | null
  state: ConnectionState
  /** These three are null for a key from before they were written down. */
  keyType: KeyType | null
  /** A few characters of its ID, for the person to know it by. */
  keyHint: string | null
  addedTs: number | null
}

/** Everything but the key. */
const SHOWN = {
  accountId: tradingConnections.accountId,
  id: tradingConnections.id,
  exchange: tradingConnections.exchange,
  subaccount: tradingConnections.subaccount,
  keyName: tradingConnections.keyName,
  scopes: tradingConnections.scopes,
  checkedTs: tradingConnections.checkedTs,
  state: tradingConnections.state,
  keyType: tradingConnections.keyType,
  keyHint: tradingConnections.keyHint,
  addedTs: tradingConnections.addedTs,
}

export async function listConnections({
  db,
  accountId,
}: Within): Promise<TradingConnection[]> {
  return db
    .select(SHOWN)
    .from(tradingConnections)
    .where(eq(tradingConnections.accountId, accountId))
    .orderBy(asc(tradingConnections.id))
}

export type NewConnection = Omit<TradingConnection, "accountId" | "state"> & {
  encryptedKey: string
}

/** Adds a key. Another key is another connection: one is never swapped behind a bot's back. */
export async function addConnection(
  scope: AccountScope,
  { encryptedKey, ...connection }: NewConnection
): Promise<void> {
  if (!encryptedKey || /-----BEGIN|PRIVATE KEY/.test(encryptedKey))
    throw new Error("not an encrypted key")
  const { db, accountId } = scope
  await db
    .insert(tradingConnections)
    .values({ ...connection, accountId, encryptedKey, state: "active" })
  await noteForAccount(scope, {
    action: "connection.add",
    target: connection.id,
    detail: { exchange: connection.exchange, scopes: connection.scopes },
  })
}

/** Notes what the exchange said about a key. A revoked one stays revoked. */
export async function noteConnectionCheck(
  { db, accountId }: Within,
  id: string,
  { accepted, now }: { accepted: boolean; now: number }
): Promise<void> {
  await db
    .update(tradingConnections)
    .set(accepted ? { state: "active", checkedTs: now } : { state: "failing" })
    .where(
      and(
        eq(tradingConnections.accountId, accountId),
        eq(tradingConnections.id, id),
        ne(tradingConnections.state, "revoked")
      )
    )
}

/** Forgets the key for good. What the connection was stays, for the bots that used it. */
export async function revokeConnection(
  scope: AccountScope,
  id: string
): Promise<void> {
  const { db, accountId } = scope
  await db
    .update(tradingConnections)
    .set({ state: "revoked", encryptedKey: null })
    .where(
      and(
        eq(tradingConnections.accountId, accountId),
        eq(tradingConnections.id, id)
      )
    )
  await noteForAccount(scope, { action: "connection.revoke", target: id })
}

/** Nobody may take a key away from a bot that trades with it: its open orders would be left alone. */
export class KeyInUseError extends Error {
  override readonly name = "KeyInUseError"
}

/**
 * Makes this the one key that the account has at that exchange, and forgets the one before it.
 * Null only forgets. Throws `KeyInUseError`, and changes nothing, while a bot that is not put
 * away trades with the one before.
 */
export async function setOnlyConnection(
  scope: AccountScope,
  exchange: TradingConnection["exchange"],
  next: NewConnection | null
): Promise<void> {
  const { db, accountId } = scope
  // Two at once would each leave the other's key behind.
  await db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`connection ${accountId} ${exchange}`}, 0))`
  )
  const before = (await listConnections(scope)).filter(
    (one) => one.exchange === exchange && one.state !== "revoked"
  )
  const ids = before.map(({ id }) => id)
  if (ids.length > 0) {
    const [used] = await db
      .select({ id: bots.id })
      .from(bots)
      .where(
        and(
          eq(bots.accountId, accountId),
          eq(bots.state, "active"),
          inArray(bots.connectionId, ids)
        )
      )
      .limit(1)
    if (used) throw new KeyInUseError("A bot trades with this key.")
  }
  for (const id of ids) await revokeConnection(scope, id)
  if (next) await addConnection(scope, next)
}

/** The key as it was saved, still encrypted. Null when it is revoked or not there. Each time is on record. */
export async function readEncryptedKey(
  scope: OperatorScope,
  accountId: string,
  id: string
): Promise<string | null> {
  const [row] = await scope.db
    .select({ encryptedKey: tradingConnections.encryptedKey })
    .from(tradingConnections)
    .where(
      and(
        eq(tradingConnections.accountId, accountId),
        eq(tradingConnections.id, id)
      )
    )
  await noteForOperator(scope, {
    accountId,
    action: "connection.key_read",
    target: id,
  })
  return row?.encryptedKey ?? null
}
