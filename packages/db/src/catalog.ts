/**
 * What is for sale: products, what they open, and their prices. Customers see
 * the products that are not drafts and the prices that are published. Operators
 * write all of it.
 */
import { and, asc, eq, isNotNull, isNull } from "drizzle-orm"

import { noteForOperator } from "./audit"
import type {
  GrantFeature,
  PriceInterval,
  PriceKind,
  ProductState,
} from "./platform-words"
import { incoming, omit } from "./rows"
import {
  contractTypeState,
  prices,
  productGrants,
  products,
  strategyState,
} from "./schema"
import type { OperatorScope, Scope } from "./tenancy"

/** What a grant opens. */
export interface Opens {
  feature: GrantFeature
  contractTypeId: string
  /** Set for `strategy`, null for the other two. */
  strategyId: string | null
}

export interface Product {
  id: string
  name: string
  state: ProductState
  grants: Opens[]
}

export interface Price {
  id: string
  productId: string
  kind: PriceKind
  interval: PriceInterval
  /** Null for a price that is only a profit share. */
  amountCents: number | null
  /** In 1/100 of a percent. */
  shareBps: number | null
  /** What the payment provider calls it. Null until it knows about it. */
  providerPriceId: string | null
  /** Null while it is a draft. */
  publishedTs: number | null
  /** When it was taken off sale. Whoever has it keeps it. */
  retiredTs: number | null
}

/** Whether something is on sale, and how many bots there is room for. */
export interface SaleState {
  onSale: boolean
  /** Null for no limit. */
  places: number | null
  changedTs: number
}

export async function listProducts({ db }: Scope): Promise<Product[]> {
  const rows = await db
    .select({ product: products, grant: productGrants })
    .from(products)
    .leftJoin(productGrants, eq(productGrants.productId, products.id))
    .orderBy(
      asc(products.id),
      asc(productGrants.contractTypeId),
      asc(productGrants.feature),
      asc(productGrants.strategyId)
    )
  const found = new Map<string, Product>()
  for (const { product, grant } of rows) {
    const entry = found.get(product.id) ?? { ...product, grants: [] }
    if (grant) entry.grants.push(omit(grant, "productId"))
    found.set(product.id, entry)
  }
  return [...found.values()]
}

/** Creates or changes a product, with exactly these grants. */
export async function saveProduct(
  scope: OperatorScope,
  { id, name, state, grants }: Product
): Promise<void> {
  const { db } = scope
  await db
    .insert(products)
    .values({ id, name, state })
    .onConflictDoUpdate({ target: products.id, set: incoming(products) })
  await db.delete(productGrants).where(eq(productGrants.productId, id))
  if (grants.length > 0)
    await db
      .insert(productGrants)
      .values(grants.map((grant) => ({ ...grant, productId: id })))
  await noteForOperator(scope, {
    action: "product.save",
    target: id,
    detail: { name, state, grants },
  })
}

export async function listPrices({ db }: Scope): Promise<Price[]> {
  return db.select().from(prices).orderBy(asc(prices.productId), asc(prices.id))
}

/** Creates a price or changes one that is still a draft. Postgres refuses it for a published one. */
export async function savePrice(
  scope: OperatorScope,
  price: Omit<Price, "publishedTs" | "retiredTs">
): Promise<void> {
  await scope.db
    .insert(prices)
    .values({ ...price, publishedTs: null, retiredTs: null })
    .onConflictDoUpdate({
      target: prices.id,
      set: omit(incoming(prices), "publishedTs", "retiredTs"),
    })
  await noteForOperator(scope, {
    action: "price.save",
    target: price.id,
    detail: { ...price },
  })
}

/** From now on customers can see it and nobody can change it. False when there is no such draft. */
export async function publishPrice(
  scope: OperatorScope,
  id: string,
  now: number
): Promise<boolean> {
  const done = await scope.db
    .update(prices)
    .set({ publishedTs: now })
    .where(and(eq(prices.id, id), isNull(prices.publishedTs)))
    .returning({ id: prices.id })
  if (done.length === 0) return false
  await noteForOperator(scope, { action: "price.publish", target: id })
  return true
}

/** Takes a published price off sale for good. False when it is not on sale. */
export async function retirePrice(
  scope: OperatorScope,
  id: string,
  now: number
): Promise<boolean> {
  const done = await scope.db
    .update(prices)
    .set({ retiredTs: now })
    .where(
      and(
        eq(prices.id, id),
        isNotNull(prices.publishedTs),
        isNull(prices.retiredTs)
      )
    )
    .returning({ id: prices.id })
  if (done.length === 0) return false
  await noteForOperator(scope, { action: "price.retire", target: id })
  return true
}

/** By contract type. One that is not in here is not on sale. */
export async function readContractTypeStates({
  db,
}: Scope): Promise<Record<string, SaleState>> {
  const rows = await db.select().from(contractTypeState)
  return Object.fromEntries(
    rows.map(({ contractTypeId, ...state }) => [contractTypeId, state])
  )
}

export async function saveContractTypeState(
  scope: OperatorScope,
  contractTypeId: string,
  state: SaleState
): Promise<void> {
  await scope.db
    .insert(contractTypeState)
    .values({ ...state, contractTypeId })
    .onConflictDoUpdate({
      target: contractTypeState.contractTypeId,
      set: incoming(contractTypeState),
    })
  await noteForOperator(scope, {
    action: "contract_type.state",
    target: contractTypeId,
    detail: { ...state },
  })
}

/** By strategy. The signals of one that is not in here do not go to customers. */
export async function readStrategyStates({
  db,
}: Scope): Promise<Record<string, SaleState>> {
  const rows = await db.select().from(strategyState)
  return Object.fromEntries(
    rows.map(({ strategyId, ...state }) => [strategyId, state])
  )
}

export async function saveStrategyState(
  scope: OperatorScope,
  strategyId: string,
  state: SaleState
): Promise<void> {
  await scope.db
    .insert(strategyState)
    .values({ ...state, strategyId })
    .onConflictDoUpdate({
      target: strategyState.strategyId,
      set: incoming(strategyState),
    })
  await noteForOperator(scope, {
    action: "strategy.state",
    target: strategyId,
    detail: { ...state },
  })
}
