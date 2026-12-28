/** Accounts, who belongs to them and what they agreed to. */
import { and, asc, desc, eq, getTableColumns } from "drizzle-orm"

import { noteForOperator } from "./audit"
import {
  newestFirst,
  olderThan,
  type Page,
  type PageRequest,
  pageSize,
  toPage,
} from "./paging"
import type { AccountState } from "./platform-words"
import { accounts, consents, members, users } from "./schema"
import type { AccountScope, OperatorScope, Within } from "./tenancy"

export interface Account {
  id: string
  name: string
  state: AccountState
  createdTs: number
}

export interface Member {
  accountId: string
  userId: string
  role: "owner" | "member"
}

export interface Consent {
  accountId: string
  userId: string
  /** As in `terms`. */
  document: string
  version: string
  acceptedTs: number
}

export async function readAccount({
  db,
  accountId,
}: Within): Promise<Account | null> {
  const [row] = await db
    .select()
    .from(accounts)
    .where(eq(accounts.id, accountId))
  return row ?? null
}

export async function renameAccount(
  { db, accountId }: Within,
  name: string
): Promise<void> {
  await db.update(accounts).set({ name }).where(eq(accounts.id, accountId))
}

/** Newest first. */
export async function listAccounts(
  { db }: OperatorScope,
  { cursor, limit }: PageRequest = {}
): Promise<Page<Account>> {
  const size = pageSize(limit)
  const rows = await db
    .select()
    .from(accounts)
    .where(olderThan(accounts.createdTs, accounts.id, cursor))
    .orderBy(...newestFirst(accounts.createdTs, accounts.id))
    .limit(size + 1)
  return toPage(rows, size, ({ createdTs, id }) => ({ ts: createdTs, id }))
}

/** Makes an account with its first person, who owns it. Fails when the id is taken. */
export async function createAccount(
  scope: OperatorScope,
  { id, name, ownerId }: { id: string; name: string; ownerId: string },
  now: number
): Promise<void> {
  await scope.db
    .insert(accounts)
    .values({ id, name, state: "active", createdTs: now })
  await noteForOperator(scope, { accountId: id, action: "account.create" })
  await saveMember(scope, { accountId: id, userId: ownerId, role: "owner" })
}

/** Accounts are closed, not deleted: their statements and their part of the audit log have to stay. */
export async function setAccountState(
  scope: OperatorScope,
  accountId: string,
  state: AccountState
): Promise<void> {
  await scope.db
    .update(accounts)
    .set({ state })
    .where(eq(accounts.id, accountId))
  await noteForOperator(scope, {
    accountId,
    action: "account.state",
    detail: { state },
  })
}

export async function listMembers({
  db,
  accountId,
}: Within): Promise<Member[]> {
  return db
    .select()
    .from(members)
    .where(eq(members.accountId, accountId))
    .orderBy(asc(members.userId))
}

/** Every account somebody belongs to. This is how a sign-in finds the account to work for. */
export async function listMemberships(
  { db }: OperatorScope,
  userId: string
): Promise<Member[]> {
  return db
    .select()
    .from(members)
    .where(eq(members.userId, userId))
    .orderBy(asc(members.accountId))
}

/** Adds somebody to an account, or changes what they are in it. */
export async function saveMember(
  scope: OperatorScope,
  { accountId, userId, role }: Member
): Promise<void> {
  // What somebody is in `users` says nothing about an account. It is the role from before there were accounts.
  await scope.db
    .insert(users)
    .values({ id: userId, role: "member" })
    .onConflictDoNothing()
  await scope.db
    .insert(members)
    .values({ accountId, userId, role })
    .onConflictDoUpdate({
      target: [members.accountId, members.userId],
      set: { role },
    })
  await noteForOperator(scope, {
    accountId,
    action: "member.save",
    target: userId,
    detail: { role },
  })
}

export async function removeMember(
  scope: OperatorScope,
  { accountId, userId }: Omit<Member, "role">
): Promise<void> {
  await scope.db
    .delete(members)
    .where(and(eq(members.accountId, accountId), eq(members.userId, userId)))
  await noteForOperator(scope, {
    accountId,
    action: "member.remove",
    target: userId,
  })
}

/** Notes that whoever is looking agreed to a document. The first time counts, and it can never be taken back. */
export async function giveConsent(
  { db, accountId, viewer }: AccountScope,
  { document, version }: Pick<Consent, "document" | "version">,
  now: number
): Promise<void> {
  await db
    .insert(consents)
    .values({
      accountId,
      userId: viewer.userId,
      document,
      version,
      acceptedTs: now,
    })
    .onConflictDoNothing()
}

/** Newest first. */
export async function listConsents({
  db,
  accountId,
}: Within): Promise<Consent[]> {
  return db
    .select(getTableColumns(consents))
    .from(consents)
    .where(eq(consents.accountId, accountId))
    .orderBy(
      desc(consents.acceptedTs),
      asc(consents.document),
      asc(consents.version),
      asc(consents.userId)
    )
}
