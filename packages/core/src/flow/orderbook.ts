/**
 * One market's order book, kept exact from a snapshot and the changes that
 * follow it. Safe in the browser. The one book of the socket, the recorder and
 * the variables (`../variables`).
 */
import type { Book, BookLevel } from "../market"
import type { BookSide } from "../orders"
import type { Price, Qty } from "../units"

/** Price levels on the YES scale, in any order. */
export type Levels = Iterable<readonly [Price, Qty]>

export class LiveBook {
  private readonly levels: Record<BookSide, Map<Price, Qty>>
  /** Kept up to date with every change, because it is asked for far more often than it moves. */
  private readonly best: Record<BookSide, Price | null>
  /** `Book.seq`. Set by who reads the exchange's messages. */
  seq: number | null = null

  constructor(
    readonly ticker: string,
    bids: Levels,
    asks: Levels,
    /** When it last changed. */
    public ts: number
  ) {
    this.levels = { bid: solid(bids), ask: solid(asks) }
    this.best = {
      bid: findBest("bid", this.levels.bid.keys()),
      ask: findBest("ask", this.levels.ask.keys()),
    }
  }

  /**
   * Adds `delta` contracts at a price, or takes them away. False when the book
   * does not hold that many: something was missed and only a new snapshot helps.
   */
  change(side: BookSide, price: Price, delta: Qty, ts: number): boolean {
    const levels = this.levels[side]
    const qty = (levels.get(price) ?? 0) + delta
    if (qty < 0) return false
    this.ts = ts
    const best = this.best[side]
    if (qty > 0) {
      levels.set(price, qty)
      if (best === null || isBetter(side, price, best)) this.best[side] = price
    } else {
      levels.delete(price)
      if (price === best) this.best[side] = findBest(side, levels.keys())
    }
    return true
  }

  /** The best price of one side and how much is there. */
  top(side: BookSide): BookLevel | null {
    const price = this.best[side]
    return price === null
      ? null
      : { price, qty: this.levels[side].get(price) ?? 0 }
  }

  /** Bids at or above the offers would have traded with each other, so one of the two is wrong or already gone. */
  get isCrossed(): boolean {
    const { bid, ask } = this.best
    return bid !== null && ask !== null && bid >= ask
  }

  /** The whole book, sorted. A copy: later changes do not show in it. */
  read(ts = this.ts): Book {
    const side = (name: BookSide): BookLevel[] =>
      Array.from(this.levels[name], ([price, qty]) => ({ price, qty })).sort(
        (a, b) => (isBetter(name, a.price, b.price) ? -1 : 1)
      )
    return {
      ...{ ticker: this.ticker, ts, bids: side("bid"), asks: side("ask") },
      ...(this.seq !== null && { seq: this.seq }),
    }
  }
}

const solid = (levels: Levels): Map<Price, Qty> =>
  new Map([...levels].filter(([, qty]) => qty > 0))

const isBetter = (side: BookSide, a: Price, b: Price): boolean =>
  side === "bid" ? a > b : a < b

function findBest(side: BookSide, prices: Iterable<Price>): Price | null {
  let best: Price | null = null
  for (const price of prices)
    if (best === null || isBetter(side, price, best)) best = price
  return best
}
