/**
 * Whether the price an order saw is gone by the time the order arrives, as far as
 * bars can say. One answer for every replay that asks: the replay asks it for its
 * hard case (`gone` in `ReplaySettings`), and the checks of a result run that case
 * (`laterFills` in `robust.ts`).
 *
 * Bars have one price each. An order that trades at once arrives a moment after
 * the rule decided, far less than a bar later, so no bar shows the price it finds.
 * On the order book a price that is on its way has often moved a step by then. An
 * order with room for that step still fills. An order at the very price it saw does
 * not fill once that price is gone.
 *
 * Bars show that a price moved, not when. Left to itself the replay lets an order
 * meet the last price the bars show, as if every move came after the order, so an
 * order misses less often there than at the exchange. This is the other end: every
 * move away by the next bar counts as one that came before the order. That is the
 * hard case, and live part of these orders still fill.
 */
import type { MarketBars } from "../backtest"
import type { BookSide } from "../orders"
import type { Price } from "../units"

type Quotes = Pick<MarketBars, "bid" | "ask">

/**
 * The price an order on this side trades against at the end of a bar: the ask for
 * an order that buys YES, the bid for one that sells it. Null when nobody is there,
 * and for a bar the market does not have.
 */
export function offeredAt(
  bars: Quotes,
  book: BookSide,
  bar: number
): Price | null {
  const price = (book === "bid" ? bars.ask : bars.bid)[bar]
  return price ? price : null
}

/**
 * Whether an order that trades at once finds the price it saw gone. `limit` is the
 * worst YES price the order takes, and `bar` the last bar that had ended when the
 * rule decided.
 *
 * Only an order at the very price it saw can find it gone: by the next bar that
 * side is worse than the price, or nobody is left on it. With room the order pays
 * the step, and an order below the price it saw never traded at once. After the
 * last bar of a market there is nothing to compare with.
 */
export function priceIsGone(
  bars: Quotes,
  book: BookSide,
  limit: Price,
  bar: number
): boolean {
  const seen = offeredAt(bars, book, bar)
  if (seen === null || limit !== seen || bar + 1 >= bars.ask.length)
    return false
  const next = offeredAt(bars, book, bar + 1)
  if (next === null) return true
  return book === "bid" ? next > seen : next < seen
}
