/**
 * The links that sign somebody in by mail, and how far each user has come with it.
 *
 * ONE LINK, FOUR STEPS. `addSignInLink` keeps the hash of a new one. `pressSignInLink` is the press
 * on the page behind it: in the browser that asked for the mail it signs in, in any other one it
 * leaves a code. `takeSignInCode` takes that code in the first browser. Each step is one `update`
 * that names the state it needs, so two at the same moment cannot both succeed.
 *
 * Times and hashes are arguments. Only an operator has the rows: `withOperator`.
 */
import { and, eq, gt, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm"

import { accounts, signInLinks, userAccess } from "./schema"
import type { AccountScope, OperatorScope } from "./tenancy"

/** Whose link or session it is. The owner's tenant has the id `owner`, and so has its user. */
export interface UserRef {
  accountId: string
  userId: string
}

/** So many wrong codes, and the link is over. */
export const MOST_CODE_TRIES = 5
/** Links that ended this long ago are removed with the next new one. */
const KEEP_MS = 24 * 60 * 60 * 1_000

export interface NewLink extends UserRef {
  linkHash: string
  browserHash: string
  expiresTs: number
}

export async function addSignInLink(
  { db }: OperatorScope,
  link: NewLink,
  now: number
): Promise<void> {
  await db.delete(signInLinks).where(lt(signInLinks.expiresTs, now - KEEP_MS))
  await db.insert(signInLinks).values({ ...link, createdTs: now })
}

export type LinkUse =
  | { kind: "signed_in"; user: UserRef }
  /** Another browser asked for it. That one has to type the code. */
  | { kind: "code" }
  /** Unknown, used, too old, or the user is switched off: nobody is told which. */
  | { kind: "over" }

const isOpen = (now: number) =>
  and(isNull(signInLinks.doneTs), gt(signInLinks.expiresTs, now))

/** Only for somebody whose account is open now. */
const isActive = sql`exists (select 1 from ${accounts} where ${accounts.id} = ${signInLinks.accountId} and ${accounts.state} = 'active')`

/**
 * The press on the button behind a link. It works once.
 * @param code What the other browser has to type, made before: whether it is needed shows here.
 */
export async function pressSignInLink(
  scope: OperatorScope,
  {
    linkHash,
    browserHash,
    code,
  }: {
    linkHash: string
    /** Null when this browser never asked for a mail. */
    browserHash: string | null
    code: { hash: string; expiresTs: number }
  },
  now: number
): Promise<LinkUse> {
  const isFresh = and(
    eq(signInLinks.linkHash, linkHash),
    isNull(signInLinks.usedTs),
    isOpen(now),
    isActive
  )
  if (browserHash !== null) {
    const [row] = await scope.db
      .update(signInLinks)
      .set({ usedTs: now, doneTs: now })
      .where(and(isFresh, eq(signInLinks.browserHash, browserHash)))
      .returning()
    if (row) return signedIn(scope, row, now)
  }
  const [row] = await scope.db
    .update(signInLinks)
    .set({ usedTs: now, codeHash: code.hash, expiresTs: code.expiresTs })
    .where(isFresh)
    .returning({ linkHash: signInLinks.linkHash })
  return { kind: row ? "code" : "over" }
}

/** The code, typed in the browser that asked for the mail. Null when it is not right, or the link is over. */
export async function takeSignInCode(
  scope: OperatorScope,
  { browserHash, codeHash }: { browserHash: string; codeHash: string },
  now: number
): Promise<UserRef | null> {
  const waiting = and(
    eq(signInLinks.browserHash, browserHash),
    isNotNull(signInLinks.codeHash),
    isOpen(now),
    isActive,
    lt(signInLinks.codeTries, MOST_CODE_TRIES)
  )
  // Counted before it is compared, so that codes sent at the same moment all count.
  const counted = await scope.db
    .update(signInLinks)
    .set({ codeTries: sql`${signInLinks.codeTries} + 1` })
    .where(waiting)
    .returning({ linkHash: signInLinks.linkHash })
  if (counted.length === 0) return null
  const [row] = await scope.db
    .update(signInLinks)
    .set({ doneTs: now })
    .where(
      and(
        inArray(
          signInLinks.linkHash,
          counted.map(({ linkHash }) => linkHash)
        ),
        eq(signInLinks.codeHash, codeHash),
        isNull(signInLinks.doneTs)
      )
    )
    .returning()
  if (!row) return null
  const { user } = await signedIn(scope, row, now)
  return user
}

/** Notes that somebody came in, and calls off their other links. */
async function signedIn(
  scope: OperatorScope,
  { accountId, userId }: UserRef,
  now: number
): Promise<{ kind: "signed_in"; user: UserRef }> {
  const user = { accountId, userId }
  await callOffLinks(scope, user, now)
  await scope.db
    .insert(userAccess)
    .values({ ...user, firstTs: now, lastTs: now })
    .onConflictDoUpdate({
      target: [userAccess.accountId, userAccess.userId],
      set: {
        firstTs: sql`coalesce(${userAccess.firstTs}, excluded.first_ts)`,
        lastTs: now,
      },
    })
  return { kind: "signed_in", user }
}

const ofUser = ({ accountId, userId }: UserRef) =>
  and(eq(signInLinks.accountId, accountId), eq(signInLinks.userId, userId))

/** Ends every link of somebody that is on its way, and every code. */
export async function callOffLinks(
  { db }: OperatorScope,
  user: UserRef,
  now: number
): Promise<void> {
  await db
    .update(signInLinks)
    .set({ doneTs: now })
    .where(and(ofUser(user), isNull(signInLinks.doneTs)))
}

/** Ends every session that began before now, on every device, and every link that is on its way. */
export async function endSessions(
  scope: OperatorScope,
  user: UserRef,
  now: number
): Promise<void> {
  await callOffLinks(scope, user, now)
  const { accountId, userId } = user
  await scope.db
    .insert(userAccess)
    .values({ accountId, userId, sessionsFromTs: now })
    .onConflictDoUpdate({
      target: [userAccess.accountId, userAccess.userId],
      set: { sessionsFromTs: now },
    })
}

export async function noteInvited(
  { db }: OperatorScope,
  { accountId, userId }: UserRef,
  now: number
): Promise<void> {
  await db
    .insert(userAccess)
    .values({ accountId, userId, invitedTs: now })
    .onConflictDoUpdate({
      target: [userAccess.accountId, userAccess.userId],
      set: { invitedTs: now },
    })
}

/** From when on a session of whoever asks counts. Zero when all do. */
export async function sessionsFrom({
  db,
  accountId,
  viewer,
}: AccountScope): Promise<number> {
  const [row] = await db
    .select({ from: userAccess.sessionsFromTs })
    .from(userAccess)
    .where(
      and(
        eq(userAccess.accountId, accountId),
        eq(userAccess.userId, viewer.userId)
      )
    )
  return row?.from ?? 0
}
