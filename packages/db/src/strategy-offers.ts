/**
 * The strategies that the super user shared with users: in words, for all of them or for
 * some (`strategy-shares.ts`), and with the rule as it was that day.
 *
 * Nothing is shared by itself. A version without a row here is nobody's but the super user's,
 * and a newer version or a changed rule has another id, so it has none. Postgres decides what
 * a tenant sees: the policy of the table hides every other row, and a tenant has no right to
 * read a rule at all.
 *
 * "Shared" is the only word for this. A version that is "published" is one of the catalog.
 */
import type { Rule } from "@ktrader/core"
import { bodyHash } from "@ktrader/core/strategy/catalog"
import { newRuleToStore, readRule } from "@ktrader/core/strategy/upgrade"
import { and, asc, eq, isNotNull, isNull, or } from "drizzle-orm"

import { noteForOperator } from "./audit"
import { strategyOffers, strategyShares } from "./schema"
import { endStrategyShare, shareStrategy } from "./strategy-shares"
import type { AccountScope, OperatorScope } from "./tenancy"

/** What a user reads of a strategy that is shared with them. */
export interface SharedStrategy {
  versionId: string
  name: string
  explanation: string
  /** `bodyHash` of the rule, for the bot and the server. No page gets it. */
  ruleHash: string
}

/** Somebody that a strategy is shared with. */
export interface Sharer {
  accountId: string
  userId: string
}

/** The same as the super user has it. */
export interface StrategyOffer extends SharedStrategy {
  isForAll: boolean
  /** Those who have it by name, also while it is for all. */
  users: Sharer[]
  updatedTs: number
}

export interface OfferWish {
  versionId: string
  name: string
  explanation: string
  rule: Rule
  isForAll: boolean
  /** Everybody who shall have it by name. Somebody who is missing loses it. */
  users: readonly Sharer[]
}

/** The id of a rule that the owner saved. A changed rule is another one, so sharing never follows a change. */
export const ownVersionId = (rule: Rule): string =>
  `own-${bodyHash(rule).slice(0, 32)}@1`

const isSame = (a: Sharer, b: Sharer): boolean =>
  a.accountId === b.accountId && a.userId === b.userId

/** Every strategy that is or was shared, for the super user. */
export async function listStrategyOffers({
  db,
}: OperatorScope): Promise<StrategyOffer[]> {
  const [offers, shares] = await Promise.all([
    db.select().from(strategyOffers).orderBy(asc(strategyOffers.versionId)),
    db
      .select()
      .from(strategyShares)
      .where(isNull(strategyShares.endedTs))
      .orderBy(asc(strategyShares.accountId), asc(strategyShares.userId)),
  ])
  return offers.map(({ versionId, name, explanation, ...offer }) => ({
    ...{ versionId, name, explanation, ruleHash: offer.ruleHash },
    isForAll: offer.forAllTs !== null,
    users: shares
      .filter((share) => share.versionId === versionId)
      .map(({ accountId, userId }) => ({ accountId, userId })),
    updatedTs: offer.updatedTs,
  }))
}

/**
 * Says who may use a strategy from now on: all users, those that are named, or nobody. The
 * rule is kept the first time and never changes after that.
 */
export async function saveStrategyOffer(
  scope: OperatorScope,
  { versionId, name, explanation, rule, isForAll, users }: OfferWish,
  now: number
): Promise<void> {
  const { db } = scope
  const ruleHash = bodyHash(rule)
  const [before] = await db
    .select()
    .from(strategyOffers)
    .where(eq(strategyOffers.versionId, versionId))
    .for("update")
  if (before && before.ruleHash !== ruleHash)
    throw new Error(`${versionId} was shared with another rule.`)
  const forAllTs = isForAll ? (before?.forAllTs ?? now) : null
  const said = { name: name.trim(), explanation: explanation.trim() }
  await db
    .insert(strategyOffers)
    .values({
      ...{ versionId, ...said, ruleHash, forAllTs, updatedTs: now },
      rule: newRuleToStore(rule),
    })
    .onConflictDoUpdate({
      target: strategyOffers.versionId,
      set: { ...said, forAllTs, updatedTs: now },
    })
  const held: Sharer[] = await db
    .select()
    .from(strategyShares)
    .where(
      and(
        eq(strategyShares.versionId, versionId),
        isNull(strategyShares.endedTs)
      )
    )
  for (const { accountId, userId } of users)
    if (!held.some((one) => isSame(one, { accountId, userId })))
      await shareStrategy(scope, { accountId, userId, versionId }, now)
  for (const { accountId, userId } of held)
    if (!users.some((one) => isSame(one, { accountId, userId })))
      await endStrategyShare(scope, { accountId, userId, versionId }, now)
  if (isForAll !== (before?.forAllTs != null))
    await noteForOperator(scope, {
      action: isForAll ? "strategy.share_all" : "strategy.unshare_all",
      target: versionId,
    })
}

/** What whoever asks may use now, and nothing about any other strategy. */
export async function listSharedStrategies({
  db,
  accountId,
  viewer,
}: AccountScope): Promise<SharedStrategy[]> {
  const { versionId, name, explanation, ruleHash } = strategyOffers
  return db
    .selectDistinct({ versionId, name, explanation, ruleHash })
    .from(strategyOffers)
    .leftJoin(
      strategyShares,
      and(
        eq(strategyShares.versionId, versionId),
        eq(strategyShares.accountId, accountId),
        eq(strategyShares.userId, viewer.userId),
        isNull(strategyShares.endedTs)
      )
    )
    .where(
      or(isNotNull(strategyOffers.forAllTs), isNotNull(strategyShares.userId))
    )
    .orderBy(asc(name), asc(versionId))
}

/**
 * The rule of a strategy that `listSharedStrategies` just named, for the server to hand to the
 * bot. Null when there is none, and when the stored rule is not the one that was shared.
 */
export async function readOfferedRule(
  { db }: OperatorScope,
  { versionId, ruleHash }: Pick<SharedStrategy, "versionId" | "ruleHash">
): Promise<Rule | null> {
  const [row] = await db
    .select({ rule: strategyOffers.rule })
    .from(strategyOffers)
    .where(eq(strategyOffers.versionId, versionId))
  const read = row && readRule(row.rule)
  return read?.ok && bodyHash(read.rule) === ruleHash ? read.rule : null
}
