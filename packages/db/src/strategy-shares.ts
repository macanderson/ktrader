/**
 * Which strategies the super user gave to which users. Nothing is given by itself: without
 * a row a member gets no strategy. Only an operator writes one, and the audit log says so.
 */
import { and, asc, eq, isNull } from "drizzle-orm"

import { noteForOperator } from "./audit"
import { strategyShares } from "./schema"
import type { OperatorScope, Within } from "./tenancy"

export interface StrategyShare {
  /** The tenant and the user that it is given to. */
  accountId: string
  userId: string
  /** `name@1`, in the catalog or in the Lab's store. */
  versionId: string
  sharedTs: number
  endedTs: number | null
}

/** What a tenant may use now. */
export const listStrategyShares = ({
  db,
  accountId,
}: Within): Promise<StrategyShare[]> =>
  db
    .select()
    .from(strategyShares)
    .where(
      and(
        eq(strategyShares.accountId, accountId),
        isNull(strategyShares.endedTs)
      )
    )
    .orderBy(asc(strategyShares.userId), asc(strategyShares.versionId))

/** Gives a version to a user. Doing it again after it ended begins anew. */
export async function shareStrategy(
  scope: OperatorScope,
  { accountId, userId, versionId }: Omit<StrategyShare, "sharedTs" | "endedTs">,
  now: number
): Promise<void> {
  await scope.db
    .insert(strategyShares)
    .values({ accountId, userId, versionId, sharedTs: now })
    .onConflictDoUpdate({
      target: [
        strategyShares.accountId,
        strategyShares.userId,
        strategyShares.versionId,
      ],
      set: { sharedTs: now, endedTs: null },
    })
  await noteForOperator(scope, {
    accountId,
    action: "strategy.share",
    target: versionId,
    detail: { userId },
  })
}

export async function endStrategyShare(
  scope: OperatorScope,
  { accountId, userId, versionId }: Omit<StrategyShare, "sharedTs" | "endedTs">,
  now: number
): Promise<void> {
  await scope.db
    .update(strategyShares)
    .set({ endedTs: now })
    .where(
      and(
        eq(strategyShares.accountId, accountId),
        eq(strategyShares.userId, userId),
        eq(strategyShares.versionId, versionId),
        isNull(strategyShares.endedTs)
      )
    )
  await noteForOperator(scope, {
    accountId,
    action: "strategy.unshare",
    target: versionId,
    detail: { userId },
  })
}
