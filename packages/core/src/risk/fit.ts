/**
 * The largest size of an order that the limits allow, to the hundredth of a
 * contract. A tight limit makes an order smaller and does not stop the bot from
 * trading.
 */
import type { OrderRequest } from "../orders"
import { cost, opposite } from "../units"
import type { Micros, Qty } from "../units"
import { ROUNDING } from "./account"
import { checkOrder } from "./limits"
import type { OrderContext } from "./limits"

export type FittedOrder =
  /**
   * What can leave: a hundredth of a contract at least, and never more than was
   * asked for. `cut` says which limit made it smaller. It is null when none did:
   * then the order fits as it is, or all that came off is the money that the check
   * keeps for rounding. So whether the order got smaller is told by `qty` alone.
   */
  | { ok: true; qty: Qty; cut: string | null }
  /** Not even a hundredth of a contract fits, and why. */
  | { ok: false; reason: string }

/**
 * The most that comes off an order to leave room for rounding: the cent that the
 * check keeps, and the hundredth of a contract that no longer fits beside it.
 */
const FOR_ROUNDING: Micros = 2 * ROUNDING

/**
 * It asks `checkOrder`, so whatever it answers passes the last gate if nothing
 * changes in between.
 *
 * @param step What an order is made smaller by: a hundredth of a contract, or a whole one (`sizeStep`).
 */
export function fitOrder(
  request: OrderRequest,
  context: OrderContext,
  step: Qty = 1
): FittedOrder {
  const { book, price, qty } = request
  const problemWith = (size: Qty): string | null => {
    const check = checkOrder({ ...request, qty: size }, context)
    return check.ok ? null : check.reason
  }
  const cut = problemWith(qty)
  if (cut === null) return { ok: true, qty, cut: null }
  // A size that is no whole number of hundredths has no smaller one to look for.
  const reason = Number.isSafeInteger(qty) && qty > 0 ? problemWith(step) : cut
  if (reason !== null) return { ok: false, reason }
  // One step fits and all of it does not. The answer is in between.
  let steps = 1
  let tooMany = Math.ceil(qty / step)
  while (tooMany - steps > 1) {
    const middle = Math.floor((steps + tooMany) / 2)
    if (problemWith(middle * step) === null) steps = middle
    else tooMany = middle
  }
  const fits = steps * step
  const cameOff = cost(book === "bid" ? price : opposite(price), qty - fits)
  // The room for rounding is a matter of hundredths. In whole contracts it was a limit that took one off.
  const isRounding = step === 1 && cameOff <= FOR_ROUNDING
  return { ok: true, qty: fits, cut: isRounding ? null : cut }
}
