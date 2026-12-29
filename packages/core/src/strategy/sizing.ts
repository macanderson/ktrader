/**
 * How many contracts one bot buys when its strategy wants to get in.
 *
 * The strategy decides what to buy and at what price, once for all of its bots. The
 * size and the limits belong to each bot. A tight limit makes the order smaller and
 * does not stop the bot from trading.
 */
import type { MarketView } from "../engine"
import type { OrderRequest, RiskLimits } from "../orders"
import { checkOrder } from "../risk/limits"
import type { OrderContext } from "../risk/limits"
import type { Sizing } from "../rule"
import { entryPrice, entrySize } from "../rules/signal"
import { CONTRACT } from "../units"
import type { Qty } from "../units"
import { toRule } from "./body"
import type { StrategyBody } from "./body"

/** An entry that a strategy wants. For orders that get out, the size is what is held. */
export interface EntryDecision {
  body: StrategyBody
  /** The market as the strategy saw it when it decided. */
  view: MarketView
  /** The order as it is about to be sent, with its id and its expiry (`commandsOf`). A size in it is ignored. */
  order: Omit<OrderRequest, "qty">
}

/** What the limits are measured against for this one bot. */
export type SizingAccount = Pick<
  OrderContext,
  "now" | "account" | "orders" | "sentTimes"
>

export type SizedOrder =
  /** Whole contracts, at least one. */
  | { qty: Qty; reason: null }
  /** Not one contract fits, and why. */
  | { qty: 0; reason: string }

/**
 * The size that the bot asks for, or the largest one that its limits allow.
 *
 * It asks `checkOrder`, so whatever it answers passes the last gate if nothing changes
 * in between. That gate still looks at every order before it leaves.
 *
 * A strategy that quotes both sides needs both orders in the same size: size them one
 * after the other, with the first among `account.orders`, and use the smaller answer.
 *
 * @param limits Null when no limits could be read. Then nothing fits.
 */
export function sizeOrder(
  sizing: Sizing,
  { body, view, order }: EntryDecision,
  account: SizingAccount,
  limits: RiskLimits | null
): SizedOrder {
  const rule = toRule(body, sizing)
  const side = order.book === "bid" ? "yes" : "no"
  const price = entryPrice(rule, side, view)
  if (price === null) return { qty: 0, reason: "There is no price to buy at." }
  const wanted = Math.floor(entrySize(rule, side, price, view) / CONTRACT)
  if (!(wanted >= 1))
    return { qty: 0, reason: "The stake does not buy one contract." }

  const { spec, quoteAgeMs } = view
  const problemWith = (contracts: number): string | null => {
    const check = checkOrder(
      { ...order, qty: contracts * CONTRACT },
      { ...account, spec, quoteAgeMs, limits }
    )
    return check.ok ? null : check.reason
  }
  if (problemWith(wanted) === null)
    return { qty: wanted * CONTRACT, reason: null }
  const reason = problemWith(1)
  if (reason !== null) return { qty: 0, reason }
  // One contract fits and `wanted` does not. The answer is in between.
  let fits = 1
  let tooMany = wanted
  while (tooMany - fits > 1) {
    const middle = Math.floor((fits + tooMany) / 2)
    if (problemWith(middle) === null) fits = middle
    else tooMany = middle
  }
  return { qty: fits * CONTRACT, reason: null }
}
