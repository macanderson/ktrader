/**
 * The seam between a rule and wherever it trades.
 *
 * `stepRule` (see `sim/rule-engine`) looks at a `MarketView` and answers with
 * `Intent`s. The backtester feeds it history, the paper account and the bot feed
 * it live data; the rule cannot tell which one it is talking to.
 */
import type { KalshiAccount } from "./kalshi-account"
import type { Book, MarketSpec, Print } from "./market"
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

/**
 * What the live feed has brought about one market, as exact as it came. Only the bot has it,
 * and only for a rule with a pace of its own (`Rule.pace`): `apps/bot/src/live-inputs.ts`.
 */
export interface LiveMarket {
  /** The whole book with its sizes. Null while it is not known exactly, as after a gap in the messages. */
  book: Book | null
  /** The newest trades, oldest first, each with its size and the side that took it. */
  prints: readonly Print[]
  /** Whether no trade is missing among them. */
  arePrintsWhole: boolean
  /** Milliseconds since each of them was last heard of. Null for what never came. */
  ages: { book: number | null; prints: number | null; index: number | null }
}

/**
 * What ktrader's own odds of one contract were made from, and what made them the blended ones. With the
 * facts of the contract it is enough to make both again: `rebuiltOdds` in `records/prediction-row.ts`.
 * It is for the record of a prediction. No rule reads it.
 */
export interface OddsBasis {
  /** Where the average that settles it is expected to land, and one standard deviation of that: `AverageForecast`. */
  mean: number
  sd: number
  /** Kalshi's implied odds that ours were blended with. Null without a fresh price on both sides. */
  market: number | null
  /** The share of the gap between both odds that counts: `Combined.share`. 0 also where nothing was blended. */
  share: number
  /** `Combined.error`. Null where nothing was blended. */
  error: number | null
  /** How far the coin moves now, as a multiple of its ordinary day: 1 is ordinary. Null for a coin without numbers. */
  liveliness: number | null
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
  /** Milliseconds since the quote was last known to be right, not since it last changed. */
  quoteAgeMs: number
  /**
   * How far the index is behind the price: the moment up to which the price is known
   * to be right, less the time of the newest index reading in the odds. Below zero
   * when the index is ahead. Null while nobody can tell, and left out where nobody
   * measures it.
   */
  indexDelayMs?: number | null
  /**
   * The moment that the index reading in the odds describes, by the clock that ages are
   * measured with. Null and left out like the delay.
   */
  indexTs?: number | null
  /**
   * From the end of the newest minute in the forecast to that reading. At a look right
   * after a minute has ended, near zero means that this minute is in the forecast, and
   * near 59 seconds that it is missing. Null and left out like the delay.
   */
  minuteAgeMs?: number | null
  /**
   * When the newest minute ended that the odds rest on, by the exchange's clock. Null
   * without odds, and left out where nobody says it. The reading that ends a minute
   * arrives a moment after it: `waitForMinute` in `live/minute-wait.ts` waits for it.
   */
  minuteTs?: number | null
  /** Odds of YES, 0 to 1. Null when there is no answer yet. */
  model: number | null
  blended: number | null
  /** What the engine's own odds rest on, also while it trusts them too little to show them as `model`. Null without any, and left out where nobody says it. */
  basis?: OddsBasis | null
  /** The previous window's move in standard deviations, signed. Null for the hourly markets. */
  lastWindowSd: number | null
  /** Inside the quiet time around a scheduled event. */
  newsWindow: boolean
  past: Lookback
  position: Position
  /** This rule's own open orders on this market. */
  orders: readonly Order[]
  /** Left out where nobody listens to the live feed, as in every test on saved data. */
  live?: LiveMarket
  /**
   * Odds of YES, 0 to 1, by the model over variables of this hash, for the stake of a rule
   * that names it (`Rule.stakeModelVersion`). Those of any other model count for nothing.
   * Null or left out while nobody has them.
   */
  stakeOdds?: { modelVersion: string; odds: number } | null
}

export type Intent =
  | { kind: "place"; request: Omit<OrderRequest, "clientId"> }
  | { kind: "cancel"; clientId: string; reason: string }

/** What the account has on an exchange that is not the one of this gateway. */
export interface CashPlace {
  /** The number of that exchange: `MarketSpec.shard`. */
  shard: number
  cash: Micros
  /** When that cash last changed, by Kalshi's clock and in whole seconds. */
  changedTs: number
}

/** All cash of the account as one answer of the exchange told it, so that no move between two of its parts can be missing in it or be in it twice. */
export interface CashSplit {
  /** What orders of this gateway can use: `OrderGateway.balance` at that moment. */
  here: Micros
  elsewhere: CashPlace[]
}

/** Cash that went from one exchange of the account to another, whoever asked for it. */
export interface CashTransfer {
  id: string
  /** The name that whoever asked for it gave it. Null for one without. */
  clientId: string | null
  from: number
  to: number
  amount: Micros
  status: "pending" | "complete" | "failed"
  /** In whole seconds. */
  createdTs: number
}

