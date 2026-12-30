/**
 * How an order of a run changes with the size of the account, for the days that are
 * drawn again (`dayBook` in `account.ts`).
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
 * order, and at what the cash pays for, which grows with the account. When that
 * leaves less than `floor`, by the smallest trade, the order does not go out.
 */
export interface Scaling {
  raw: number
  least: number
  most: number
  cap: number
  cash: number
  floor: number
}

export type Growth = Pick<Scaling, "raw" | "least" | "most">

/**
 * How large an order would have been in an account `scale` times as large: to the
 * hundredth of a contract, as the bot buys them, and none where it is less than one.
 */
export function sizeAt(
  { raw, least, most, cap, cash, floor }: Scaling,
  scale: number
): Qty {
  const wanted = Math.min(most, Math.max(least, raw * scale))
  const size = Math.floor(Math.min(wanted, cap, cash * scale) + NEARLY)
  return size < floor ? 0 : size
}

/**
 * The smallest account, as a multiple of the one that was, in which the order is
 * this large. Infinity when it never is. It says the same as `sizeAt`, asked the
 * other way round.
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
