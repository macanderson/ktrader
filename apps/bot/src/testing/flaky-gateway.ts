/**
 * An order gateway over the exchange behind a bad line, for seeded tests.
 * Nothing in the app imports this.
 *
 * It does what a real gateway does with such a line: it passes on the news that
 * gets through, as it comes, late and twice and out of order, and it reads the
 * exchange's lists to find what the news never told. An order that the lists
 * prove never arrived is reported as turned down.
 */
import type {
  Fill,
  Micros,
  Order,
  OrderGateway,
  OrderRequest,
  Position,
} from "@ktrader/core"
import { openPositions } from "@ktrader/core/risk/account"
import { isOver } from "@ktrader/core/risk/order-machine"
import type { UnreliableExchange } from "@ktrader/core/sim/unreliable-exchange"
import { STALE_LISTS_MS } from "@ktrader/core/sim/unreliable-exchange"

/** How long an order can take to get to the exchange, at most. */
export const TRIP_MS = 1_000
const PROOF_MS = 2 * STALE_LISTS_MS
const LISTS_MS = 2_000
const STOPPED = "Trading was stopped."

export interface FlakyGateway extends OrderGateway {
  advance(now: number): void
  /** How often each client id was sent to the exchange by this gateway. */
  readonly sent: ReadonlyMap<string, number>
}

interface Tracked {
  order: Order
  /** The last moment at which it can still trade, as far as this gateway knows. */
  lastChance: number
  /** How often in a row the lists did not show it after that moment. */
  unseen: number
}

export function flakyGateway(
  exchange: UnreliableExchange,
  mode: "paper" | "demo",
  startedAt: number
): FlakyGateway {
  let clock = startedAt
  let isRunning = false
  let halted: string | null = null
  let nextLists = 0
  const fillListeners = new Set<(fill: Fill) => void>()
  const orderListeners = new Set<(order: Order) => void>()
  const sent = new Map<string, number>()
  /** Orders this gateway has to find out about. */
  const tracked = new Map<string, Tracked>()
  /** Fills that were passed on, and those that are in the totals given out at the start. */
  const told = new Set<string>()
  const hidden = new Set<string>()
  const answers = new Map<string, ((order: Order) => void)[]>()

  const lastChanceOf = (order: Pick<Order, "expiresTs">, at: number): number =>
    order.expiresTs ?? at + TRIP_MS

  function hearOrder(order: Order): void {
    const known = tracked.get(order.clientId)
    if (known) {
      known.unseen = 0
      known.lastChance = Math.max(
        known.lastChance,
        lastChanceOf(order, order.createdTs)
      )
      if (isOver(order)) tracked.delete(order.clientId)
    }
    for (const listener of orderListeners) listener({ ...order })
    for (const answer of answers.get(order.clientId) ?? []) answer({ ...order })
    answers.delete(order.clientId)
  }

  function hearFill(fill: Fill, isRepeatAllowed: boolean): void {
    if (hidden.has(fill.id)) return
    if (told.has(fill.id) && !isRepeatAllowed) return
    told.add(fill.id)
    for (const listener of fillListeners) listener({ ...fill })
  }

  function readLists(now: number): void {
    const lists = exchange.lists(now)
    nextLists = now + (lists ? LISTS_MS : 500)
    if (!lists) return
    for (const fill of lists.fills) hearFill(fill, false)
    for (const order of lists.orders)
      if (tracked.has(order.clientId)) hearOrder(order)
    for (const [clientId, known] of [...tracked]) {
      const isProof =
        lists.asOf > known.lastChance &&
        now >= known.lastChance + PROOF_MS &&
        !lists.orders.some((one) => one.clientId === clientId) &&
        !lists.fills.some((one) => one.clientId === clientId)
      known.unseen = isProof ? known.unseen + 1 : 0
      if (known.unseen < 2) continue
      hearOrder({
        ...known.order,
        status: "rejected",
        error: "It never arrived.",
        updatedTs: now,
      })
    }
  }

  return {
    mode,
    sent,
    get problem() {
      return halted
    },
    start(unsettled = []) {
      isRunning = true
      halted = null
      const lists = exchange.finalLists(clock)
      // Trades from before the start are never told one by one, as with Kalshi's gateway.
      // Those of the orders below are in their totals. All others were booked before their order ended.
      for (const fill of lists.fills) hidden.add(fill.id)
      const found = unsettled.map((order): Order => {
        const theirs = lists.orders.find(
          (one) => one.clientId === order.clientId
        )
        const now = theirs ?? { ...order, status: "unknown" as const }
        if (!isOver(now))
          tracked.set(order.clientId, {
            order: now,
            lastChance: Math.max(
              lastChanceOf(order, order.createdTs),
              lastChanceOf(now, now.createdTs)
            ),
            unseen: 0,
          })
        return { ...now }
      })
      return Promise.resolve(found)
    },
    stop() {
      isRunning = false
      fillListeners.clear()
      orderListeners.clear()
    },
    advance(now) {
      clock = now
      if (!isRunning) return
      for (const news of exchange.advance(now))
        if (news.type === "fill") hearFill(news.fill, true)
        else hearOrder(news.order)
      if (now >= nextLists) readLists(now)
    },
    place(request: OrderRequest) {
      const refusal = !isRunning
        ? "The gateway is not running."
        : halted !== null && !request.reduceOnly
          ? halted
          : null
      const order: Order = {
        ...request,
        orderId: null,
        status: "pending",
        filledQty: 0,
        avgPrice: null,
        fees: 0,
        createdTs: clock,
        updatedTs: clock,
        error: null,
      }
      if (refusal !== null)
        return Promise.resolve({ ...order, status: "rejected", error: refusal })
      sent.set(request.clientId, (sent.get(request.clientId) ?? 0) + 1)
      tracked.set(request.clientId, {
        order,
        lastChance: lastChanceOf(request, clock),
        unseen: 0,
      })
      exchange.place(request, clock)
      // The answer is the first news about it. On this line that can take for ever.
      return new Promise((resolve) => {
        const waiting = answers.get(request.clientId) ?? []
        answers.set(request.clientId, [...waiting, resolve])
      })
    },
    renew({ clientId }, expiresTs) {
      const known = tracked.get(clientId)
      if (!known) return Promise.reject(new Error("That order is not open."))
      known.lastChance = Math.max(known.lastChance, expiresTs)
      exchange.renew(clientId, expiresTs, clock)
      return new Promise((resolve) => {
        const waiting = answers.get(clientId) ?? []
        answers.set(clientId, [...waiting, resolve])
      })
    },
    cancel({ clientId }) {
      exchange.cancel(clientId, clock)
      return Promise.resolve()
    },
    halt() {
      halted = STOPPED
      for (const clientId of tracked.keys()) exchange.cancel(clientId, clock)
      return Promise.resolve()
    },
    resume() {
      halted = null
      return Promise.resolve()
    },
    openOrders: () => Promise.resolve(exchange.paper.openOrders()),
    positions: (): Promise<Position[]> =>
      Promise.resolve(openPositions(exchange.paper.account())),
    balance: (): Promise<Micros> =>
      Promise.resolve(exchange.paper.account().cash),
    onFill(listener) {
      fillListeners.add(listener)
      return () => fillListeners.delete(listener)
    },
    onOrder(listener) {
      orderListeners.add(listener)
      return () => orderListeners.delete(listener)
    },
    // This gateway never stops trading by itself.
    onHalt: () => () => undefined,
  }
}
