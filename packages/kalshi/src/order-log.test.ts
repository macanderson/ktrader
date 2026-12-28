import type { Fill, Order, OrderRequest } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import { isDone, isSettled, OrderLog, SIGNATURE_LIFE_MS } from "./order-log"
import type { OrderRecord } from "./order-log"

const NOW = 1_799_168_460_000
const TICKER = "KXBTC15M-27JAN051215-15"

const REQUEST: OrderRequest = {
  clientId: "one",
  ticker: TICKER,
  book: "bid",
  price: 4_800,
  qty: 500,
  tif: "gtc",
  postOnly: false,
  reduceOnly: false,
  expiresTs: NOW + 10_000,
  reason: "test",
}

function setUp() {
  const clock = { now: NOW }
  const fills: Fill[] = []
  const orders: Order[] = []
  const alarms: string[] = []
  const log = new OrderLog(() => clock.now, {
    fill: (fill) => fills.push(fill),
    order: (order) => {
      const passedOn = fills.reduce((sum, { qty }) => sum + qty, 0)
      // Whoever adds up the fills must never be behind what the order shows.
      expect(order.filledQty).toBe(passedOn)
      orders.push(order)
    },
    alarm: (what) => alarms.push(what),
  })
  /** An order that is on its way. */
  const send = (change: Partial<OrderRequest> = {}): OrderRecord => {
    const record = log.add({ ...REQUEST, ...change })
    log.sent(record)
    return record
  }
  return { clock, log, fills, orders, alarms, send }
}

const fill = (
  id: string,
  qty: number,
  price: number,
  clientId: string | null = null
) => ({
  id,
  orderId: "k-1",
  clientId,
  ticker: TICKER,
  book: "bid" as const,
  price,
  qty,
  maker: false,
  fee: qty * 10,
  ts: NOW,
})

function* inEveryOrder<T>(items: readonly T[]): Generator<T[]> {
  if (items.length === 0) yield []
  for (const [i, item] of items.entries())
    for (const rest of inEveryOrder(items.toSpliced(i, 1)))
      yield [item, ...rest]
}

type News = (log: OrderLog, record: OrderRecord) => void

describe("news in any order", () => {
  const said =
    (filledQty: number, isOpen?: boolean): News =>
    (log, record) => {
      log.learn(record, { orderId: "k-1", filledQty, isOpen })
    }
  const filled =
    (id: string, qty: number, price: number): News =>
    (log, record) => {
      log.fill(record, fill(id, qty, price))
    }

  it("ends with the same filled order", () => {
    const news = [
      said(300, true),
      said(500, false),
      filled("a", 300, 4_700),
      filled("b", 200, 4_800),
      // Kalshi repeats itself.
      filled("a", 300, 4_700),
      said(0, true),
    ]
    let count = 0
    for (const sequence of inEveryOrder(news)) {
      const { log, fills, orders, alarms, send } = setUp()
      const record = send()
      for (const tell of sequence) tell(log, record)
      expect(record.order).toMatchObject({
        orderId: "k-1",
        status: "filled",
        filledQty: 500,
        avgPrice: (300 * 4_700 + 200 * 4_800) / 500,
        fees: 5_000,
      })
      expect(fills.map(({ id }) => id).sort()).toEqual(["a", "b"])
      expect(isDone(record)).toBe(true)
      // The end is told once, at the end.
      const ends = orders.filter(({ status }) => status === "filled")
      expect(ends).toEqual([record.order])
      expect(orders.at(-1)).toBe(record.order)
      expect(alarms).toEqual([])
      count += 1
    }
    expect(count).toBe(720)
  })

  it("ends with the same canceled order", () => {
    const news = [
      said(0, true),
      said(200, true),
      said(200, false),
      filled("a", 150, 4_700),
      filled("b", 50, 4_700),
    ]
    for (const sequence of inEveryOrder(news)) {
      const { log, orders, send } = setUp()
      const record = send()
      for (const tell of sequence) tell(log, record)
      expect(record.order).toMatchObject({ status: "canceled", filledQty: 200 })
      expect(isDone(record)).toBe(true)
      const ends = orders.filter(({ status }) => status === "canceled")
      expect(ends).toEqual([record.order])
    }
  })

  it("ends with the same refusal", () => {
    const refused: News = (log, record) => {
      log.refuse(record, "post only cross")
    }
    // Kalshi reports such an order twice, once as canceled.
    for (const sequence of inEveryOrder([refused, said(0, false)])) {
      const { log, alarms, send } = setUp()
      const record = send()
      for (const tell of sequence) tell(log, record)
      expect(record.order).toMatchObject({
        status: "rejected",
        error: "post only cross",
      })
      expect(isDone(record)).toBe(true)
      expect(alarms).toEqual([])
    }
  })
})

