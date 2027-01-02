/**
 * Our own orders, fills, positions and order groups as Kalshi writes them, and
 * what its answer to a new order means. Safe in the browser.
 */
import { formatPriceWire, formatQtyWire } from "@ktrader/core"
import type {
  BookSide,
  Fill,
  Micros,
  Order,
  OrderRequest,
  Position,
  Price,
  Qty,
} from "@ktrader/core"

import type { Answer } from "./rest"
import {
  asRow,
  optional,
  readFlag,
  readMoney,
  readNumber,
  readPrice,
  readQty,
  readSeconds,
  readText,
  readTime,
  WireError,
} from "./wire"
import type { Row } from "./wire"

/** Where an order goes. */
export interface OrderRoute {
  /** Kalshi runs several exchanges side by side: `MarketSpec.shard`. */
  shard: number
  /** 0 is the main account. */
  subaccount: number
  /** The group that can stop it. Null for an order outside any group. */
  groupId: string | null
}

/** The body of a new order. */
export function newOrderBody(request: OrderRequest, route: OrderRoute): Row {
  const { expiresTs } = request
  const { shard, subaccount, groupId } = route
  return {
    ticker: request.ticker,
    client_order_id: request.clientId,
    side: request.book,
    count: formatQtyWire(request.qty),
    price: formatPriceWire(request.price),
    time_in_force:
      request.tif === "gtc" ? "good_till_canceled" : "immediate_or_cancel",
    ...(expiresTs !== null && { expiration_time: expiresTs / 1_000 }),
    // If two orders of the account would trade with each other, the newer one is
    // dropped. Kalshi looks across all subaccounts, so the other one can be an order
    // that the owner placed by hand. "maker" would cancel that one. This never does.
    self_trade_prevention_type: "taker_at_cross",
    post_only: request.postOnly,
    reduce_only: request.reduceOnly,
    // Otherwise it would still be there, at an old price, when trading resumes.
    cancel_order_on_pause: true,
    ...(groupId !== null && { order_group_id: groupId }),
    subaccount,
    exchange_index: shard,
  }
}

/** The body that moves an expiry. With the price and the full size repeated, the order keeps its place in the queue. */
export const renewalBody = (
  order: Order,
  expiresTs: number,
  shard: number
): Row => ({
  ticker: order.ticker,
  side: order.book,
  price: formatPriceWire(order.price),
  // What has filled already is part of this number.
  count: formatQtyWire(order.qty),
  expiration_time: expiresTs / 1_000,
  exchange_index: shard,
})

/** What Kalshi's answer to a new order means. */
export type Verdict =
  | {
      kind: "accepted"
      orderId: string
      filledQty: Qty
      isOpen: boolean
      /** When Kalshi's matching engine took it in. Null when the answer does not say. */
      exchangeTs: number | null
    }
  | { kind: "refused" }
  /** The order may exist or not. */
  | { kind: "unknown" }

/** Only measured, never traded on. So a time that cannot be read is no reason to doubt the answer. */
const engineTs = ({ ts_ms }: Row): number | null =>
  typeof ts_ms === "number" && Number.isSafeInteger(ts_ms) && ts_ms > 0
    ? ts_ms
    : null

export function verdictOn(
  { status, code, body }: Pick<Answer, "status" | "code" | "body">,
  clientId: string
): Verdict {
  if (status === null || status === 408 || status >= 500)
    return { kind: "unknown" }
  // Both mean that Kalshi already has an order with this id. Each is sent once, so it is this one.
  if (code === "order_in_progress" || code === "order_already_exists")
    return { kind: "unknown" }
  if (status >= 300) return { kind: "refused" }
  try {
    const row = asRow(body, "order")
    const echo = optional(readText, row, "client_order_id")
    if (echo !== null && echo !== clientId) return { kind: "unknown" }
    return {
      kind: "accepted",
      orderId: readText(row, "order_id"),
      filledQty: readQty(row, "fill_count"),
      isOpen: readQty(row, "remaining_count") > 0,
      exchangeTs: engineTs(row),
    }
  } catch (error) {
    if (!(error instanceof WireError)) throw error
    return { kind: "unknown" }
  }
}

