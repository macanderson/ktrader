/**
 * Where a request gets its storage. This is the one file of the web app that may open the
 * stores for somebody who is signed in, and `scripts/check-tenants.mjs` fails on any other:
 * a scheduled job opens them itself, because it works for nobody who is signed in.
 */
import {
  can,
  getDb,
  getDocuments,
  getViewer,
  type TenantStorage,
  tenantStorage,
  type Viewer,
} from "@ktrader/db"
import type { Rule } from "@ktrader/core"
import {
  listSharedStrategies,
  readOfferedRule,
  type SharedStrategy,
} from "@ktrader/db/strategy-offers"
import {
  type AccountScope,
  type OperatorScope,
  withAccount,
  withOperator,
} from "@ktrader/db/tenancy"
import { isSuperUser, tenantOf } from "@ktrader/db/tenant"
import { memberOfSession } from "@ktrader/db/tenant-users"

/** The documents and rows of whoever asks, and market data to read. Nothing of another tenant. */
export const storageOf = (viewer: Viewer): TenantStorage =>
  tenantStorage(viewer, { store: getDocuments(), openDb: getDb })

/**
 * For what is the same for everybody who may ask: how often somebody tried something
 * (`limits/`), and market data and signals that are kept between requests. Never hand it a
 * name that came with the request, and never answer with what is a tenant's.
 */
export const systemDocuments = getDocuments

/** The same as the super user sees it, for what `"use cache"` keeps: it may not know who asks. */
export const systemStorage = async (): Promise<TenantStorage> =>
  storageOf(await getViewer())

/**
 * ktrader's own signals, for somebody who may see them, and null for anybody else. They are no
 * tenant's, so the sight of a member holds none of them. Answer with signals alone from here.
 */
export const signalsFor = async (
  viewer: Viewer
): Promise<TenantStorage | null> =>
  can(viewer, "journal") ? systemStorage() : null
/** What to tell somebody who gets null there. */
export const NO_SIGNALS = "This account does not include ktrader's own odds."

const database = async () => (await getDb()) ?? undefined

/** The member that a session names, while they still have an account. Rejects when the database does not answer. */
export const memberNow = async (
  session: Parameters<typeof memberOfSession>[0]
): ReturnType<typeof memberOfSession> =>
  memberOfSession(session, await database())

/** Work on a member's own rows with what takes a scope, such as `readOwnProfile`. */
export const withOwnRows = async <T>(
  viewer: Viewer,
  work: (scope: AccountScope) => Promise<T>
): Promise<T> =>
  withAccount(
    { ...viewer, accountId: tenantOf(viewer) },
    work,
    await database()
  )

/**
 * Work of the super user on what users may trade. Throws for anybody else, whatever the route
 * in front of it let through. `reason` stands in the audit log.
 */
export const asSuperUser = async <T>(
  viewer: Viewer,
  reason: string,
  work: (scope: OperatorScope) => Promise<T>
): Promise<T> => {
  if (!isSuperUser(viewer)) throw new Error("This is the super user's alone.")
  return withOperator(
    { operatorId: viewer.userId },
    reason,
    work,
    await database()
  )
}

/** The documents of a member, for the super user to see who trades a strategy. Throws for anybody else. */
export const documentsOfMember = (
  viewer: Viewer,
  member: { accountId: string; userId: string }
): TenantStorage["store"] => {
  if (!isSuperUser(viewer)) throw new Error("This is the super user's alone.")
  return storageOf({ ...member, role: "member" }).store
}

/** What the super user shared with whoever asks. Never a rule. */
export const sharedWith = (viewer: Viewer): Promise<SharedStrategy[]> =>
  withOwnRows(viewer, listSharedStrategies)

/**
 * The rule of a strategy that is shared with whoever asks, for their own bot and for no answer.
 * It asks anew what is shared, with their own rights: null for everything else, however somebody
 * came by its id.
 */
export async function sharedRuleFor(
  viewer: Viewer,
  versionId: string
): Promise<Rule | null> {
  const shared = (await sharedWith(viewer)).find(
    (one) => one.versionId === versionId
  )
  if (!shared) return null
  return withOperator(
    { operatorId: viewer.userId },
    "The rule of a shared strategy, for the bot of a user that it is shared with.",
    (scope) => readOfferedRule(scope, shared),
    await database()
  )
}
