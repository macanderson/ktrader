/**
 * Strategies as portable packages. An account works on its own. An operator
 * without an account works on ktrader's, of which customers get the names only.
 *
 * What is in a package is checked by core's `strategyProblem` before it comes here.
 */
import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  isNull,
  type SQL,
} from "drizzle-orm"

import type { PackageState } from "./platform-words"
import { omit } from "./rows"
import { strategyNames, strategyPackages } from "./schema"
import type { OperatorScope, Scope, Within } from "./tenancy"

export interface StoredStrategy {
  id: string
  version: number
  contractTypeId: string
  /** Who published it. Null for ktrader. */
  accountId: string | null
  name: string
  manifest: Record<string, unknown>
  checksum: string
  state: PackageState
  createdTs: number
}

export type StrategyName = Pick<
  StoredStrategy,
  "id" | "version" | "contractTypeId" | "name"
>

/** Whose strategies: those of an account, or ktrader's. */
export type Publisher = Within | OperatorScope

/** ktrader's published strategies, newest version first. This is all that a customer learns about them. */
export async function listStrategyNames({
  db,
}: Scope): Promise<StrategyName[]> {
  return db
    .select()
    .from(strategyNames)
    .orderBy(asc(strategyNames.id), desc(strategyNames.version))
}

/** The publisher's own strategies, newest version first. */
export async function listStrategies(
  scope: Publisher
): Promise<Omit<StoredStrategy, "manifest">[]> {
  return scope.db
    .select(omit(getTableColumns(strategyPackages), "manifest"))
    .from(strategyPackages)
    .where(by(scope))
    .orderBy(asc(strategyPackages.id), desc(strategyPackages.version))
}

export async function readStrategy(
  scope: Publisher,
  id: string,
  version: number
): Promise<StoredStrategy | null> {
  const [row] = await scope.db
    .select()
    .from(strategyPackages)
    .where(one(scope, id, version))
  return row ?? null
}

/**
 * Creates a version or changes one that is still a draft. Postgres refuses it for
 * a published version, and for an id that somebody else has.
 */
export async function saveStrategy(
  scope: Publisher,
  strategy: Omit<StoredStrategy, "accountId" | "state" | "createdTs">,
  now: number
): Promise<void> {
  await scope.db
    .insert(strategyPackages)
    .values({
      ...strategy,
      accountId: publisherOf(scope),
      state: "draft",
      createdTs: now,
    })
    .onConflictDoUpdate({
      target: [strategyPackages.id, strategyPackages.version],
      set: omit(strategy, "id", "version"),
    })
}

/** From now on nobody can change it. False when there is no such draft. */
export async function publishStrategy(
  scope: Publisher,
  id: string,
  version: number
): Promise<boolean> {
  const done = await scope.db
    .update(strategyPackages)
    .set({ state: "published" })
    .where(and(one(scope, id, version), eq(strategyPackages.state, "draft")))
    .returning({ id: strategyPackages.id })
  return done.length > 0
}

/** False when there is no such draft. */
export async function deleteStrategyDraft(
  scope: Publisher,
  id: string,
  version: number
): Promise<boolean> {
  const done = await scope.db
    .delete(strategyPackages)
    .where(and(one(scope, id, version), eq(strategyPackages.state, "draft")))
    .returning({ id: strategyPackages.id })
  return done.length > 0
}

const publisherOf = (scope: Publisher): string | null =>
  "accountId" in scope ? scope.accountId : null

function by(scope: Publisher): SQL {
  const accountId = publisherOf(scope)
  return accountId === null
    ? isNull(strategyPackages.accountId)
    : eq(strategyPackages.accountId, accountId)
}

const one = (scope: Publisher, id: string, version: number): SQL | undefined =>
  and(
    by(scope),
    eq(strategyPackages.id, id),
    eq(strategyPackages.version, version)
  )
