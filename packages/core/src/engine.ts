/**
 * The seam between a rule and wherever it trades.
 *
 * `stepRule` (see `sim/rule-engine`) looks at a `MarketView` and answers with
 * `Intent`s. The backtester feeds it history, the paper account and the bot feed
 * it live data; the rule cannot tell which one it is talking to.
 */
import type { MarketSpec } from "./market"
import type { Order, OrderRequest, Position, RunMode, Fill } from "./orders"
import type { Micros, Price, Qty } from "./units"

/** The past, seen from the view's `ts`. Implementations must never return anything newer. */
export interface Lookback {
  /** Middle of the spread this many seconds ago, in price units. Null when unknown. */
  mid(secondsAgo: number): number | null
  /** Bitcoin this many seconds ago. */
  index(secondsAgo: number): number | null
  /**
   * Dollars big orders spent on YES minus NO over the last `seconds`. Null when
   * the trades of that stretch are not all known: a sum over missing trades
   * looks like a real one.
   */
  bigNet(seconds: number): Micros | null
}

/** Everything a rule may use at one moment. All of it was known at `ts`. */
export interface MarketView {
  ts: number
  spec: MarketSpec
  /** Best YES prices. Null when that side of the book is empty. */
  bid: Price | null
  ask: Price | null
  bidQty: Qty
  askQty: Qty
  /** Age of the quote in milliseconds. */
  quoteAgeMs: number
  /** Odds of YES, 0 to 1. Null when there is no answer yet. */
  model: number | null
  blended: number | null
  /** The previous window's move in standard deviations, signed. Null for the hourly markets. */
  lastWindowSd: number | null
  /** Inside the quiet time around a scheduled event. */
  newsWindow: boolean
  past: Lookback
  position: Position
  /** This rule's own open orders on this market. */
  orders: readonly Order[]
}

export type Intent =
  | { kind: "place"; request: Omit<OrderRequest, "clientId"> }
  | { kind: "cancel"; clientId: string; reason: string }

/** Somewhere orders can go: the paper account, Kalshi's demo exchange or the real one. */
export interface OrderGateway {
  readonly mode: RunMode
  /** Resolves once the exchange has answered. An order whose fate is unknown comes back with status `unknown`, never as an exception. */
  place(request: OrderRequest): Promise<Order>
  cancel(order: Pick<Order, "clientId" | "orderId" | "ticker">): Promise<void>
  /** Cancels everything and blocks new orders until `resume`. Safe to call repeatedly and from another process. */
  halt(): Promise<void>
  resume(): Promise<void>
  /** The exchange's own view, used to check ours. */
  openOrders(): Promise<Order[]>
  positions(): Promise<Position[]>
  balance(): Promise<Micros>
  /** Calls back for every fill exactly once. Returns the unsubscribe function. */
  onFill(listener: (fill: Fill) => void): () => void
}
