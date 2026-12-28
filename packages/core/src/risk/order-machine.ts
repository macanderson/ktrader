/**
 * What a run has sent, and what became of it.
 *
 * One intent becomes one order, whatever goes wrong in between:
 *
 * - Its id follows from the run, the market and the rule's own count. Repeating a
 *   step after a crash gives the same id again.
 * - `startOrder` accepts an id once. Only an order that it accepted may be sent, and
 *   only after the ledger was saved.
 * - An order without an answer is `unknown`. It counts as open, and nothing that could
 *   add to it is sent, until the exchange has shown what became of it. Whoever talks
 *   to the exchange decides that. A new try is a new decision with a new id.
 *
 * The ledger is plain data. Fills belong into the account first: an order may only be
 * reported as over once all of its fills are booked.
 */
import type { Intent } from "../engine"
import type { Order, OrderRequest, OrderStatus } from "../orders"
import type { RuleStep } from "../sim/rule-engine"
import { MAX_ORDER_LIFE_MS } from "./limits"

export interface TrackedOrder {
  readonly order: Order
  /** Until when the rule wants it to wait. The exchange only ever hears of the next few seconds. */
  readonly until: number | null
}

/** By our own order id. */
export type OrderLedger = Readonly<Record<string, TrackedOrder>>

/** An order to be sent, once the limits allow it. */
export interface NewOrder {
  readonly kind: "place"
  readonly request: OrderRequest
  readonly until: number | null
}

export type Command = NewOrder | Extract<Intent, { kind: "cancel" }>

/** Waiting orders are renewed when they have this much time left. */
const RENEW_MS = MAX_ORDER_LIFE_MS / 2

/** What can follow. Everything else is old news that arrived late. */
const NEXT: Record<OrderStatus, readonly OrderStatus[]> = {
  pending: ["unknown", "resting", "filled", "canceled", "rejected"],
  unknown: ["resting", "filled", "canceled", "rejected"],
  resting: ["filled", "canceled"],
  // A cancel can cross with the last fill.
  canceled: ["filled"],
  filled: [],
  // Turned down or given up for lost, and there after all.
  rejected: ["resting", "filled", "canceled"],
}

export const isOver = ({ status }: Pick<Order, "status">): boolean =>
  status === "filled" || status === "canceled" || status === "rejected"

/**
 * Our own id for an order. Kalshi accepts letters, digits and a few signs, 64 in all.
 * Whenever a rule starts over with an empty state, the run needs a new id.
 */
export function newClientId(
  runId: string,
  ticker: string,
  number: number
): string {
  const id = `${runId}-${ticker.replaceAll(".", "_")}-${number}`
  if (!/^[\w\-:+=/]{1,64}$/.test(id))
    throw new Error(`"${id}" cannot be an order id. Use a shorter run id.`)
  return id
}

/** The orders and cancels of a step with ids and expiries, to be carried out in this order. */
export function commandsOf(
  runId: string,
  { state, intents }: RuleStep,
  now: number
): Command[] {
  let number = state.sent - intents.filter((one) => one.kind === "place").length
  return intents.map((intent) => {
    if (intent.kind === "cancel") return intent
    const { ticker, expiresTs: until } = intent.request
    const clientId = newClientId(runId, ticker, ++number)
    const expiresTs = until === null ? null : nextExpiry(until, now)
    return {
      kind: "place",
      request: { ...intent.request, clientId, expiresTs },
      until,
    }
  })
}

/** Notes an order that is about to be sent. Null when its id was used before: then it must not be sent. */
export function startOrder(
  ledger: OrderLedger,
  { request, until }: Pick<NewOrder, "request" | "until">,
  now: number
): OrderLedger | null {
  if (Object.hasOwn(ledger, request.clientId)) return null
  const order: Order = {
    ...request,
    orderId: null,
    status: "pending",
    filledQty: 0,
    avgPrice: null,
    fees: 0,
    createdTs: now,
    updatedTs: now,
    error: null,
  }
  return { ...ledger, [request.clientId]: { order, until } }
}

/** Takes in what the exchange, or the code that talks to it, says about an order. */
export function noteOrder(ledger: OrderLedger, seen: Order): OrderLedger {
  const known = ledger[seen.clientId]
  // Whatever exists has to be counted, even if we do not remember sending it.
  if (!known)
    return {
      ...ledger,
      [seen.clientId]: { order: seen, until: seen.expiresTs },
    }
  const { order, until } = known
  const isNews =
    seen.status === order.status || NEXT[order.status].includes(seen.status)
  const more = seen.filledQty >= order.filledQty ? seen : order
  const next: Order = {
    ...order,
    orderId: seen.orderId ?? order.orderId,
    status: isNews ? seen.status : order.status,
    error: isNews ? seen.error : order.error,
    // The later one counts, because a renewal may have arrived although its answer did not.
    expiresTs:
      order.expiresTs === null
        ? null
        : Math.max(order.expiresTs, seen.expiresTs ?? 0),
    filledQty: more.filledQty,
    avgPrice: more.avgPrice,
    fees: more.fees,
    updatedTs: Math.max(order.updatedTs, seen.updatedTs),
  }
  return { ...ledger, [order.clientId]: { order: next, until } }
}

/** After a restart: an order without an answer may have been sent or not. */
export const recoverLedger = (ledger: OrderLedger): OrderLedger =>
  Object.fromEntries(
    Object.entries(ledger).map(([id, { order, until }]) => [
      id,
      order.status === "pending"
        ? { order: { ...order, status: "unknown" }, until }
        : { order, until },
    ])
  )

/** Every order that may still trade, whether the exchange has answered or not. */
export const openOrders = (ledger: OrderLedger): Order[] =>
  Object.values(ledger)
    .map(({ order }) => order)
    .filter((order) => !isOver(order))

/** Notes that an order is about to be canceled. It is not renewed any more, so it ends within seconds even if the cancel gets lost. */
export function endOrder(
  ledger: OrderLedger,
  clientId: string,
  now: number
): OrderLedger {
  const known = ledger[clientId]
  return known ? { ...ledger, [clientId]: { ...known, until: now } } : ledger
}

/** Waiting orders that would expire soon although the rule still wants them, with their next expiry. */
export const ordersToRenew = (
  ledger: OrderLedger,
  now: number
): { order: Order; expiresTs: number }[] =>
  Object.values(ledger).flatMap(({ order, until }) => {
    const { status, expiresTs } = order
    if (status !== "resting" || expiresTs === null || until === null) return []
    const isDue = expiresTs - now <= RENEW_MS && expiresTs < until
    return isDue && expiresTs > now
      ? [{ order, expiresTs: nextExpiry(until, now) }]
      : []
  })

/** Forgets orders that ended before `ts`, so that a long run does not carry all of them along. */
export const forgetOrders = (ledger: OrderLedger, ts: number): OrderLedger =>
  Object.fromEntries(
    Object.entries(ledger).filter(
      ([, { order }]) => !isOver(order) || order.updatedTs >= ts
    )
  )

/** As far ahead as an order may expire, in whole seconds, but not longer than the rule wants it. */
const nextExpiry = (until: number, now: number): number =>
  Math.min(until, Math.ceil((now + MAX_ORDER_LIFE_MS) / 1_000) * 1_000)
