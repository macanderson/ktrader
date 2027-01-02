/**
 * What we know about our own orders. Kalshi says the same things several times,
 * late and in any order: in its answers, on the socket and in its lists. Here
 * they come together. Safe in the browser.
 *
 * - Fills come first. An order never shows more filled than has been passed on
 *   as fills, and is not reported as over while one of them is still missing.
 *   Otherwise a rule could see neither the order nor the position and buy twice.
 * - A fill is passed on once, however often Kalshi reports it.
 * - Old news never undoes newer news: fills only add up, and an order that is
 *   over stays over.
 */
import type {
  Fill,
  Micros,
  Order,
  OrderRequest,
  OrderStatus,
  Qty,
} from "@ktrader/core"

import type { FillReport, OrderName } from "./order-wire"

type Phase =
  /** Waiting for its turn, not sent. */
  | "queued"
  /** Sent. Kalshi has not said yet what became of it. */
  | "sent"
  | "open"
  | "over"
  /** Turned down, by Kalshi or before it was sent. */
  | "refused"
  /** Its answer got lost, and it never turned up. */
  | "written off"

export interface OrderRecord {
  /** What the caller gets to see. Replaced with every change, never modified. */
  order: Order
  phase: Phase
  /** Whether a request for it went out in this run. */
  isSent: boolean
  /** What Kalshi says has filled. The fills themselves can arrive a moment later. */
  saidFilled: Qty
  readonly fillIds: Set<string>
  /** Price times size of all fills. */
  value: Micros
  /** After this Kalshi neither accepts the order any more nor lets it trade. */
  lastTs: number
  /** There will be no answer to it any more. */
  isUnanswered: boolean
  /** How many lists in a row should have contained such an order and did not. */
  missing: number
  /** The owner has been told that nobody can say what became of it. */
  isReported: boolean
  /** When Kalshi says it took the order in. Only measured. Null until it has said so. */
  exchangeTs: number | null
}

export interface LogListener {
  fill: (fill: Fill) => void
  order: (order: Order) => void
  /** Something that must not happen, as one sentence. */
  alarm: (what: string) => void
}

/** Kalshi's word on an order. What is left out was not said. */
export interface OrderNews {
  orderId?: string
  /** Everything that has filled so far. */
  filledQty?: Qty
  isOpen?: boolean
}

/** Kalshi accepts a request until this long after the time in its signature. */
export const SIGNATURE_LIFE_MS = 30_000
/** Orders end on time without a word from us. This much later Kalshi should have said so. */
const OVERDUE_MS = 1_000

const lacksFills = ({ order, saidFilled }: OrderRecord): boolean =>
  order.filledQty < saidFilled

/** Whether everything is known about an order that the next one on its market depends on. */
export const isSettled = (record: OrderRecord): boolean =>
  record.phase !== "sent" && !(record.phase === "over" && lacksFills(record))

/** Whether nothing can happen to an order any more. */
export const isDone = (record: OrderRecord): boolean =>
  record.phase !== "queued" && record.phase !== "open" && isSettled(record)

export class OrderLog {
  private readonly records = new Map<string, OrderRecord>()

  constructor(
    private readonly now: () => number,
    private readonly listener: LogListener
  ) {}

  get(clientId: string): OrderRecord | undefined {
    return this.records.get(clientId)
  }

  find({ clientId, orderId }: OrderName): OrderRecord | undefined {
    const named = clientId === null ? undefined : this.records.get(clientId)
    return named ?? this.all().find(({ order }) => order.orderId === orderId)
  }

  /** Every order that something can still happen to. */
  unfinished(): OrderRecord[] {
    return this.all().filter((record) => !isDone(record))
  }

  /** Orders to look up, because by now the socket should have told us more. */
  unclear(): OrderRecord[] {
    const now = this.now()
    return this.all().filter(
      (record) =>
        (record.phase === "sent" && record.isUnanswered) ||
        (record.phase === "open" && now > record.lastTs + OVERDUE_MS) ||
        lacksFills(record)
    )
  }

  /** Whether something about an earlier order on this market is still unknown. */
  isFrozen(ticker: string): boolean {
    return this.all().some(
      (record) => record.order.ticker === ticker && !isSettled(record)
    )
  }

  add(request: OrderRequest): OrderRecord {
    const now = this.now()
    const record: OrderRecord = {
      order: {
        ...request,
        orderId: null,
        status: "pending",
        filledQty: 0,
        avgPrice: null,
        fees: 0,
        createdTs: now,
        updatedTs: now,
        error: null,
      },
      phase: "queued",
      isSent: false,
      saidFilled: 0,
      fillIds: new Set(),
      value: 0,
      lastTs: request.expiresTs ?? now + SIGNATURE_LIFE_MS,
      isUnanswered: false,
      missing: 0,
      isReported: false,
      exchangeTs: null,
    }
    this.records.set(request.clientId, record)
    return record
  }

