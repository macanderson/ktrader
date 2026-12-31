/**
 * Orders, fills, positions and limits: the vocabulary shared by the simulator,
 * the paper account and the real order API.
 *
 * One convention removes most sign errors: every order is a bid for YES or an
 * offer of YES, at a YES price. Buying NO at 40¢ is offering YES at 60¢, and
 * selling a YES contract you own is the same order. A position is one signed
 * number: above zero holds YES, below zero holds NO.
 */
import type { Side } from "./market"
import { CONTRACT } from "./units"
import type { Micros, Price, Qty } from "./units"

export type BookSide = "bid" | "ask"

/** Where orders go. `live` spends real money. */
export type RunMode = "paper" | "demo" | "live"

/** A number of contracts for people, with decimals only when it is not whole: "16", "0.16", "16.50", and "11,144". */
export const contractsText = (qty: Qty): string =>
  (qty / CONTRACT)
    .toFixed(qty % CONTRACT === 0 ? 0 : 2)
    .replace(/\B(?=(\d{3})+(?!\d))/g, ",")

export interface OrderRequest {
  /** Our own id, for finding the order again. It does not prevent a double order: every order is sent once. */
  clientId: string
  ticker: string
  book: BookSide
  /** YES price. */
  price: Price
  qty: Qty
  /** `ioc` fills now or is dropped, and cannot expire; `gtc` waits in the book. */
  tif: "ioc" | "gtc"
  /** Reject instead of trading at once, so a waiting order never pays the taker fee. Only with `gtc`. */
  postOnly: boolean
  /** Never open or flip a position. Only with `ioc`. */
  reduceOnly: boolean
  /** The exchange cancels it at this time (epoch ms, whole seconds), even if we are offline. Only with `gtc`. */
  expiresTs: number | null
  /** Plain words for the log: why this order exists. */
  reason: string
}

/**
 * The reason of the sale that a rule leaves in the book at its target. It is the one sale
 * that is not `reduceOnly`, which goes with `ioc` alone. Saved orders are told by these
 * words (`isSaleOrder`), so they never change.
 */
export const WAITING_AT_TARGET = "Waiting at the profit target."

/** Whether an order of a rule closes what it holds. An offer of YES that opens is a purchase of NO. */
export const isSaleOrder = ({
  reduceOnly,
  reason,
}: Pick<OrderRequest, "reduceOnly" | "reason">): boolean =>
  reduceOnly || reason === WAITING_AT_TARGET

export type OrderStatus =
  /** Created here, not yet acknowledged. */
  | "pending"
  | "resting"
  | "filled"
  | "canceled"
  | "rejected"
  /** The request may or may not have arrived. Nothing new is sent for this market until it is resolved. */
  | "unknown"

export interface Order extends OrderRequest {
  /** The exchange's id, once known. */
  orderId: string | null
  status: OrderStatus
  filledQty: Qty
  /** Size-weighted average YES price of the fills, or null. */
  avgPrice: number | null
  fees: Micros
  createdTs: number
  updatedTs: number
  error: string | null
}

export interface Fill {
  id: string
  orderId: string
  clientId: string
  ticker: string
  book: BookSide
  /** YES price. */
  price: Price
  qty: Qty
  maker: boolean
  fee: Micros
  ts: number
}

export interface Position {
  ticker: string
  /** Signed contracts: YES above zero, NO below. */
  qty: Qty
  /** What the open contracts cost, fees excluded. Never negative. */
  cost: Micros
  /** Profit already locked in by closing trades and settlement, fees excluded. */
  realized: Micros
  fees: Micros
}

/**
 * The limits of one bot. The owner sets every one of them, and null means that there
 * is none. The bot adds no others of its own.
 */
export interface RiskLimits {
  maxOrderContracts: number | null
  /** Most that can be lost on one contract market. */
  maxMarketLoss: Micros | null
  /** Most that can be lost across everything open. */
  maxOpenLoss: Micros | null
  /** The run stops for the day (New York time) after losing this much. */
  maxDailyLoss: Micros | null
  /** The run stops for good after losing this much in total. */
  maxTotalLoss: Micros | null
  /** The run stops for good once it is this far below its best point. */
  maxDrawdown: Micros | null
  /** Renewing a waiting order does not count. */
  maxOrdersPerMinute: number | null
  maxOpenOrders: number | null
  /** No new orders when the price being acted on is older than this. */
  maxQuoteAgeMs: number | null
  /** No new positions with less time than this left. */
  minSecondsToClose: number | null
}

/** Limits with every one of them set. */
export type FullLimits = { [K in keyof RiskLimits]: number }

export type StopReason =
  | "stopped_by_owner"
  | "daily_loss"
  | "total_loss"
  | "drawdown"
  | "stale_data"
  | "too_many_errors"
  | "unknown_order"
  | "position_mismatch"
  | "expired"
  | "shutdown"

/**
 * Ends over something the bot could not know: not over money, and not by the
 * owner's word. After one of these the bot stays switched on, reads the exchange
 * again and starts the next run by itself.
 */
export const COMES_BACK: readonly StopReason[] = [
  "position_mismatch",
  "unknown_order",
  "too_many_errors",
]

/** What a trade was, in the words a person uses. */
export interface TradeWords {
  verb: "Buy" | "Sell"
  side: Side
  /** The price of that side, not the YES price. */
  price: Price
}
