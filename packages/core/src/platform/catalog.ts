/**
 * What ktrader sells, as data. A product is a list of what it gives access to, so a
 * bundle is a product with a longer list. A published price never changes: a new price
 * is a new row, and customers keep the one they bought.
 */
import { isWhole } from "../go-live/values"
import { isAccess, liveGrants, missingAccess } from "./access"
import type { Access, Grant } from "./access"

export type Feature = "signals" | "bot" | "strategy"

export interface Product {
  id: string
  name: string
  state: "draft" | "on_sale" | "retired"
  grants: Access[]
}

export interface Price {
  id: string
  productId: string
  kind: "flat" | "profit_share" | "flat_and_profit_share"
  /** How often the flat amount is charged. A profit share is always worked out by the month. */
  interval: "month" | "year"
  /** Null for a price that is only a profit share. */
  amountCents: number | null
  /**
   * The share of the profit in hundredths of a percent. A price of the kind `flat` has
   * null or 0. For bot trading both mean no share. For a strategy null means the rate of
   * its contract type, and 0 means no share. `resolveShare` reads it that way.
   */
  shareBps: number | null
}

const FULL_SHARE = 10_000

/** What is wrong with a price, in one sentence. Null when it can be published. */
export function priceProblem({
  kind,
  amountCents,
  shareBps,
}: Price): string | null {
  if (kind === "profit_share") {
    if (amountCents !== null)
      return "A price that is only a profit share has no flat amount."
  } else if (!isWhole(amountCents) || amountCents < 0)
    return "The flat amount has to be in whole cents, zero or more."
  if (kind === "flat")
    return shareBps === null || shareBps === 0
      ? null
      : "A flat price has no profit share."
  return isWhole(shareBps) && shareBps > 0 && shareBps <= FULL_SHARE
    ? null
    : "The profit share has to be in whole hundredths of a percent, more than 0% and at most 100%."
}

const WORDS: Readonly<Record<Feature, string>> = {
  signals: "signals",
  bot: "bot trading",
  strategy: "a bot trading strategy",
}

/**
 * Why an account with these grants cannot buy a product now, in one sentence. Null when
 * it can. What the product itself gives counts, so a bundle can hold all the steps.
 */
export function purchaseProblem(
  product: Product,
  grants: readonly Grant[],
  now: number
): string | null {
  if (product.state !== "on_sale") return "This product is not on sale."
  if (product.grants.length === 0)
    return "This product does not give access to anything."
  if (!product.grants.every(isAccess))
    return "This product does not say clearly what it gives access to."
  const held = [...liveGrants(grants, now), ...product.grants]
  for (const wanted of product.grants) {
    const missing = missingAccess(held, wanted)
    if (missing)
      return `To buy ${WORDS[wanted.feature]} for ${wanted.contractTypeId} you need ${WORDS[missing.feature]} for it first.`
  }
  return null
}
