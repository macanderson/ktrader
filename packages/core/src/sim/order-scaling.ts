/**
 * How an order of a run changes with the size of the account, for the days that are
 * drawn again (`dayBook` in `account.ts`), and what several orders make of one look at a book.
 */
import type { Qty } from "../units"

/** A size this close below a hundredth of a contract is that hundredth: the sizer counts the same way. */
export const NEARLY = 1e-9

/**
 * How the size of one order answers to the size of the account. All of it counts
 * hundredths of a contract, as a `Qty` does, for the account as it was, and none of
 * it need be a whole number. In an account `scale` times as large the sizer wants `raw`
 * times `scale`, kept between `least` and `most`. A size that is fixed has no
 * `raw`, and its `least` is that size. The order then stops at `cap`, the largest
 * order or all that its look at the book offered, and at what the cash pays for, which
 * grows with the account. When the largest order or the cash leaves less than `floor`, by
 * the smallest trade, the order does not go out. One that only the book made smaller does,
 * so `floor` is never above what the look offered.
 */
export interface Scaling {
  raw: number
  least: number
  most: number
  cap: number
  cash: number
  floor: number
  /** Only for an order that found other orders ahead of it at its look. */
  behind?: Behind
}

/**
 * One look at one side of the book of a contract. All orders of an account that are decided
 * at that moment share it, whichever strategy sends them: each finds what those before it leave.
 */
export interface BookLook {
  ts: number
  /** What the book offered. */
  offer: Qty
  /** The orders that take from it, in the order they went out. */
  takers: Taker[]
}

/** An order that takes from a book when it arrives. One that waits there takes nothing. */
interface Taker {
  /** Which strategy on which market sent it, and the name of the order there. */
  place: number
  clientId: string
  qty: Qty
  /** For all of the order, also for the part that sets off what is held. */
  scaling: Scaling
}

/** An order that finds only what the first `ahead` takers of `look` leave. */
interface Behind {
  look: BookLook
  ahead: number
  /** How much of the size that was held against the book this order is. */
  share: number
}

/** What a look has left for the next order. The bot counts the same way (`apps/bot/src/book-left.ts`). */
export const leftOf = ({ offer, takers }: BookLook): Qty =>
  Math.max(
    0,
    takers.reduce((left, { qty }) => left - qty, offer)
  )

export type Growth = Pick<Scaling, "raw" | "least" | "most">

/**
 * How large an order would have been in an account `scale` times as large: to the
 * hundredth of a contract, as the bot buys them, and none where it is less than one.
 */
export const sizeAt = (scaling: Scaling, scale: number): Qty =>
  sized(scaling, scale, scaling.behind ? leftAt(scaling.behind, scale) : null)

/** @param left What the orders ahead leave of the look. Null when there are none. */
function sized(
  { raw, least, most, cap, cash, floor, behind }: Scaling,
  scale: number,
  left: number | null
): Qty {
  const found = left === null ? Infinity : left * (behind?.share ?? 1)
  const wanted = Math.min(most, found, Math.max(least, raw * scale))
  const size = Math.floor(Math.min(wanted, cap, cash * scale) + NEARLY)
  return size < Math.min(floor, Math.floor(found + NEARLY)) ? 0 : size
}

/** What the orders ahead leave of a look in an account `scale` times as large, where they are larger or smaller too. */
function leftAt({ look, ahead }: Behind, scale: number): number {
  let left = look.offer
  for (let i = 0; i < ahead; i++) {
    const scaling = look.takers[i]?.scaling
    if (scaling === undefined) break
    // One of the same look finds what is left so far. Working that out anew for each would double the work with every order.
    left -=
      scaling.behind?.look === look
        ? sized(scaling, scale, left)
        : sizeAt(scaling, scale)
    if (left <= 0) return 0
  }
  return left
}

/**
 * The smallest account, as a multiple of the one that was, in which the order is
 * this large. Infinity when it never is. It says the same as `sizeAt`, asked the
 * other way round. Not for an order that is `behind` others: a larger account can leave
 * it less, so no account is the smallest one.
 */
export function scaleFor(
  { raw, least, most, cap, cash, floor }: Scaling,
  qty: Qty
): number {
  // The first hundredths come all at once, with the smallest trade.
  const size = Math.max(qty, floor) - NEARLY
  if (size > cap || size > most) return Infinity
  // The cash has to pay for it, and the sizer has to ask for it.
  return Math.max(size / cash, least >= size ? 0 : size / raw)
}
