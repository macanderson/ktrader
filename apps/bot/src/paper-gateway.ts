/**
 * The paper gateway: orders that fill against the live order book, with the
 * simulator's own fill rules, and never touch an exchange.
 *
 * It wraps `createPaperExchange` of the engine, which is where the promise
 * "never better than the true price" is kept and tested: an order that takes
 * fills at the prices on offer and no deeper than they are shown, an order that
 * waits fills only once somebody trades through it.
 *
 * It has no clock of its own. Time is the `now` of the last `hear` or `advance`,
 * so the same events at the same times always give the same fills.
 */
import type {
  Book,
  Ending,
  Fill,
  LiveEvent,
  Micros,
  Order,
  OrderGateway,
  OrderRequest,
  Position,
} from "@ktrader/core"
import type { Account } from "@ktrader/core/risk/account"
import { openPositions } from "@ktrader/core/risk/account"
import { isOver } from "@ktrader/core/risk/order-machine"
import { createPaperExchange } from "@ktrader/core/sim/paper-exchange"
import type { PaperEvent, PaperStep } from "@ktrader/core/sim/paper-exchange"

/** How long an order or a cancel takes to reach the paper exchange. Kalshi's own answers take about this long. */
export const PAPER_DELAY_MS = 250
/** What the notes of an order name as the source of that number. */
export const PAPER_DELAY_FROM =
  "assumed: PAPER_DELAY_MS in apps/bot/src/paper-gateway.ts"

/** Without a price for this long, the gateway says so. */
const QUIET_MS = 15_000

const NOT_RUNNING = "The gateway is not running."
const STOPPED = "Trading was stopped."

export interface PaperGateway extends OrderGateway {
  /** Takes in one event of the live stream at the moment it arrived. */
  hear(event: LiveEvent, now: number): void
  /** Lets time pass, so that orders arrive and expire while the stream is quiet. */
  advance(now: number): void
  /** Pays out a market whose result did not come through the stream. A market is paid one time. */
  settle(ticker: string, result: Ending, now: number): void
  /** The clock that tells `now` was set back by `ms`. */
  setBack(ms: number): void
  /** Since when no prices have arrived. Null while they do. */
  readonly quietSinceTs: number | null
  /** A book without what the bot's paper orders took from prices that it still shows. */
  left(book: Book): Book
}

export interface PaperGatewayOptions {
  /** The books so far: fresh from `openAccount`, or the saved ones. */
  account: Account
  /** Goes in front of every fill and order id, so that ids of an earlier process never come again. */
  id: string
  /** The time it is started at. */
  now: number
  delayMs?: number
  /** Hears what becomes of every order on the way and in the line, for the notes of studies alone. */
  trace?: (step: PaperStep) => void
}