  /** Takes over an order of an earlier run. What became of it, fills included, has to be found out again. */
  adopt(order: Order): OrderRecord {
    const { createdTs, orderId } = order
    const record = this.add(order)
    record.order = { ...record.order, createdTs, orderId }
    this.lose(record, createdTs)
    return record
  }

  sent(record: OrderRecord): void {
    record.isSent = true
    record.phase = "sent"
  }

  /** The answer to an order signed at `signedTs` got lost, so it may exist or not. */
  lose(record: OrderRecord, signedTs: number): void {
    record.isUnanswered = true
    record.lastTs = record.order.expiresTs ?? signedTs + SIGNATURE_LIFE_MS
    // Unless the socket has shown it already.
    if (record.phase === "queued") record.phase = "sent"
  }

  refuse(record: OrderRecord, why: string): void {
    // The socket may have shown it to be alive in the meantime. Seeing it counts for more.
    if (record.phase === "open" || record.saidFilled > 0) return
    record.phase = "refused"
    this.change(record, { error: why })
  }

  /** Tells the caller that nobody knows yet. */
  doubt(record: OrderRecord): void {
    this.change(record, { status: "unknown" })
  }

  /** Everything speaks against its existence. */
  writeOff(record: OrderRecord): void {
    record.phase = "written off"
    const error = "Kalshi never answered, and the order never turned up."
    this.change(record, { error })
  }

  /** The order may now wait until `expiresTs`. */
  renewed(record: OrderRecord, expiresTs: number): void {
    record.lastTs = Math.max(record.lastTs, expiresTs)
    this.change(record, { expiresTs: record.lastTs })
  }

  /** Kalshi no longer finds an open order. Its lists have to tell how it ended. */
  gone(record: OrderRecord): void {
    record.lastTs = Math.min(record.lastTs, this.now() - OVERDUE_MS - 1)
  }

  /** Passes on a fill, unless that has happened already. */
  fill(record: OrderRecord, { clientId: _, ...report }: FillReport): void {
    const { id, orderId, price, qty, fee } = report
    const { order, fillIds } = record
    if (fillIds.has(id) || this.isOther(record, orderId)) return
    fillIds.add(id)
    record.value += price * qty
    this.listener.fill({ ...report, clientId: order.clientId })
    const filledQty = order.filledQty + qty
    const avgPrice = record.value / filledQty
    const fees = order.fees + fee
    this.learn(record, { orderId, filledQty }, { filledQty, avgPrice, fees })
  }

  /** Takes in Kalshi's word on one of our orders. */
  learn(
    record: OrderRecord,
    { orderId, filledQty = 0, isOpen }: OrderNews,
    change: Partial<Order> = {}
  ): void {
    const { order, phase } = record
    if (orderId !== undefined && this.isOther(record, orderId)) return
    // An order that Kalshi turned down can still show up as canceled. That is no news.
    if (phase === "refused" && isOpen !== true && filledQty === 0) return
    const isBack = phase === "refused" || phase === "written off"

    record.saidFilled = Math.max(record.saidFilled, filledQty)
    if (isOpen === false || record.saidFilled >= order.qty)
      record.phase = "over"
    else if (phase !== "over" && (isOpen === true || isBack))
      record.phase = "open"
    const known = orderId ?? order.orderId
    this.change(record, { orderId: known, error: null, ...change })
    if (isBack)
      this.listener.alarm(
        `An order on ${order.ticker} that was turned down or given up for lost exists after all.`
      )
  }

  /** Forgets orders that ended before `ts`, so that a long run does not fill the memory. Those that were given up for lost stay. */
  forget(ts: number): void {
    for (const [clientId, record] of this.records) {
      const isOld = isDone(record) && record.order.updatedTs < ts
      if (isOld && record.phase !== "written off") this.records.delete(clientId)
    }
  }

  private all(): OrderRecord[] {
    return [...this.records.values()]
  }

  /** Whether Kalshi has a second order under the same id of ours. That cannot be sorted out here. */
  private isOther({ order }: OrderRecord, orderId: string): boolean {
    if (order.orderId === null || order.orderId === orderId) return false
    this.listener.alarm(
      `Kalshi has two orders with the same id on ${order.ticker}.`
    )
    return true
  }

  private change(record: OrderRecord, change: Partial<Order>): void {
    const before = record.order
    const order = { ...before, ...change }
    order.status = change.status ?? statusOf({ ...record, order })
    if (SHOWN.every((field) => order[field] === before[field])) return
    record.order = { ...order, updatedTs: this.now() }
    this.listener.order(record.order)
  }
}

/** A change in one of these is worth passing on. */
const SHOWN = ["status", "orderId", "filledQty", "expiresTs", "error"] as const

function statusOf(record: OrderRecord): OrderStatus {
  const { phase, order } = record
  switch (phase) {
    case "queued":
    case "sent":
      return order.status
    case "open":
      return "resting"
    case "over":
      // While fills are on their way the caller has to reckon with the full size.
      if (lacksFills(record)) return order.status
      return order.filledQty >= order.qty ? "filled" : "canceled"
    case "refused":
    case "written off":
      return "rejected"
  }
}