describe("an order", () => {
  it("keeps its market waiting until everything about it is known", () => {
    const { log, send } = setUp()
    const record = send()
    expect(log.isFrozen(TICKER)).toBe(true)
    expect(log.isFrozen("another")).toBe(false)
    log.learn(record, { orderId: "k-1", isOpen: true })
    expect(log.isFrozen(TICKER)).toBe(false)
    log.learn(record, { filledQty: 200, isOpen: false })
    // Two contracts are ours, and we do not know at what price.
    expect(log.isFrozen(TICKER)).toBe(true)
    expect(record.order.status).toBe("resting")
    log.fill(record, fill("a", 200, 4_700))
    expect(log.isFrozen(TICKER)).toBe(false)
    expect(record.order.status).toBe("canceled")
  })

  it("is looked up when the news about it is overdue", () => {
    const { clock, log, send } = setUp()
    const record = send()
    expect(log.unclear()).toEqual([])
    log.lose(record, NOW)
    expect(log.unclear()).toEqual([record])
    log.learn(record, { orderId: "k-1", isOpen: true })
    expect(log.unclear()).toEqual([])
    clock.now = NOW + 11_000
    expect(log.unclear()).toEqual([])
    clock.now += 1
    expect(log.unclear()).toEqual([record])
    log.renewed(record, NOW + 20_000)
    expect(log.unclear()).toEqual([])
    log.gone(record)
    expect(log.unclear()).toEqual([record])
    log.learn(record, { filledQty: 100, isOpen: false })
    expect(log.unclear()).toEqual([record])
    log.fill(record, fill("a", 100, 4_800))
    expect(log.unclear()).toEqual([])
    expect(log.unfinished()).toEqual([])
  })

  it("that cannot expire can arrive for as long as its signature is good", () => {
    const { log, send } = setUp()
    const exit = send({ tif: "ioc", reduceOnly: true, expiresTs: null })
    log.lose(exit, NOW + 50)
    expect(exit.lastTs).toBe(NOW + 50 + SIGNATURE_LIFE_MS)
  })

  it("is never renewed to an earlier time", () => {
    const { log, send } = setUp()
    const record = send()
    log.learn(record, { orderId: "k-1", isOpen: true })
    log.renewed(record, NOW + 5_000)
    expect(record.order.expiresTs).toBe(NOW + 10_000)
  })

  it("tells of a change once and leaves what it told alone", () => {
    const { log, orders, send } = setUp()
    const record = send()
    const before = record.order
    log.learn(record, { orderId: "k-1", isOpen: true })
    log.learn(record, { orderId: "k-1", isOpen: true })
    log.learn(record, { orderId: "k-1", isOpen: undefined })
    expect(orders).toEqual([{ ...before, orderId: "k-1", status: "resting" }])
    expect(before.status).toBe("pending")
  })

  it("is found by either name", () => {
    const { log, send } = setUp()
    const record = send()
    expect(log.find({ clientId: null, orderId: "k-1" })).toBeUndefined()
    expect(log.find({ clientId: "one", orderId: "k-1" })).toBe(record)
    log.learn(record, { orderId: "k-1", isOpen: true })
    expect(log.find({ clientId: null, orderId: "k-1" })).toBe(record)
    expect(log.find({ clientId: "by hand", orderId: "k-2" })).toBeUndefined()
  })
})

