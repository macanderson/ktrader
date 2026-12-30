/**
 * The favorites of the catalog (`strategy/catalog.ts`): the learned odds, bought
 * in every minute, but only on the side that already costs 70¢ or more.
 *
 * Like the rules they are built from, these never change. Another rule is another
 * version in the catalog.
 */
import type { Rule } from "../rule"
import { EVERY_MINUTE } from "./learned-odds"

/** Every minute, but only the side that already costs 70¢ or more. */
export const FAVORITES: Rule = {
  ...EVERY_MINUTE,
  filters: {
    ...EVERY_MINUTE.filters,
    price: { ...EVERY_MINUTE.filters.price, min: 70 },
  },
}

/**
 * The same with an order that may pay up to 10¢ more than the price it saw. It
 * pays what is offered, so it only pays more when the price has moved on the way.
 * This is what a bot trades while its owner has chosen nothing.
 */
export const FAVORITES_PAY_MORE: Rule = {
  ...FAVORITES,
  order: { kind: "take", maxSlippage: 10 },
}