export function createPaperGateway(options: PaperGatewayOptions): PaperGateway {
  const { id } = options
  const exchange = createPaperExchange({
    account: options.account,
    delayMs: options.delayMs ?? PAPER_DELAY_MS,
    trace: options.trace,
  })
  let clock = options.now
  let lastPriceTs = options.now
  let isRunning = false
  let halted: string | null = NOT_RUNNING

  const fillListeners = new Set<(fill: Fill) => void>()
  const orderListeners = new Set<(order: Order) => void>()
  const haltListeners = new Set<(why: string) => void>()
  /** Orders that this gateway refused itself, by our own id. The exchange never heard of them. */
  const refused = new Map<string, Order>()
  /** Who waits for the answer to each order that is on its way. */
  const waiting = new Map<string, ((order: Order) => void)[]>()
  /** The last word on every order that reached the exchange. */
  const latest = new Map<string, Order>()

  const named = (order: Order): Order => ({
    ...order,
    orderId: order.orderId === null ? null : `${id}-${order.orderId}`,
  })

  function tell(events: readonly PaperEvent[]): void {
    for (const event of events) {
      if (event.type === "fill") {
        const { fill } = event
        const own: Fill = {
          ...fill,
          id: `${id}-${fill.id}`,
          orderId: `${id}-${fill.orderId}`,
        }
        for (const listener of fillListeners) listener(own)
      }
      if (event.type === "order") {
        const order = named(event.order)
        latest.set(order.clientId, order)
        for (const listener of orderListeners) listener(order)
        if (order.status === "pending") continue
        for (const answer of waiting.get(order.clientId) ?? []) answer(order)
        waiting.delete(order.clientId)
      }
    }
  }

  function refuse(request: OrderRequest, error: string): Order {
    const order: Order = {
      ...request,
      orderId: null,
      status: "rejected",
      filledQty: 0,
      avgPrice: null,
      fees: 0,
      createdTs: clock,
      updatedTs: clock,
      error,
    }
    refused.set(request.clientId, order)
    for (const listener of orderListeners) listener(order)
    return order
  }

  const subscribe =
    <T>(listeners: Set<T>) =>
    (listener: T): (() => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }

  return {
    mode: "paper",

    get problem() {
      if (halted !== null) return halted
      // The moment, not the seconds since: a text that counts would be written down again every second.
      return clock - lastPriceTs > QUIET_MS
        ? `No prices have arrived since ${new Date(lastPriceTs).toISOString().slice(11, 19)} UTC.`
        : null
    },

    get quietSinceTs() {
      return clock - lastPriceTs > QUIET_MS ? lastPriceTs : null
    },

    start(unsettled = []) {
      isRunning = true
      halted = null
      // The paper exchange they waited on ended with the process that ran it, and nothing fills without one.
      const error = "It ended with the process that had placed it."
      return Promise.resolve(
        unsettled.map((order) =>
          isOver(order)
            ? order
            : { ...order, status: "canceled", error, updatedTs: clock }
        )
      )
    },

    stop() {
      isRunning = false
      halted = NOT_RUNNING
    },

    place(request) {
      const { clientId } = request
      const before = refused.get(clientId) ?? latest.get(clientId)
      if (before && before.status !== "pending") return Promise.resolve(before)
      if (!isRunning) return Promise.resolve(refuse(request, NOT_RUNNING))
      // Closing stays possible after a stop, as it does at Kalshi.
      if (halted !== null && !request.reduceOnly)
        return Promise.resolve(refuse(request, halted))
      const order = named(exchange.place(request, clock))
      if (order.status !== "pending") return Promise.resolve(order)
      return new Promise((answer) => {
        waiting.set(clientId, [...(waiting.get(clientId) ?? []), answer])
      })
    },

    reachOf(clientId) {
      const order = latest.get(clientId)
      if (order) return order.status === "pending" ? "sent" : "answered"
      return refused.has(clientId) ? "kept" : "sent"
    },

    renew({ clientId }, expiresTs) {
      const order = latest.get(clientId)
      if (!order)
        return Promise.reject(
          new Error(`There is no order with the id ${clientId}.`)
        )
      if (order.status === "resting") exchange.renew(clientId, expiresTs, clock)
      return Promise.resolve(order)
    },

    cancel({ clientId }) {
      exchange.cancel(clientId, clock)
      return Promise.resolve()
    },

    halt() {
      halted ??= STOPPED
      for (const { clientId } of exchange.openOrders())
        exchange.cancel(clientId, clock)
      return Promise.resolve()
    },

    resume() {
      if (isRunning) halted = null
      return Promise.resolve()
    },

    openOrders: () => Promise.resolve(exchange.openOrders().map(named)),
    positions: (): Promise<Position[]> =>
      Promise.resolve(openPositions(exchange.account())),
    balance: (): Promise<Micros> => Promise.resolve(exchange.account().cash),

    onFill: subscribe(fillListeners),
    onOrder: subscribe(orderListeners),
    onHalt: subscribe(haltListeners),

    left: (book) => exchange.left(book),

    hear(event, now) {
      clock = Math.max(clock, now)
      if (event.type === "book" || event.type === "quotes") lastPriceTs = clock
      tell(exchange.push(event, clock))
    },

    advance(now) {
      clock = Math.max(clock, now)
      tell(exchange.advance(clock))
    },

    settle(ticker, result, now) {
      clock = Math.max(clock, now)
      tell(exchange.settle(ticker, result, clock))
    },

    setBack(ms) {
      clock -= ms
      lastPriceTs -= ms
      exchange.setBack(ms)
    },
  }
}