/** The two names of an order: Kalshi's and the one its owner gave it. */
export interface OrderName {
  orderId: string
  /** Null for an order placed by hand. */
  clientId: string | null
}

export const orderNameFrom = (row: Row): OrderName => ({
  orderId: readText(row, "order_id"),
  clientId: optional(readText, row, "client_order_id"),
})

/** The subaccount that a row of a list or a message is about. Null when Kalshi does not say, which it calls optional. */
export const subaccountOf = (row: Row): number | null =>
  optional(readNumber, row, "subaccount_number") ??
  optional(readNumber, row, "subaccount")

/** What Kalshi says about an order, in a list or on the socket. */
export interface OrderReport extends OrderName {
  ticker: string
  book: BookSide
  price: Price
  /** What has filled and what still waits. An order can be made smaller or larger, so this is not always its first size. */
  qty: Qty
  filledQty: Qty
  /** Undefined when Kalshi does not say. */
  isOpen: boolean | undefined
  fees: Micros
  createdTs: number | null
  expiresTs: number | null
}

/** Kalshi also has "unknown", and may add more. None of those says anything. */
const OPEN = new Map([
  ["resting", true],
  ["canceled", false],
  ["executed", false],
])

export function orderReportFrom(row: Row): OrderReport {
  const status = readText(row, "status")
  const filledQty = readQty(row, "fill_count_fp")
  return {
    ...orderNameFrom(row),
    ticker: readText(row, "ticker"),
    book: readBookSide(row),
    price: readPrice(row, "yes_price_dollars"),
    qty: filledQty + readQty(row, "remaining_count_fp"),
    filledQty,
    isOpen: OPEN.get(status),
    fees:
      readMoney(row, "taker_fees_dollars") +
      readMoney(row, "maker_fees_dollars"),
    createdTs:
      optional(readNumber, row, "created_ts_ms") ??
      optional(readTime, row, "created_time"),
    expiresTs:
      optional(readNumber, row, "expiration_ts_ms") ??
      optional(readTime, row, "expiration_time"),
  }
}

/** A fill as Kalshi reports it. Only the socket says which client id it belongs to. */
export type FillReport = Omit<Fill, "clientId"> & OrderName

/** The socket and the lists use different names for some fields, and Kalshi calls the older ones legacy. */
export const fillReportFrom = (row: Row): FillReport => ({
  ...orderNameFrom(row),
  id: optional(readText, row, "fill_id") ?? readText(row, "trade_id"),
  ticker: optional(readText, row, "ticker") ?? readText(row, "market_ticker"),
  book: readBookSide(row),
  price: readPrice(row, "yes_price_dollars"),
  qty: readQty(row, "count_fp"),
  maker: !readFlag(row, "is_taker"),
  fee: readMoney(row, "fee_cost"),
  ts:
    optional(readNumber, row, "ts_ms") ??
    optional(readTime, row, "created_time") ??
    readSeconds(row, "ts"),
})

export const positionFrom = (row: Row): Position => ({
  ticker: readText(row, "ticker"),
  qty: readQty(row, "position_fp"),
  cost: readMoney(row, "market_exposure_dollars"),
  realized: readMoney(row, "realized_pnl_dollars"),
  fees: readMoney(row, "fees_paid_dollars"),
})

/** A set of orders that can be stopped together. */
export interface OrderGroup {
  id: string
  /** Null when Kalshi does not say. */
  shard: number | null
  /** It has canceled its orders and takes no new ones. */
  isTripped: boolean
}

export const groupFrom = (row: Row): OrderGroup => ({
  id: readText(row, "id"),
  shard: optional(readNumber, row, "exchange_index"),
  // Kalshi's name for "has been triggered".
  isTripped: readFlag(row, "is_auto_cancel_enabled"),
})

function readBookSide(row: Row): BookSide {
  const side = readText(row, "book_side")
  if (side !== "bid" && side !== "ask")
    throw new WireError(`Kalshi sent "${side.slice(0, 80)}" as "book_side"`)
  return side
}
