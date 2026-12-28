/**
 * What an account pays for and what it may use. The rule that reads the grants
 * is core's `isAllowed`. Only operators and jobs write here, because the payment
 * provider is the source.
 */
import { and, asc, eq, getTableColumns, sql } from "drizzle-orm"

import { noteForOperator } from "./audit"
import type { Opens } from "./catalog"
import type { GrantSource, SubscriptionState } from "./platform-words"
import { incoming, omit } from "./rows"
import {
  accessGrants,
  billingEvents,
  subscriptionItems,
  subscriptions,
} from "./schema"
import type { OperatorScope, Within } from "./tenancy"

export interface AccessGrant extends Opens {
  accountId: string
  id: string
  fromTs: number
  /** The first moment without access. Null while no end is known. */
  untilTs: number | null
  source: GrantSource
}

export interface SubscriptionItem {
  priceId: string
  providerItemId: string | null
}

export interface Subscription {
  accountId: string
  id: string
  state: SubscriptionState
  providerCustomerId: string | null
  providerSubscriptionId: string | null
  /** What is paid for now ends here. */
  periodEndTs: number | null
  createdTs: number
  /** When the provider said this. */
  updatedTs: number
  items: SubscriptionItem[]
}

/** All of them, also those that are over. */
export async function listGrants({
  db,
  accountId,
}: Within): Promise<AccessGrant[]> {
  return db
    .select()
    .from(accessGrants)
    .where(eq(accessGrants.accountId, accountId))
    .orderBy(asc(accessGrants.fromTs), asc(accessGrants.id))
}

/** Creates or changes a grant. End one by giving it an `untilTs`: that way it stays on record. */
export async function saveGrant(
  scope: OperatorScope,
  grant: AccessGrant
): Promise<void> {
  await scope.db
    .insert(accessGrants)
    .values(grant)
    .onConflictDoUpdate({
      target: [accessGrants.accountId, accessGrants.id],
      set: incoming(accessGrants),
    })
  await noteForOperator(scope, {
    accountId: grant.accountId,
    action: "grant.save",
    target: grant.id,
    detail: { ...omit(grant, "accountId", "id") },
  })
}

export async function listSubscriptions({
  db,
  accountId,
}: Within): Promise<Subscription[]> {
  const rows = await db
    .select({ subscription: subscriptions, item: subscriptionItems })
    .from(subscriptions)
    .leftJoin(
      subscriptionItems,
      and(
        eq(subscriptionItems.accountId, subscriptions.accountId),
        eq(subscriptionItems.subscriptionId, subscriptions.id)
      )
    )
    .where(eq(subscriptions.accountId, accountId))
    .orderBy(
      asc(subscriptions.createdTs),
      asc(subscriptions.id),
      asc(subscriptionItems.priceId)
    )
  const found = new Map<string, Subscription>()
  for (const { subscription, item } of rows) {
    const entry = found.get(subscription.id) ?? { ...subscription, items: [] }
    if (item)
      entry.items.push({
        priceId: item.priceId,
        providerItemId: item.providerItemId,
      })
    found.set(subscription.id, entry)
  }
  return [...found.values()]
}

/** Whose subscription the provider is talking about. */
export async function findSubscription(
  { db }: OperatorScope,
  providerSubscriptionId: string
): Promise<Omit<Subscription, "items"> | null> {
  const [row] = await db
    .select(getTableColumns(subscriptions))
    .from(subscriptions)
    .where(eq(subscriptions.providerSubscriptionId, providerSubscriptionId))
  return row ?? null
}

/** Takes over what the provider said, items included. False when something newer is here already. */
export async function saveSubscription(
  { db }: OperatorScope,
  { items, ...subscription }: Subscription
): Promise<boolean> {
  const { accountId, id } = subscription
  const saved = await db
    .insert(subscriptions)
    .values(subscription)
    .onConflictDoUpdate({
      target: [subscriptions.accountId, subscriptions.id],
      set: omit(incoming(subscriptions), "createdTs"),
      setWhere: sql`excluded.updated_ts >= ${subscriptions.updatedTs}`,
    })
    .returning({ id: subscriptions.id })
  if (saved.length === 0) return false
  await db
    .delete(subscriptionItems)
    .where(
      and(
        eq(subscriptionItems.accountId, accountId),
        eq(subscriptionItems.subscriptionId, id)
      )
    )
  if (items.length > 0)
    await db
      .insert(subscriptionItems)
      .values(items.map((item) => ({ ...item, accountId, subscriptionId: id })))
  return true
}

/**
 * Does what a payment event asks for, once. The provider sends an event again
 * until it hears that it arrived, and sometimes twice at the same time: the
 * second one waits for the first and then finds it done. When `work` fails, all
 * of it is undone and the next delivery starts over. True when `work` ran.
 */
export async function handleBillingEvent(
  { db }: OperatorScope,
  id: string,
  now: number,
  work: () => Promise<void>
): Promise<boolean> {
  await db
    .insert(billingEvents)
    .values({ id, receivedTs: now })
    .onConflictDoNothing()
  const [event] = await db
    .select({ handledTs: billingEvents.handledTs })
    .from(billingEvents)
    .where(eq(billingEvents.id, id))
    .for("update")
  if (event?.handledTs != null) return false
  await work()
  await db
    .update(billingEvents)
    .set({ handledTs: now })
    .where(eq(billingEvents.id, id))
  return true
}
