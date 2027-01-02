/** When the experiment own-bid-in-front-in-wide-5-pm-books bids, and at what price. Pure. */
import { CENT, opposite, PRICE_ONE, qtyFromContracts } from "@ktrader/core"
import type { Book, Price, Qty, Side } from "@ktrader/core"
import { fromNewYork, newYork } from "@ktrader/core/time"

const HOUR = 3_600_000

/** The most of one side of one level in a day. */
export const MOST = qtyFromContracts(10)
const WIDE: Price = 5 * CENT
const FRONT: Price = CENT
const EDGE = 0.03

export type NoBid = "no_book" | "narrow" | "forecast"

/** `price` is that of the side that is bought, so a bid for NO is not on the YES scale. */
export function bidFor(
  side: Side,
  quote: { bid: Price | null; ask: Price | null },
  /** Our chance of YES. */
  chance: number
): { price: Price; value: number } | NoBid {
  const { bid, ask } = quote
  if (bid === null || ask === null) return "no_book"
  if (ask - bid <= WIDE) return "narrow"
  const price = (side === "yes" ? bid : opposite(ask)) + FRONT
  const value = side === "yes" ? chance : 1 - chance
  // The hair is that of the study: exactly 3 cents count.
  return value - price / PRICE_ONE >= EDGE - 1e-9
    ? { price, value }
    : "forecast"
}

/** The 5 PM close that is traded at `ts` or next: bids stand from 24 hours to 1 hour before it. */
export function nextClose(ts: number): number {
  const { year, month, day } = newYork(ts)
  for (const later of [0, 1]) {
    const date = new Date(Date.UTC(year, month - 1, day + later))
    const close = fromNewYork(
      date.getUTCFullYear(),
      date.getUTCMonth() + 1,
      date.getUTCDate(),
      17
    )
    if (close !== null && ts < close - HOUR) return close
  }
  throw new Error("There is no 5 PM in New York within a day.")
}

export const isBidTime = (ts: number, closeTs: number): boolean =>
  ts >= closeTs - 24 * HOUR && ts < closeTs - HOUR

export const keyOf = (of: { ticker: string; side: Side }): string =>
  `${of.ticker} ${of.side}`

export const isCrossed = ({ bids, asks }: Book): boolean =>
  !!bids[0] && !!asks[0] && bids[0].price >= asks[0].price

/** Contracts of others that a bid would trade with at once. */
export function offeredTo(
  { side, price }: { side: Side; price: Price },
  book: Book
): Qty {
  const meets =
    side === "yes"
      ? book.asks.filter((level) => level.price <= price)
      : book.bids.filter((level) => level.price >= opposite(price))
  return meets.reduce((sum, level) => sum + level.qty, 0)
}
