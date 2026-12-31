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
 * The ledger is plain data, and it has to agree with the account:
 *
 * - A fill goes into the account and, with `noteFill`, into the ledger at the same
 *   moment. Otherwise its contracts count twice, as held and as still on order.
 * - The limits get the orders from `openOrders`, which knows what else the ledger
 *   has seen.
 * - An order may only be reported as over once all of its fills are booked.
 * - The result of a market is booked last: only once `canSettle` says that all of its
 *   orders are over.
 */
import type { Intent } from "../engine"
import type { Fill, Order, OrderRequest, OrderStatus } from "../orders"
import type { RuleStep } from "../sim/rule-engine"
import type { Qty } from "../units"
import type { OpenOrder } from "./account"
import { MAX_ORDER_LIFE_MS } from "./limits"

export interface TrackedOrder {
  /** As far as anybody knows: `filledQty` is what the exchange said or what the fills add up to, whichever is more. */
  readonly order: Order
  /** Until when the rule wants it to wait. The exchange only ever hears of the next few seconds. */
  readonly until: number | null
  /** Contracts of this order whose fills are in the account. */
  readonly booked: Qty
  /**
   * Contracts that orders which can open a position have traded on this market, in
   * this order's direction, since it started. It matters for an order that only
   * closes. See `OpenOrder`.
   */
  readonly mayHaveClosed: Qty
  /** Set for a sale that waits at the profit target, which goes without `reduceOnly`. Read it with `isSaleOrder`: books from before this mark have none. */
  readonly isSale?: boolean
}

/** Whether an order sells what the bot holds, whatever the exchange was told of it. */
export const isSaleOrder = ({
  order,
  isSale,
}: Pick<TrackedOrder, "isSale"> & {
  readonly order: Pick<Order, "reduceOnly">
}): boolean => isSale === true || order.reduceOnly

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

/** How long an order may go without an answer before somebody has to look. */
export const PATIENCE = {
  /** An order without an answer for this long counts as unknown. */
  answerMs: 15_000,
  /** One that is still unknown this long after its last chance to trade is hopeless. */
  doubtMs: 120_000,
}

/** The moment after which an order without an answer is one that the running place to trade will not explain any more. */
export const hopelessFrom = (
  { expiresTs, createdTs }: Pick<Order, "expiresTs" | "createdTs">,
  { answerMs, doubtMs }: typeof PATIENCE = PATIENCE
): number => (expiresTs ?? createdTs + answerMs) + doubtMs

/**
 * Whether an order has been unknown for too long to trade on. It ends the run. The
 * bot then asks the exchange again until it says what became of the order, and the
 * owner can clear it in the meantime.
 */
export const isHopeless = (
  order: Pick<Order, "status" | "expiresTs" | "createdTs">,
  now: number,
  patience: typeof PATIENCE = PATIENCE
): boolean => order.status === "unknown" && now > hopelessFrom(order, patience)

/**
 * A hopeless order as it stands once the owner has cleared it: over, with what is
 * known to have traded. Its id stays in the ledger, and news about it still counts.
 */
export const givenUp = (order: Order, now: number): Order => ({
  ...order,
  status: order.filledQty > 0 ? "canceled" : "rejected",
  updatedTs: now,
  error: "The owner cleared it. Nobody could find out what became of it.",
})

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

/**
 * Notes an order that is about to be sent. Null when its id was used before: then it must not be sent.
 *
 * @param isSale Whether it sells what is held. Only a waiting sale has to say so: `reduceOnly` says it of every other one.
 */
export function startOrder(
  ledger: OrderLedger,
  { request, until }: Pick<NewOrder, "request" | "until">,
  now: number,
  isSale = false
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
  const tracked: TrackedOrder = {
    order,
    until,
    booked: 0,
    mayHaveClosed: 0,
    ...(isSale && !request.reduceOnly && { isSale }),
  }
  return { ...ledger, [request.clientId]: tracked }
}

/** Takes in what the exchange, or the code that talks to it, says about an order. */
export function noteOrder(ledger: OrderLedger, seen: Order): OrderLedger {
  const known = ledger[seen.clientId]
  // Whatever exists has to be counted, even if we do not remember sending it.
  if (!known)
    return {
      ...ledger,
      [seen.clientId]: {
        order: seen,
        until: seen.expiresTs,
        booked: 0,
        mayHaveClosed: 0,
      },
    }
  const { order } = known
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
  return { ...ledger, [order.clientId]: { ...known, order: next } }
}

/**
 * Takes in a fill that the account has just counted for the first time. From here on
 * that much less of the order is open, even before the exchange says so. Without this
 * the limits would see the same contracts twice, and an order that adds risk could
 * look like one that does not.
 *
 * News can come out of order. An order that only closes may have traded before this
 * fill, when there was more to close. Each of those on the same side remembers that,
 * unless the fill is from an order that only closes too: that one cannot have opened
 * anything.
 */
export function noteFill(
  ledger: OrderLedger,
  {
    clientId,
    ticker,
    book,
    qty,
  }: Pick<Fill, "clientId" | "ticker" | "book" | "qty">
): OrderLedger {
  const filled = ledger[clientId]
  const canOpen = filled?.order.reduceOnly !== true
  return Object.fromEntries(
    Object.entries(ledger).map(([id, tracked]): [string, TrackedOrder] => {
      const { order } = tracked
      if (id === clientId) {
        const booked = tracked.booked + qty
        const filledQty = Math.max(order.filledQty, booked)
        return [id, { ...tracked, order: { ...order, filledQty }, booked }]
      }
      const isBeside =
        canOpen &&
        order.reduceOnly &&
        !isOver(order) &&
        order.ticker === ticker &&
        order.book === book
      const mayHaveClosed = tracked.mayHaveClosed + qty
      return [id, isBeside ? { ...tracked, mayHaveClosed } : tracked]
    })
  )
}

/** After a restart: an order without an answer may have been sent or not. */
export const recoverLedger = (ledger: OrderLedger): OrderLedger =>
  Object.fromEntries(
    Object.entries(ledger).map(([id, tracked]): [string, TrackedOrder] => [
      id,
      tracked.order.status === "pending"
        ? { ...tracked, order: { ...tracked.order, status: "unknown" } }
        : tracked,
    ])
  )

/** Every order that may still trade, whether the exchange has answered or not. */
export const openOrders = (ledger: OrderLedger): OpenOrder[] =>
  Object.values(ledger)
    .filter(({ order }) => !isOver(order))
    .map(({ order, mayHaveClosed }) =>
      order.reduceOnly && mayHaveClosed > 0
        ? { ...order, mayHaveClosed }
        : order
    )

/**
 * Whether the result of a market can be booked: every order on it is over, so no fill
 * is still on its way. Booked earlier, the result would pay for contracts that were
 * sold in the meantime, and the books would show a profit or a loss that never was.
 */
export const canSettle = (ledger: OrderLedger, ticker: string): boolean =>
  openOrders(ledger).every((order) => order.ticker !== ticker)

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

/** As far ahead as an order may expire, in whole seconds, but not longer than the rule wants it. */
const nextExpiry = (until: number, now: number): number =>
  Math.min(until, Math.ceil((now + MAX_ORDER_LIFE_MS) / 1_000) * 1_000)