describe("what must not happen", () => {
  it("an order that was turned down is alive", () => {
    const signs = [
      { orderId: "k-1", isOpen: true },
      { orderId: "k-1", filledQty: 100 },
    ]
    for (const news of signs) {
      const { log, alarms, send } = setUp()
      const record = send()
      log.refuse(record, "no")
      log.learn(record, news)
      expect(alarms).toHaveLength(1)
      expect(isDone(record)).toBe(false)
    }
  })

  it("an order that was given up for lost turns up, even if it did nothing", () => {
    const { clock, log, orders, alarms, send } = setUp()
    const record = send()
    log.lose(record, NOW)
    log.writeOff(record)
    expect(record.order.status).toBe("rejected")
    expect(isDone(record)).toBe(true)
    // Not even a day later is it forgotten.
    clock.now += 86_400_000
    log.forget(clock.now)
    expect(log.get("one")).toBe(record)
    log.learn(record, { orderId: "k-1", filledQty: 0, isOpen: false })
    expect(alarms).toEqual([
      `An order on ${TICKER} that was turned down or given up for lost exists after all.`,
    ])
    expect(orders.at(-1)?.status).toBe("canceled")
  })

  it("an order that was given up for lost has filled", () => {
    const { log, fills, alarms, send } = setUp()
    const record = send()
    log.lose(record, NOW)
    log.writeOff(record)
    log.fill(record, fill("a", 500, 4_800, "one"))
    expect(fills).toHaveLength(1)
    expect(record.order).toMatchObject({ status: "filled", error: null })
    expect(alarms).toHaveLength(1)
  })

  it("Kalshi has two orders with one id of ours", () => {
    const { log, fills, alarms, send } = setUp()
    const record = send()
    log.learn(record, { orderId: "k-1", isOpen: true })
    log.fill(record, { ...fill("x", 100, 4_800, "one"), orderId: "k-2" })
    expect(alarms).toEqual([
      `Kalshi has two orders with the same id on ${TICKER}.`,
    ])
    // It belongs to an order we know nothing about.
    expect(fills).toEqual([])
    log.learn(record, { orderId: "k-2", isOpen: false })
    expect(record.order.status).toBe("resting")
  })
})

describe("over time", () => {
  it("orders are forgotten once they are over", () => {
    const { clock, log, send } = setUp()
    const over = send()
    log.learn(over, { orderId: "k-1", isOpen: false })
    const open = send({ clientId: "two" })
    log.learn(open, { orderId: "k-2", isOpen: true })
    log.forget(NOW)
    expect(log.get("one")).toBe(over)
    clock.now += 1
    log.forget(clock.now)
    expect(log.get("one")).toBeUndefined()
    expect(log.get("two")).toBe(open)
  })

  it("an order of an earlier run is worked out again from nothing", () => {
    const { log, fills, send } = setUp()
    const earlier: Order = {
      ...send({ clientId: "other" }).order,
      ...REQUEST,
      orderId: "k-1",
      status: "resting",
      filledQty: 200,
      avgPrice: 4_700,
      fees: 2_000,
      createdTs: NOW - 60_000,
      expiresTs: NOW - 50_000,
    }
    const record = log.adopt(earlier)
    expect(record.order).toMatchObject({
      orderId: "k-1",
      status: "pending",
      filledQty: 0,
      avgPrice: null,
      createdTs: NOW - 60_000,
    })
    expect(isSettled(record)).toBe(false)
    expect(log.unclear()).toEqual([record])
    log.learn(record, { orderId: "k-1", filledQty: 300, isOpen: false })
    log.fill(record, fill("a", 200, 4_700))
    log.fill(record, fill("b", 100, 4_800))
    expect(record.order).toMatchObject({ status: "canceled", filledQty: 300 })
    expect(fills).toHaveLength(2)
  })
})
