/**
 * All that a variable can see at one second. It asks "as it stood `ago` seconds before", and the
 * view refuses whatever is fresher than the age that the variable states for that input. So a
 * variable cannot read what a bot would not have had yet: it fails.
 */
import type {
  FactsHistory,
  MinuteHistory,
  PriceRange,
} from "./contract-history"
import type { MarketFacts, MinuteBar, Stream } from "./events"
import type {
  BookHistory,
  IndexHistory,
  LargeChange,
  SideLevels,
  Top,
  TopFlow,
  TradeHistory,
} from "./history"
import { sizeBand } from "./past"
import type { Past } from "./past"
import type { ParentOrder } from "../flow"
import type { BookLevel, Side } from "../market"
import type { BookSide } from "../orders"
import type { Price, Qty } from "../units"

/** The stated age of every input that a variable reads, in seconds. The clock is an input too, and it is 0 seconds old. */
export type Inputs = Readonly<Partial<Record<Stream | "clock", number>>>

export interface OrderSum {
  orders: number
  qty: Qty
}
/** The orders of one side: buys lifted the ask, sells hit the bid. Big and small are null while no past says what is big. */
export interface SideSum extends OrderSum {
  big: OrderSum | null
  small: OrderSum | null
}
export type OrderSums = Record<"buy" | "sell", SideSum>

/** The last trades that make up a number of contracts. */
export interface LastTrades {
  /** From the oldest of them to the newest, in seconds. */
  seconds: number
  buyQty: Qty
  sellQty: Qty
  /** Average YES price of the oldest and of the newest order. */
  firstPrice: number
  lastPrice: number
}

/** What a variable may read of an order. The class, the direction and the time to the close are not known here. */
export type SeenOrder = Pick<
  ParentOrder,
  "ts" | "taker" | "qty" | "worstPrice" | "prints" | "sweep"
>

/** The newest orders first, for as long as somebody asks. */
export interface OrdersBack {
  orders: Iterable<SeenOrder>
  /** No trade is missing as far back as was asked for. Otherwise there may have been more before the last of them. */
  isWhole: boolean
}

export type Ladder = Record<BookSide, readonly BookLevel[]>

export interface View {
  top(ago: number): Top | null
  /** After `from` seconds ago, up to and including `to` seconds ago. */
  topFlow(from: number, to: number): TopFlow | null
  /**
   * Contracts that wait on each side at most `within` behind the best price of that side. An empty side has 0. Null when
   * the book is not known.
   */
  depth(ago: number, within: Price): Record<BookSide, Qty> | null
  /** The prices at which somebody waits, the best of each side first. Null when the book is not known or crossed. */
  ladder(ago: number): Ladder | null
  /** Whether the book is known, after it was once. Null before the first whole one. */
  isBookWhole(ago: number): boolean | null
  /** Whether the best bid is not below the best ask, so that one of them is wrong. Null when the book is not known. */
  isCrossed(ago: number): boolean | null
  /**
   * How many seconds ago the newest change of the book up to `to` seconds ago was, at any price. Null when that is
   * `reach` seconds before `to` or longer, and without one since the book came whole.
   */
  bookChangeAge(to: number, reach: number): number | null
  /** How many changes of the book there were after `from` seconds ago, up to and including `to` seconds ago. */
  bookChanges(from: number, to: number): number | null
  /** How often each of the best prices became another one in that time. */
  bestChanges(from: number, to: number): Record<BookSide, number> | null
  /** How many seconds ago one of them did so last. Null when that is `reach` seconds before `to` or longer. */
  bestChangeAge(to: number, reach: number): number | null
  /** How many seconds ago a large size came to a side last, and went from it. Null like the one before. */
  largeChangeAges(
    to: number,
    which: LargeChange & { reach: number }
  ): Record<"came" | "went", number | null>
  /**
   * The best level of the book that the newest sweep of this side took, and after how many seconds as many waited there
   * again. Null without a sweep since `reach` seconds before `to`, when that level is not known, and while the book is
   * crossed.
   */
  refill(
    taker: Side,
    to: number,
    reach: number
  ): { seconds: number | null } | null
  /** The contracts that one side took at exactly this price in that time. */
  qtyAtPrice(price: Price, taker: Side, from: number, to: number): Qty | null
  orders(from: number, to: number): OrderSums | null
  /** The last orders up to `to` seconds ago that hold `qty` contracts, none older than `reach` seconds before that. */
  lastTrades(qty: Qty, to: number, reach: number): LastTrades | null
  /** The same orders one by one, oldest first. */
  orderList(from: number, to: number): readonly SeenOrder[] | null
  /** Those up to `to` seconds ago, none older than `reach` seconds before that and none from before a gap. */
  ordersBack(to: number, reach: number): OrdersBack
  /** Contracts of block trades, which are in none of the others. */
  blockQty(from: number, to: number): Qty | null
  /**
   * All contracts of orders up to `to` seconds ago, of a market that did not trade before the moment `start`, its open.
   * Null when one since then may be missing.
   */
  qtySince(start: number, to: number): Qty | null
  /** What the contract says of itself, as it was known `ago` seconds before. */
  facts(ago: number): MarketFacts | null
  /** The newest minute that was over `ago` seconds before, or the one `back` minutes before that one. */
  minute(ago: number, back?: number): MinuteBar | null
  /** The contracts of the `count` newest minutes that were over `ago` seconds before. Null when a bar is missing. */
  minuteQty(ago: number, count: number): Qty | null
  /** The trades of all minutes after the moment `start` that were over `ago` seconds before. Null when a bar is missing. */
  minuteRange(ago: number, start: number): PriceRange | null
  /** The moment of this second, in ms. */
  now(): number
  /** How many seconds ago a time of the exchange was. */
  secondsSince(ts: number): number
  /** Of a market: the index that it settles on, as its facts say. Null beyond what is remembered. */
  index(ago: number): number | null
  /** The index every `step` seconds from `from` seconds ago to `to` seconds ago, the oldest first. */
  indexPath(from: number, to: number, step: number): readonly (number | null)[]
  /** How many seconds ago the newest reading was that is at least `ago` seconds old. */
  indexAge(ago: number): number | null
  /** Another index, by its id. */
  indexOf(id: string, ago: number): number | null
  /** The usual size of a variable at this hour, from the past days. */
  usual(variable: string): number | null
}

