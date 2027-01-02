/**
 * The users of tenants: making one with a tenant of its own, and who a session or an address
 * belongs to. Screens and mails that use this are elsewhere.
 */
import { and, asc, desc, eq, getTableColumns, ne } from "drizzle-orm"

import { createAccount } from "./accounts"
import { noteForOperator } from "./audit"
import type { Db } from "./client"
import type { AccountState } from "./platform-words"
import {
  accounts,
  members,
  OWNER_ACCOUNT,
  userAccess,
  userProfiles,
  users,
} from "./schema"
import { type AccountScope, type OperatorScope, withAccount } from "./tenancy"
import { tenantOf } from "./tenant"
import type { AccountViewer } from "./viewer"

export interface UserProfile {
  accountId: string
  userId: string
  /** In lower case. Null until somebody gives it. */
  email: string | null
  firstName: string
  lastName: string
}

/** One address in one way of writing, so that it finds its user. */
export const emailForm = (email: string): string => email.trim().toLowerCase()

/**
 * Makes a member with a tenant of their own. The ids are the caller's, and random: whoever
 * knows one must not be able to guess another. Fails when an id or the address is taken.
 */
export async function createTenant(
  scope: OperatorScope,
  { accountId, userId, email, firstName, lastName }: UserProfile,
  now: number
): Promise<AccountViewer> {
  const viewer: AccountViewer = { accountId, userId, role: "member" }
  tenantOf(viewer)
  await createAccount(
    scope,
    { id: accountId, name: `${firstName} ${lastName}`.trim(), ownerId: userId },
    now
  )
  await saveUserProfile(scope, {
    accountId,
    userId,
    email,
    firstName,
    lastName,
  })
  return viewer
}

/** Says what a user is called and where their mail goes. */
export async function saveUserProfile(
  scope: OperatorScope,
  { accountId, userId, email, firstName, lastName }: UserProfile
): Promise<void> {
  const said = {
    email: email === null ? null : emailForm(email),
    firstName,
    lastName,
  }
  await scope.db
    .insert(userProfiles)
    .values({ accountId, userId, ...said })
    .onConflictDoUpdate({
      target: [userProfiles.accountId, userProfiles.userId],
      set: said,
    })
  // The log keeps no address and no name.
  await noteForOperator(scope, {
    accountId,
    action: "user.profile",
    target: userId,
  })
}

/** Whose address this is. For a sign-in alone, which knows nothing else yet. */
export async function findUserByEmail(
  { db }: OperatorScope,
  email: string
): Promise<UserProfile | null> {
  const [row] = await db
    .select()
    .from(userProfiles)
    .where(eq(userProfiles.email, emailForm(email)))
  return row ?? null
}

/** Every user of every tenant, the owner's own first. */
export const listUserProfiles = ({
  db,
}: OperatorScope): Promise<UserProfile[]> =>
  db
    .select()
    .from(userProfiles)
    .orderBy(asc(userProfiles.accountId), asc(userProfiles.userId))

/** A member as the super user's list shows them. */
export interface ListedUser extends UserProfile {
  state: AccountState
  /** When the tenant was made. */
  createdTs: number
  invitedTs: number | null
  /** Null until they have signed in once. */
  firstTs: number | null
  lastTs: number | null
}

/**
 * Every member with how far they have come, the newest first. The super user is not among them.
 * @param userId Only this one.
 */
export const listUsers = (
  { db }: OperatorScope,
  userId?: string
): Promise<ListedUser[]> =>
  db
    .select({
      ...getTableColumns(userProfiles),
      state: accounts.state,
      createdTs: accounts.createdTs,
      invitedTs: userAccess.invitedTs,
      firstTs: userAccess.firstTs,
      lastTs: userAccess.lastTs,
    })
    .from(userProfiles)
    .innerJoin(accounts, eq(accounts.id, userProfiles.accountId))
    .leftJoin(
      userAccess,
      and(
        eq(userAccess.accountId, userProfiles.accountId),
        eq(userAccess.userId, userProfiles.userId)
      )
    )
    .where(
      and(
        ne(userProfiles.accountId, OWNER_ACCOUNT),
        userId === undefined ? undefined : eq(userProfiles.userId, userId)
      )
    )
    .orderBy(desc(accounts.createdTs), asc(userProfiles.userId))

/** What the one who asks is called. Null when nobody said. */
export async function readOwnProfile({
  db,
  accountId,
  viewer,
}: AccountScope): Promise<UserProfile | null> {
  const [row] = await db
    .select()
    .from(userProfiles)
    .where(
      and(
        eq(userProfiles.accountId, accountId),
        eq(userProfiles.userId, viewer.userId)
      )
    )
  return row ?? null
}

/** What decides whether a member counts. Null when there is no such user in that tenant. */
async function standingOf(
  { accountId, userId }: Pick<AccountViewer, "accountId" | "userId">,
  db?: Db
) {
  const viewer: AccountViewer = { accountId, userId, role: "member" }
  tenantOf(viewer)
  const [row] = await withAccount(
    viewer,
    (scope) =>
      scope.db
        .select({
          state: accounts.state,
          role: users.role,
          from: userAccess.sessionsFromTs,
        })
        .from(members)
        .innerJoin(accounts, eq(accounts.id, members.accountId))
        .innerJoin(users, eq(users.id, members.userId))
        .leftJoin(
          userAccess,
          and(
            eq(userAccess.accountId, members.accountId),
            eq(userAccess.userId, members.userId)
          )
        )
        .where(
          and(eq(members.accountId, accountId), eq(members.userId, userId))
        ),
    db
  )
  return row?.role === "member" ? { ...row, viewer } : null
}

/**
 * The member that a session names, as the database has them now. Null when there is no such
 * user in that tenant any more, the tenant is suspended or closed, or the session began before
 * they signed out everywhere: a session that is good otherwise then opens nothing. Never the
 * super user, whose session names nobody.
 */
export async function memberOfSession(
  {
    sinceTs,
    ...who
  }: Pick<AccountViewer, "accountId" | "userId"> & {
    /** When the session began. */
    sinceTs: number
  },
  db?: Db
): Promise<AccountViewer | null> {
  const found = await standingOf(who, db)
  return found?.state === "active" && sinceTs >= (found.from ?? 0)
    ? found.viewer
    : null
}

/**
 * The member whose bot a process runs. Null when there is no such user, or their account was
 * closed for good. Signing out everywhere ends no bot. Neither does switching the user off: the
 * super user chooses there whether the bots stop, and that goes to each bot as a command.
 */
export async function memberOfBot(
  who: Pick<AccountViewer, "accountId" | "userId">,
  db?: Db
): Promise<AccountViewer | null> {
  const found = await standingOf(who, db)
  return found && found.state !== "closed" ? found.viewer : null
}
