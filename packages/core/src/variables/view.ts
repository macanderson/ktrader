/**
 * All that a variable can see at one second. It asks "as it stood `ago` seconds before", and the
 * view refuses whatever is fresher than the age that the variable states for that input. So a
 * variable cannot read what a bot would not have had yet: it fails.
 */
import type { Stream } from "./events"
import type {
  BookHistory,
  IndexHistory,
  Top,
  TopFlow,
  TradeHistory,
} from "./history"
import { sizeBand } from "./past"
import type { Past } from "./past"
import type { ParentOrder } from "../flow"
import type { Side } from "../market"
import type { Qty } from "../units"

/** The stated age of every input that a variable reads, in seconds. */
export type Inputs = Readonly<Partial<Record<Stream, number>>>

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

export interface View {
  top(ago: number): Top | null
  /** After `from` seconds ago, up to and including `to` seconds ago. */
  topFlow(from: number, to: number): TopFlow | null
  orders(from: number, to: number): OrderSums | null
  /** The last orders up to `to` seconds ago that hold `qty` contracts, none older than `reach` seconds before that. */
  lastTrades(qty: Qty, to: number, reach: number): LastTrades | null
  index(ago: number): number | null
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
  index: IndexHistory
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

/** Makes the views of one second. Variables that ask for the same share the work. */
export function viewsOf(seen: Seen): (name: string, inputs: Inputs) => View {
  const { t, hour, past, book, trades, tradesSince, index } = seen
  const at = (ago: number): number => t - Math.round(ago * 1_000)
  const orderSums = new Map<string, OrderSums | null>()
  const lastTrades = new Map<string, LastTrades | null>()

  return (name, inputs) => {
    const check = (stream: Stream, ago: number): void => {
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
    return {
      top(ago) {
        check("book", ago)
        return book.top(at(ago))
      },
      topFlow(from, to) {
        check("book", to)
        return book.flow(at(from), at(to))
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
      index(ago) {
        check("index", ago)
        return index.at(at(ago))
      },
      usual: (variable) => past.usual(variable, hour),
    }
  }
}