export interface Seen {
  /** The second, in ms. */
  t: number
  hour: number
  past: Past
  book: BookHistory
  trades: TradeHistory
  /** Since when no trade is missing. Infinity while some may be. */
  tradesSince: number
  /** Null for an index: it has none. */
  facts: FactsHistory | null
  minutes: MinuteHistory | null
  index: IndexHistory
  /** How far back the index is remembered for sure. */
  indexReachMs: number
  indexOf: (id: string) => IndexHistory | null
}

export class TooFreshError extends Error {
  override readonly name = "TooFreshError"
}

const TAKER_SIDE: Record<Side, "buy" | "sell"> = { yes: "buy", no: "sell" }

function sumOrders(
  orders: readonly ParentOrder[],
  sizes: Past["sizes"]
): OrderSums {
  const none = (): SideSum => ({
    orders: 0,
    qty: 0,
    big: sizes && { orders: 0, qty: 0 },
    small: sizes && { orders: 0, qty: 0 },
  })
  const sums: OrderSums = { buy: none(), sell: none() }
  for (const { taker, qty, effective } of orders) {
    const side = sums[TAKER_SIDE[taker]]
    const band = sizeBand(effective)
    const isBig = sizes !== null && band > sizes.big
    const isSmall = sizes !== null && band < sizes.small
    for (const sum of [side, isBig && side.big, isSmall && side.small])
      if (sum) {
        sum.orders += 1
        sum.qty += qty
      }
  }
  return sums
}

/** The first of `back`, newest first, that hold `qty` contracts. Null when there are not that many. */
function tradesOf(qty: Qty, back: Iterable<ParentOrder>): LastTrades | null {
  let newest: ParentOrder | null = null
  let left = qty
  const by = { buy: 0, sell: 0 }
  for (const one of back) {
    newest ??= one
    // Of the oldest order only the part that is needed.
    const part = Math.min(left, one.qty)
    by[TAKER_SIDE[one.taker]] += part
    left -= part
    if (left === 0)
      return {
        seconds: (newest.ts - one.ts) / 1_000,
        buyQty: by.buy,
        sellQty: by.sell,
        firstPrice: one.avgPrice,
        lastPrice: newest.avgPrice,
      }
  }
  return null
}