/** Moves cash between the exchanges of one account. Nothing here can take money out of the account. */
export interface CashMover {
  /** The newest hundred transfers, the newest first. */
  transfers(): Promise<CashTransfer[]>
  /**
   * Asks for `amount` from the exchange `from` to come to the exchange of this gateway.
   * The same `clientId` never moves anything twice. Null when it was taken in, or had
   * been before: `transfers` says how it ends. One sentence when it was refused.
   * Throws when nobody knows whether it arrived.
   */
  bring(
    move: Pick<CashTransfer, "from" | "amount"> & { clientId: string }
  ): Promise<string | null>
}

/**
 * Somewhere orders can go: the paper account, Kalshi's demo exchange or the real one.
 *
 * Whoever uses one keeps to this order: `start`, then orders, then `halt` and `stop`.
 * A gateway sends an order once and finds out by itself what became of one whose
 * answer got lost. It says so through `onOrder`, however long that takes.
 */
/** How far an order got: `kept` when the gateway turned it down itself, `sent` while or because the exchange never said anything of it. */
export type OrderReach = "kept" | "sent" | "answered"

/** What the exchange said of an order's place in the line. */
export interface QueueAnswer {
  /** As the exchange wrote it: contracts ahead at the same price, "12.00". Null when there is none, and then `error` says why. */
  position: string | null
  error: string | null
  /** `kept` when nothing was sent, and `sent` when no answer came. So neither counts as an answer, however late. */
  reach: OrderReach
  /** The request stayed here or was turned away, because of the rate limit. */
  isLimited: boolean
}

export interface OrderGateway {
  readonly mode: RunMode
  /** Why an order that could open a position would be refused right now, as one sentence. Null when all is well. */
  readonly problem: string | null
  /**
   * Connects, and ends what an earlier run left waiting. Pass it the orders whose end
   * that run did not see: the answer says what became of each, in the same order.
   * Their fills are part of that answer (`filledQty`, `avgPrice` and `fees` count all
   * of them) and are not reported through `onFill` again.
   */
  start(unsettled?: readonly Order[]): Promise<Order[]>
  /** Disconnects. Waiting orders stay until they expire, so call `halt` first when they have to go. */
  stop(): void
  /** Resolves once the exchange has answered. An order whose fate is unknown comes back with status `unknown`, never as an exception. */
  place(request: OrderRequest): Promise<Order>
  /** How far an order placed here got. For the measuring of delays alone. A stand-in may leave it out: then every order counts as answered. */
  reachOf?(clientId: string): OrderReach
  /** When the exchange says it took in an order placed here, by its own clock. For the measuring of delays alone. Null as long as it has not said so. Left out on paper, where no exchange hears of it. */
  exchangeTsOf?(clientId: string): number | null
  /**
   * Asks the exchange how many contracts wait ahead of an order placed here. For the notes of
   * studies alone (`records/study-log.ts`): it never rejects, tries once, and stays back while
   * the rate limit is near. Left out on paper, where no exchange hears of the order.
   */
  queuePositionOf?(orderId: string): Promise<QueueAnswer>
  /** Keeps a waiting order alive until `expiresTs`. Resolves with the order as it is afterwards. One that could not be renewed ends on time. */
  renew(order: Pick<Order, "clientId">, expiresTs: number): Promise<Order>
  cancel(order: Pick<Order, "clientId" | "orderId" | "ticker">): Promise<void>
  /** Cancels everything and blocks new orders until `resume`. Safe to call repeatedly and from another process. */
  halt(): Promise<void>
  resume(): Promise<void>
  /** The exchange's own view, used to check ours. */
  openOrders(): Promise<Order[]>
  positions(): Promise<Position[]>
  balance(): Promise<Micros>
  /** The cash of the same account with what `balance` leaves out, because the exchange keeps it where orders here cannot use it. A gateway without such a place, as on paper, leaves this out. */
  cashSplit?(): Promise<CashSplit>
  /** Brings that cash here. Only for real money, and only in the main account: every other gateway leaves this out. */
  readonly cashMover?: CashMover
  /** Calls back for every fill exactly once, and before the order that contains it. Returns the unsubscribe function. */
  onFill(listener: (fill: Fill) => void): () => void
  /** Calls back for every change of an order placed here, also after `place` has answered. */
  onOrder(listener: (order: Order) => void): () => void
  /** Calls back when trading stopped without a call of `halt`. The reason is one sentence. */
  onHalt(listener: (why: string) => void): () => void
  /** Every account that the key may use, by number, also when this gateway's is not among them. A gateway without a key, as on paper, leaves this out. */
  accounts?(): Promise<KalshiAccount[]>
}

/** How the error of an order begins that was refused because the cash did not pay for it. A gateway puts it in front of what the exchange said. */
export const SHORT_OF_CASH = "The cash does not pay for this order."

/** Whether an order was refused because the cash did not pay for it. That says nothing about the order itself: with the cash that is there, it can go again. */
export const isShortOfCash = (error: string | null): boolean =>
  error !== null && error.startsWith(SHORT_OF_CASH)

/** How the error of an order begins that was refused because the market does not take its size. A gateway puts it in front of what the exchange said. */
export const WRONG_SIZE =
  "This market does not take an order of this size. Some markets trade whole contracts only."

/** Whether an order was refused because of its size. One with a part of a contract can go again without that part. */
export const isWrongSize = (error: string | null): boolean =>
  error !== null && error.startsWith(WRONG_SIZE)
