/**
 * What the bot's own orders leave of a book.
 *
 * A strategy asks for no more than the book offers at prices that it still buys
 * at (`withinBook` in `@ktrader/core`). The book does not show an order of the bot
 * before that has traded. So when several strategies trade one market, each would
 * count the same contracts, and the later order would pay for them at the next
 * price, where its rule may see no edge.
 */
import type { Book, BookLevel, Order, Price, Qty } from "@ktrader/core"
import type { MarketView } from "@ktrader/core/engine"

/** One that waits takes nothing, and one that the exchange has answered has taken its part: the book shows that. */
const isOnItsWay = ({ status, postOnly }: Order): boolean =>
  status === "pending" && !postOnly

/** One side of the book. Quotes and books come by themselves, so for a moment their best prices can differ. A rule goes by the quote, so then the quote's own size counts, if it names one. */
function shown(
  levels: readonly BookLevel[],
  price: Price | null,
  qty: Qty
): readonly BookLevel[] {
  if (levels[0]?.price === price) return levels
  return price !== null && qty > 0 ? [{ price, qty }] : []
}

/** The levels without what an order takes: from the best price on, up to its limit. */
function without(
  levels: readonly BookLevel[],
  { book, price: limit, qty, filledQty }: Order
): BookLevel[] {
  let left = qty - filledQty
  return levels.map((level) => {
    const isInReach =
      book === "bid" ? level.price <= limit : level.price >= limit
    const got = isInReach ? Math.min(left, level.qty) : 0
    left -= got
    return { ...level, qty: level.qty - got }
  })
}

/**
 * The book without what orders that are on their way will take when they arrive,
 * each after the one before it. An order that buys YES takes the asks. One that
 * buys NO or sells YES takes the bids. A price that is used up stays in the list
 * with nothing in it: it is still the best price that the rule saw.
 *
 * @param orders The open orders, oldest first. The orders of this look are among them.
 */
export function bookLeft(
  { spec: { ticker }, ts, bid, bidQty, ask, askQty }: MarketView,
  book: Book | null,
  orders: readonly Order[]
): Book | null {
  const ahead = orders.filter((one) => one.ticker === ticker && isOnItsWay(one))
  if (ahead.length === 0) return book
  let bids = shown(book?.bids ?? [], bid, bidQty)
  let asks = shown(book?.asks ?? [], ask, askQty)
  for (const order of ahead)
    if (order.book === "bid") asks = without(asks, order)
    else bids = without(bids, order)
  return { ...(book ?? { ticker, ts }), bids: [...bids], asks: [...asks] }
}