/** What waits at most `within` behind the best price of its side. */
function depthOf(
  side: BookSide,
  best: Price | undefined,
  levels: SideLevels,
  within: Price
): Qty {
  if (best === undefined) return 0
  let sum = 0
  for (const [price, qty] of levels)
    if ((side === "bid" ? best - price : price - best) <= within) sum += qty
  return sum
}

/** The levels of one side in the order in which they are taken. */
const inLine = (side: BookSide, levels: SideLevels): BookLevel[] =>
  Array.from(levels, ([price, qty]) => ({ price, qty }))
    .filter(({ qty }) => qty > 0)
    .sort((a, b) => (side === "bid" ? b.price - a.price : a.price - b.price))

/** Makes the views of one second. Variables that ask for the same share the work. */
export function viewsOf(seen: Seen): (name: string, inputs: Inputs) => View {
  const { t, hour, past, book, trades, tradesSince, indexOf, indexReachMs } =
    seen
  const at = (ago: number): number => t - Math.round(ago * 1_000)
  const bookLevels = new Map<number, ReturnType<BookHistory["levels"]>>()
  const levelsAt = (ago: number) => {
    let levels = bookLevels.get(ago)
    if (levels === undefined)
      bookLevels.set(ago, (levels = book.levels(at(ago))))
    return levels
  }
  const ladders = new Map<number, Ladder | null>()
  const refills = new Map<string, ReturnType<View["refill"]>>()
  const ageOf = (ts: number | null) => (ts === null ? null : (t - ts) / 1_000)
  const orderSums = new Map<string, OrderSums | null>()
  const lastTrades = new Map<string, LastTrades | null>()
  const orderLists = new Map<string, readonly SeenOrder[] | null>()

  return (name, inputs) => {
    const check = (stream: Stream | "clock", ago: number): void => {
      const age = inputs[stream]
      if (age === undefined)
        throw new TooFreshError(
          `The variable ${name} reads "${stream}" and does not name it in its inputs. Add it with its age.`
        )
      if (!(ago >= age))
        throw new TooFreshError(
          `The variable ${name} reads "${stream}" as it stood ${ago} seconds before and states an age of ${age}. A bot does not have it yet: read it at that age.`
        )
    }
    /** The facts name the index of a market, so they are an input of whatever reads that index. */
    const ownIndex = (): IndexHistory | null => {
      if (seen.facts === null) return seen.index
      check("facts", inputs.facts ?? 0)
      const id = seen.facts.at(at(inputs.facts ?? 0))?.index ?? null
      return id === null ? null : indexOf(id)
    }
    return {
      top(ago) {
        check("book", ago)
        return book.top(at(ago))
      },
      topFlow(from, to) {
        check("book", to)
        return book.flow(at(from), at(to))
      },
      depth(ago, within) {
        check("book", ago)
        const levels = levelsAt(ago)
        const top = book.top(at(ago))
        return (
          levels &&
          top && {
            bid: depthOf("bid", top.bid?.price, levels.bid, within),
            ask: depthOf("ask", top.ask?.price, levels.ask, within),
          }
        )
      },
      ladder(ago) {
        check("book", ago)
        let ladder = ladders.get(ago)
        if (ladder === undefined) {
          const levels = levelsAt(ago)
          ladder = levels && {
            bid: inLine("bid", levels.bid),
            ask: inLine("ask", levels.ask),
          }
          ladders.set(ago, ladder)
        }
        return ladder
      },
      isBookWhole(ago) {
        check("book", ago)
        return book.isWhole(at(ago))
      },
      isCrossed(ago) {
        check("book", ago)
        return book.isCrossed(at(ago))
      },
      bookChangeAge(to, reach) {
        check("book", to)
        return ageOf(book.lastChange(at(to + reach), at(to)))
      },
      bookChanges(from, to) {
        check("book", to)
        return book.changeCount(at(from), at(to))
      },
      bestChanges(from, to) {
        check("book", to)
        return book.bestChanges(at(from), at(to))
      },
      bestChangeAge(to, reach) {
        check("book", to)
        return ageOf(book.lastBestChange(at(to + reach), at(to)))
      },
      largeChangeAges(to, { reach, ...which }) {
        check("book", to)
        const last = book.lastLarge(at(to + reach), at(to), which)
        return { came: ageOf(last.came), went: ageOf(last.went) }
      },
      refill(taker, to, reach) {
        check("trades", to)
        check("book", to)
        const key = `${taker} ${to} ${reach}`
        let refill = refills.get(key)
        if (refill === undefined) {
          const from = Math.max(at(to + reach), tradesSince)
          let sweep: ParentOrder | null = null
          for (const order of trades.back(from, at(to)))
            if (order.sweep && order.taker === taker) {
              sweep = order
              break
            }
          const side = taker === "yes" ? "ask" : "bid"
          const level = sweep ? book.refill(side, sweep.ts, at(to)) : null
          const { fullAt = null } = level ?? {}
          refill = level && {
            seconds:
              sweep && fullAt !== null ? (fullAt - sweep.ts) / 1_000 : null,
          }
          refills.set(key, refill)
        }
        return refill
      },
      qtyAtPrice(price, taker, from, to) {
        check("trades", to)
        return tradesSince <= at(from)
          ? trades.qtyAt(price, taker, at(from), at(to))
          : null
      },
      orders(from, to) {
        check("trades", to)
        const key = `${from} ${to}`
        let sums = orderSums.get(key)
        if (sums === undefined) {
          sums =
            tradesSince <= at(from)
              ? sumOrders(trades.between(at(from), at(to)), past.sizes)
              : null
          orderSums.set(key, sums)
        }
        return sums
      },
      lastTrades(qty, to, reach) {
        check("trades", to)
        const key = `${qty} ${to} ${reach}`
        let last = lastTrades.get(key)
        if (last === undefined) {
          // Trades from before a gap do not join up with those after it.
          const from = Math.max(at(to + reach), tradesSince)
          last = tradesOf(qty, trades.back(from, at(to)))
          lastTrades.set(key, last)
        }
        return last
      },
      orderList(from, to) {
        check("trades", to)
        const key = `${from} ${to}`
        let list = orderLists.get(key)
        if (list === undefined) {
          list =
            tradesSince <= at(from) ? trades.between(at(from), at(to)) : null
          orderLists.set(key, list)
        }
        return list
      },
      ordersBack(to, reach) {
        check("trades", to)
        const from = at(to + reach)
        return {
          orders: trades.back(Math.max(from, tradesSince), at(to)),
          isWhole: tradesSince <= from,
        }
      },
      blockQty(from, to) {
        check("trades", to)
        return tradesSince <= at(from)
          ? trades.blockQty(at(from), at(to))
          : null
      },
      qtySince(start, to) {
        check("trades", to)
        return tradesSince <= start ? trades.qtyUntil(at(to)) : null
      },
      facts(ago) {
        check("facts", ago)
        return seen.facts?.at(at(ago)) ?? null
      },
      minute(ago, back) {
        check("minutes", ago)
        return seen.minutes?.at(at(ago), back) ?? null
      },
      minuteQty(ago, count) {
        check("minutes", ago)
        return seen.minutes?.qty(at(ago), count) ?? null
      },
      minuteRange(ago, start) {
        check("minutes", ago)
        return seen.minutes?.range(at(ago), start) ?? null
      },
      now() {
        check("clock", 0)
        return t
      },
      secondsSince: (ts) => (t - ts) / 1_000,
      index(ago) {
        check("index", ago)
        // What is older is forgotten at some moment, and two readers would not forget it at the same one.
        return ago * 1_000 > indexReachMs
          ? null
          : (ownIndex()?.at(at(ago)) ?? null)
      },
      indexPath(from, to, step) {
        check("index", to)
        // In whole milliseconds: the ages are fractions, and one rounded up would add a reading fresher than `to`.
        const [start, stepMs] = [at(from), Math.round(step * 1_000)]
        const count = Math.floor((at(to) - start) / stepMs) + 1
        return ownIndex()?.path(start, stepMs, count) ?? [null, null]
      },
      indexAge(ago) {
        check("index", ago)
        const ts = ownIndex()?.lastTs(at(ago), t) ?? null
        return ts === null ? null : (t - ts) / 1_000
      },
      indexOf(id, ago) {
        check("index", ago)
        return indexOf(id)?.at(at(ago)) ?? null
      },
      usual: (variable) => past.usual(variable, hour),
    }
  }
}
