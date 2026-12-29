/**
 * The largest size of an order that the limits allow. A tight limit makes an
 * order smaller and does not stop the bot from trading.
 */
import type { OrderRequest } from "../orders"
import { CONTRACT } from "../units"
import type { Qty } from "../units"
import { checkOrder } from "./limits"
import type { OrderContext } from "./limits"

export type FittedOrder =
  /** Whole contracts, at least one. `cut` says which limit made it smaller, null when it fits as it is. */
  | { ok: true; qty: Qty; cut: string | null }
  /** Not one contract fits, and why. */
  | { ok: false; reason: string }

/**
 * It asks `checkOrder`, so whatever it answers passes the last gate if nothing
 * changes in between.
 */
export function fitOrder(
  request: OrderRequest,
  context: OrderContext
): FittedOrder {
  const problemWith = (qty: Qty): string | null => {
    const check = checkOrder({ ...request, qty }, context)
    return check.ok ? null : check.reason
  }
  const cut = problemWith(request.qty)
  if (cut === null) return { ok: true, qty: request.qty, cut: null }
  const reason = problemWith(CONTRACT)
  if (reason !== null) return { ok: false, reason }
  // One contract fits and all of them do not. The answer is in between.
  let fits = 1
  let tooMany = Math.ceil(request.qty / CONTRACT)
  while (tooMany - fits > 1) {
    const middle = Math.floor((fits + tooMany) / 2)
    if (problemWith(middle * CONTRACT) === null) fits = middle
    else tooMany = middle
  }
  return { ok: true, qty: fits * CONTRACT, cut }
}
