/**
 * Whose a row is, for the modules that write one: `personal.ts`, `experiments.ts`,
 * `experiment-readings.ts`, `experiment-steps.ts` and `strategies.ts`.
 * `personal.test.ts` holds that a write reaches its owner's rows only.
 */
import type { Db } from "./client"
import { users } from "./schema"
import type { Viewer } from "./viewer"

/** Undefined leaves it to the database, which knows only one account without a name: the owner's. */
export const accountOf = (viewer: Viewer): string | undefined =>
  "accountId" in viewer && typeof viewer.accountId === "string"
    ? viewer.accountId
    : undefined

/** The first thing somebody saves creates their row. Whoever has an account got theirs with it. */
export async function ensureUser(db: Db, viewer: Viewer): Promise<void> {
  if (accountOf(viewer) !== undefined) return
  const { userId, role } = viewer
  await db.insert(users).values({ id: userId, role }).onConflictDoNothing()
}
