/**
 * Whose a row is, for the modules that write one: `personal.ts`, `experiments.ts`,
 * `experiment-readings.ts`, `experiment-steps.ts` and `strategies.ts`.
 * `personal.test.ts` holds that a write reaches its owner's rows only.
 */
import type { Db } from "./client"
import { users } from "./schema"
import { tenantOf } from "./tenant"
import type { Viewer } from "./viewer"

/** The tenant that a row gets. Throws without one: the column has a default, and that is the owner. */
export const accountOf = (viewer: Viewer): string => tenantOf(viewer)

/** The first thing somebody saves creates their row. Whoever has an account got theirs with it. */
export async function ensureUser(db: Db, viewer: Viewer): Promise<void> {
  if (viewer.accountId !== undefined) return
  tenantOf(viewer)
  const { userId, role } = viewer
  await db.insert(users).values({ id: userId, role }).onConflictDoNothing()
}
