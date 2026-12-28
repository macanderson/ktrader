/**
 * A book cut to its best prices, for a browser. Kalshi's books go all the way
 * to the edge, and a page that shows the first few prices should not pay for
 * the rest four times a second.
 */
import type { Book, BookLevel, BookRest } from "../market"

/**
 * The best `levels` prices of each side, with a note of what was left out. A
 * book that fits comes back as it is, so `rest` is only there when something
 * is missing.
 */
export function shortenBook(book: Book, levels: number): Book {
  const { bids, asks, rest } = book
  if (bids.length <= levels && asks.length <= levels) return book
  const leftOut = (side: BookLevel[], before?: BookRest): BookRest => {
    const cut = side.slice(levels)
    return {
      levels: (before?.levels ?? 0) + cut.length,
      qty: cut.reduce((sum, { qty }) => sum + qty, before?.qty ?? 0),
    }
  }
  return {
    ...book,
    bids: bids.slice(0, levels),
    asks: asks.slice(0, levels),
    rest: { bids: leftOut(bids, rest?.bids), asks: leftOut(asks, rest?.asks) },
  }
}
