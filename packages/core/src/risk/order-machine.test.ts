import { describe, expect, it } from "vitest"

import type { Intent } from "../engine"
import type { Fill, Order, OrderRequest, OrderStatus } from "../orders"
import { NEW_RULE_STATE } from "../sim/rule-engine"
import type { RuleStep } from "../sim/rule-engine"
import { OPEN, orderWith, requestWith } from "../sim/testing"
import { createRandom } from "../testing/random"
import {
  canSettle,
  givenUp,
  hopelessFrom,
  isHopeless,
  isSaleOrder,
  commandsOf,
  endOrder,
  newClientId,
  noteFill,
  noteOrder,
  openOrders,
  ordersToRenew,
  recoverLedger,
  startOrder,
} from "./order-machine"
import type { NewOrder, OrderLedger } from "./order-machine"

const NOW = OPEN + 60_000

const wants = (changes: Partial<OrderRequest> = {}): Intent => {
  const { clientId: _none, ...request } = requestWith(changes)
  return { kind: "place", request }
}

/** What the rule engine returns after it has placed these orders. */
const stepWith = (sentBefore: number, intents: Intent[]): RuleStep => ({
  state: {
    ...NEW_RULE_STATE,
    sent: sentBefore + intents.filter(({ kind }) => kind === "place").length,
  },
  intents,
})

const started = (changes: Partial<OrderRequest> = {}): OrderLedger => {
  const request = requestWith(changes)
  const ledger = startOrder({}, { request, until: request.expiresTs }, NOW)
  if (!ledger) throw new Error("The order was not started.")
  return ledger
}

const only = (ledger: OrderLedger): Order | undefined =>
  Object.values(ledger)[0]?.order

describe("an order that sells", () => {
  it("says so where the exchange is not told, and is no sale in books from before the mark", () => {
    const tracked = (reduceOnly: boolean, isSale?: boolean) => {
      const request = requestWith({ reduceOnly })
      const order = { request, until: null }
      return startOrder({}, order, NOW, isSale)?.[request.clientId]
    }
    const [waits, buys, closes] = [
      tracked(false, true),
      tracked(false),
      tracked(true, true),
    ]
    expect(waits?.isSale).toBe(true)
    expect(waits && isSaleOrder(waits)).toBe(true)
    expect(buys && isSaleOrder(buys)).toBe(false)
    expect(closes && isSaleOrder(closes)).toBe(true)
    // Only a sale that needs the mark carries it.
    expect(buys).not.toHaveProperty("isSale")
    expect(closes).not.toHaveProperty("isSale")
  })
})

describe("from intents to orders", () => {
  it("numbers the orders of a step and keeps their order", () => {
    const cancel: Intent = { kind: "cancel", clientId: "run-0", reason: "Old." }
    const step = stepWith(4, [cancel, wants(), wants({ book: "ask" })])
    const commands = commandsOf("run", step, NOW)
    expect(commands[0]).toEqual(cancel)
    expect(
      commands
        .slice(1)
        .map((one) => one.kind === "place" && one.request.clientId)
    ).toEqual(["run-TEST-1-5", "run-TEST-1-6"])
    // The same step after a crash is the same orders.
    expect(commandsOf("run", step, NOW + 5_000)).toMatchObject([
      cancel,
      { request: { clientId: "run-TEST-1-5" } },
      { request: { clientId: "run-TEST-1-6" } },
    ])
  })

  it("tells the exchange only the next seconds of a long wait", () => {
    const expiry = (expiresTs: number | null, now = NOW) => {
      const [one] = commandsOf("run", stepWith(0, [wants({ expiresTs })]), now)
      return one?.kind === "place" ? [one.request.expiresTs, one.until] : null
    }
    const until = NOW + 60_000
    expect(expiry(until)).toEqual([NOW + 10_000, until])
    expect(expiry(until, NOW + 1)).toEqual([NOW + 11_000, until])
    expect(expiry(NOW + 4_000)).toEqual([NOW + 4_000, NOW + 4_000])
    expect(expiry(null)).toEqual([null, null])
  })

  it("makes ids that Kalshi accepts, or none at all", () => {
    expect(newClientId("run", "KXBTCD-26DEC2810-T87499.99", 7)).toBe(
      "run-KXBTCD-26DEC2810-T87499_99-7"
    )
    expect(() => newClientId("a run", "TEST-1", 1)).toThrow(/order id/)
    expect(() => newClientId("r".repeat(60), "TEST-1", 1)).toThrow(/shorter/)
  })
})

describe("the life of an order", () => {
  it("starts once", () => {
    const ledger = started()
    expect(only(ledger)).toEqual({
      ...requestWith(),
      orderId: null,
      status: "pending",
      filledQty: 0,
      avgPrice: null,
      fees: 0,
      createdTs: NOW,
      updatedTs: NOW,
      error: null,
    })
    const again: Pick<NewOrder, "request" | "until"> = {
      request: requestWith({ price: 4_000 }),
      until: null,
    }
    expect(startOrder(ledger, again, NOW)).toBeNull()
    // Not even after it is over.
    const over = noteOrder(ledger, orderWith({ status: "rejected" }))
    expect(startOrder(over, again, NOW)).toBeNull()
  })

  const ALL: OrderStatus[] = [
    "pending",
    "unknown",
    "resting",
    "filled",
    "canceled",
    "rejected",
  ]
  it.each<[OrderStatus, OrderStatus[]]>([
    ["pending", ["unknown", "resting", "filled", "canceled", "rejected"]],
    ["unknown", ["resting", "filled", "canceled", "rejected"]],
    ["resting", ["filled", "canceled"]],
    ["canceled", ["filled"]],
    ["filled", []],
    ["rejected", ["resting", "filled", "canceled"]],
  ])("goes from %s only to %j", (status, next) => {
    for (const seen of ALL) {
      const tracked = {
        order: orderWith({ status }),
        until: null,
        booked: 0,
        mayHaveClosed: 0,
      }
      const ledger = { "run-1": tracked }
      const after = only(noteOrder(ledger, orderWith({ status: seen })))?.status
      expect(after).toBe(next.includes(seen) ? seen : status)
    }
  })

  it("learns more fills, but never fewer", () => {
    const partly = { filledQty: 40, avgPrice: 5_000, fees: 7 }
    const more = { filledQty: 60, avgPrice: 4_990, fees: 9 }
    let ledger = noteOrder(started(), orderWith(partly))
    ledger = noteOrder(ledger, orderWith({ ...more, orderId: null }))
    expect(only(ledger)).toMatchObject({ ...more, orderId: "exchange-1" })
    ledger = noteOrder(ledger, orderWith({ ...partly, updatedTs: NOW - 9 }))
    expect(only(ledger)).toMatchObject({ ...more, updatedTs: NOW })
    // The same fills, now with the fee that was charged in the end.
    more.fees = 8
    ledger = noteOrder(ledger, orderWith(more))
    expect(only(ledger)).toMatchObject(more)
    // The cancel is news although its count is an old one.
    ledger = noteOrder(ledger, orderWith({ ...partly, status: "canceled" }))
    expect(only(ledger)).toMatchObject({ ...more, status: "canceled" })
  })

  it("keeps the reason of the state it is in", () => {
    const rejected = orderWith({
      status: "rejected",
      error: "Not enough cash.",
    })
    const ledger = noteOrder(started(), rejected)
    const late = orderWith({ status: "unknown", error: "No answer." })
    expect(only(noteOrder(ledger, late))?.error).toBe("Not enough cash.")
    expect(only(noteOrder(ledger, orderWith()))?.error).toBeNull()
  })

  it("counts an order that it does not remember sending", () => {
    const stray = orderWith({ clientId: "other-9" })
    const ledger = noteOrder(started(), stray)
    expect(openOrders(ledger)).toHaveLength(2)
    expect(ledger["other-9"]?.until).toBe(stray.expiresTs)
  })

  it("does not trust an order without an answer after a restart", () => {
    const both = noteOrder(started(), orderWith({ clientId: "run-2" }))
    const recovered = recoverLedger(both)
    expect(openOrders(recovered).map(({ status }) => status)).toEqual([
      "unknown",
      "resting",
    ])
  })

  it("counts a fill that is in the account, before the exchange says so", () => {
    const part = { ticker: "TEST-1", book: "bid" } as const
    const fill = { ...part, clientId: "run-1", qty: 30 }
    const once = noteFill(started({ qty: 100 }), fill)
    expect(only(once)).toMatchObject({ status: "pending", filledQty: 30 })
    expect(only(noteFill(once, fill))?.filledQty).toBe(60)
    // The exchange reports the same contracts, and not more of them.
    const said = noteOrder(once, orderWith({ qty: 100, filledQty: 30 }))
    expect(only(said)).toMatchObject({ status: "resting", filledQty: 30 })
    // It knows of a fill that the account has not seen yet.
    const ahead = noteOrder(once, orderWith({ qty: 100, filledQty: 50 }))
    expect(only(ahead)?.filledQty).toBe(50)
    expect(only(noteFill(ahead, { ...fill, qty: 20 }))?.filledQty).toBe(50)
    expect(only(noteFill(ahead, { ...fill, qty: 40 }))?.filledQty).toBe(70)
    // A restart keeps the count.
    expect(only(noteFill(recoverLedger(once), fill))?.filledQty).toBe(60)
    expect(noteFill(once, { ...fill, clientId: "other-9" })).toEqual(once)
  })

  it("remembers what an order that only closes may have closed before", () => {
    // Five are sold short. One order buys them back and can do no more than that.
    const cover = { clientId: "cover", qty: 500, reduceOnly: true } as const
    const short = started({
      ...cover,
      tif: "ioc",
      postOnly: false,
      expiresTs: null,
    })
    const bought: Pick<Fill, "clientId" | "ticker" | "book" | "qty"> = {
      clientId: "run-9",
      ticker: "TEST-1",
      book: "bid",
      qty: 300,
    }
    const seen = (ledger: OrderLedger): (number | undefined)[] =>
      openOrders(ledger).map(({ mayHaveClosed }) => mayHaveClosed)
    expect(seen(short)).toEqual([undefined])
    // Another order buys three. Whether that was before the five were bought back or after, nobody knows yet.
    const beside = noteFill(short, bought)
    expect(seen(beside)).toEqual([300])
    expect(seen(noteFill(beside, bought))).toEqual([600])
    expect(seen(recoverLedger(beside))).toEqual([300])
    // Trades the other way, on another market or of the order itself say nothing about that.
    for (const other of [
      { book: "ask" },
      { ticker: "TEST-2" },
      { clientId: "cover" },
    ] as const)
      expect(seen(noteFill(short, { ...bought, ...other }))).toEqual([
        undefined,
      ])
    // An order that only closes cannot have opened anything, so it changes nothing for the other.
    const two = startOrder(
      short,
      { request: requestWith({ ...cover, clientId: "cover-2" }), until: null },
      NOW
    )
    if (!two) throw new Error("The order was not started.")
    const closed = noteFill(two, { ...bought, clientId: "cover-2" })
    expect(seen(closed)).toEqual([undefined, undefined])
    // An order that can open a position has no use for it, and one that is over does not count any more.
    expect(seen(noteFill(started(), bought))).toEqual([undefined])
    const over = noteOrder(short, orderWith({ ...cover, status: "canceled" }))
    expect(noteFill(over, bought)).toEqual(over)
  })

  it("lets a market be paid out only once all of its orders are over", () => {
    const pending = started()
    expect(canSettle({}, "TEST-1")).toBe(true)
    expect(canSettle(pending, "TEST-1")).toBe(false)
    expect(canSettle(pending, "TEST-2")).toBe(true)
    // An order that nobody can account for may still turn into a fill. So may one that was asked to go.
    expect(canSettle(recoverLedger(pending), "TEST-1")).toBe(false)
    const resting = noteOrder(pending, orderWith())
    expect(canSettle(endOrder(resting, "run-1", NOW), "TEST-1")).toBe(false)
    for (const status of ["filled", "canceled", "rejected"] as const)
      expect(
        canSettle(noteOrder(pending, orderWith({ status })), "TEST-1")
      ).toBe(true)
  })
})

describe("an order that is given up for lost", () => {
  const lost = (changes: Partial<Order> = {}): Order =>
    orderWith({ status: "unknown", createdTs: NOW, ...changes })

  it("is hopeless two minutes after its last chance to trade, and not before", () => {
    const order = lost({ expiresTs: NOW + 10_000 })
    expect(hopelessFrom(order)).toBe(NOW + 130_000)
    expect(isHopeless(order, NOW + 130_000)).toBe(false)
    expect(isHopeless(order, NOW + 130_001)).toBe(true)
    // Without an expiry its last chance is the moment its answer was due.
    expect(hopelessFrom(lost({ expiresTs: null }))).toBe(NOW + 135_000)
    expect(hopelessFrom(order, { answerMs: 1, doubtMs: 5 })).toBe(NOW + 10_005)
  })

  it("is only ever one without an answer", () => {
    const statuses: OrderStatus[] = [
      "pending",
      "resting",
      "filled",
      "canceled",
      "rejected",
    ]
    for (const status of statuses)
      expect(isHopeless(lost({ status }), NOW + 3_600_000)).toBe(false)
  })

  it("is over, keeps its id, and lets its market be settled", () => {
    const ledger = recoverLedger(started({ expiresTs: NOW + 10_000 }))
    const order = only(ledger)
    if (!order) throw new Error("There is no order.")
    expect(canSettle(ledger, order.ticker)).toBe(false)
    const cleared = noteOrder(ledger, givenUp(order, NOW + 200_000))
    expect(only(cleared)).toMatchObject({
      status: "rejected",
      filledQty: 0,
      updatedTs: NOW + 200_000,
    })
    expect(only(cleared)?.error).toContain("The owner cleared it")
    expect(openOrders(cleared)).toEqual([])
    expect(canSettle(cleared, order.ticker)).toBe(true)
    // The id stays taken: nothing can send this order again.
    expect(
      startOrder(
        cleared,
        { request: requestWith({ clientId: order.clientId }), until: null },
        NOW + 200_000
      )
    ).toBe(null)
  })

  it("counts as canceled when a part of it had traded", () => {
    const order = lost({ filledQty: 100, avgPrice: 5_000 })
    expect(givenUp(order, NOW + 200_000)).toMatchObject({
      status: "canceled",
      filledQty: 100,
      avgPrice: 5_000,
    })
  })

  it("is taken back when it turns up after all", () => {
    const ledger = recoverLedger(started({ expiresTs: NOW + 10_000 }))
    const order = only(ledger)
    if (!order) throw new Error("There is no order.")
    const cleared = noteOrder(ledger, givenUp(order, NOW + 200_000))
    const found = noteOrder(cleared, { ...order, status: "resting" })
    expect(openOrders(found)).toHaveLength(1)
  })
})

describe("renewing a waiting order", () => {
  const ledgerWith = (until: number, changes: Partial<Order> = {}) => ({
    "run-1": { order: orderWith(changes), until, booked: 0, mayHaveClosed: 0 },
  })
  const renewals = (ledger: OrderLedger, now: number) =>
    ordersToRenew(ledger, now).map(({ expiresTs }) => expiresTs)
  /** `orderWith` expires here. */
  const END = NOW + 10_000

  it("happens when half of its time is over, for as long as the rule wants it", () => {
    const long = ledgerWith(NOW + 60_000)
    expect(renewals(long, NOW + 4_999)).toEqual([])
    expect(renewals(long, NOW + 5_000)).toEqual([NOW + 15_000])
    expect(renewals(long, NOW + 5_200)).toEqual([NOW + 16_000])
    expect(renewals(ledgerWith(NOW + 12_000), NOW + 5_000)).toEqual([
      NOW + 12_000,
    ])
    expect(renewals(ledgerWith(END), NOW + 9_000)).toEqual([])
  })

  it("does not happen when it is too late, or when nobody knows the order", () => {
    expect(renewals(ledgerWith(NOW + 60_000), END)).toEqual([])
    for (const status of ["pending", "unknown", "filled", "canceled"] as const)
      expect(renewals(ledgerWith(NOW + 60_000, { status }), END - 1)).toEqual(
        []
      )
  })

  it("stops once the order was asked to go", () => {
    const long = ledgerWith(NOW + 60_000)
    const ending = endOrder(long, "run-1", NOW + 1_000)
    expect(renewals(ending, NOW + 5_000)).toEqual([])
    // It counts until the exchange says that it is gone.
    expect(openOrders(ending)).toEqual(openOrders(long))
    expect(endOrder(long, "run-2", NOW + 1_000)).toBe(long)
  })

  it("believes the later expiry, because an answer can get lost", () => {
    const ledger = noteOrder(
      ledgerWith(NOW + 60_000),
      orderWith({ expiresTs: NOW + 15_000 })
    )
    expect(only(ledger)?.expiresTs).toBe(NOW + 15_000)
    for (const expiresTs of [END, null]) {
      const later = noteOrder(ledger, orderWith({ expiresTs }))
      expect(only(later)?.expiresTs).toBe(NOW + 15_000)
    }
    // An order that trades at once never gets one.
    const none = started({ tif: "ioc", postOnly: false, expiresTs: null })
    const seen = noteOrder(none, orderWith({ expiresTs: null }))
    expect(only(seen)?.expiresTs).toBeNull()
  })
})

describe("when anything can go wrong at any moment", () => {
  /** An exchange that does what it is told, behind a line that loses messages both ways. */
  function badLine(chance: (p: number) => boolean) {
    const orders = new Map<string, Order>()
    const received: string[] = []
    return {
      orders,
      received,
      send(request: OrderRequest): Order | null {
        if (chance(0.15)) return null
        received.push(request.clientId)
        const status = chance(0.2) ? "rejected" : "resting"
        const order = orderWith({ ...request, status })
        orders.set(request.clientId, order)
        return chance(0.15) ? null : { ...order }
      },
      /** Time passes: some orders fill, others end. */
      live() {
        for (const order of orders.values()) {
          if (order.status !== "resting") continue
          if (chance(0.1)) order.filledQty += 50
          if (order.filledQty === order.qty) order.status = "filled"
          else if (chance(0.1)) order.status = "canceled"
        }
      },
    }
  }

  it("never sends two orders for one intent and never loses sight of one", () => {
    const random = createRandom(11)
    const chance = (p: number): boolean => random.uniform() < p
    for (let run = 0; run < 200; run++) {
      const line = badLine(chance)
      const { orders, received } = line
      /** On disk. A crash loses everything else. */
      let saved: { sent: number; ledger: OrderLedger } = { sent: 0, ledger: {} }
      const restart = (): void => {
        saved = { ...saved, ledger: recoverLedger(saved.ledger) }
      }
      /** Answers that are still on their way. They come late, twice and in any order. */
      const late: Order[] = []

      for (let now = NOW; now < NOW + 40_000; now += 1_000) {
        line.live()
        for (const { clientId, status } of openOrders(saved.ledger)) {
          const truth = orders.get(clientId)
          if (truth && chance(0.4)) late.push({ ...truth, updatedTs: now })
          // Only somebody who has waited long enough can say that an order never arrived.
          if (!truth && status === "unknown" && chance(0.3))
            late.push(orderWith({ clientId, status: "rejected" }))
        }
        const heard = late.filter(() => chance(0.3))
        saved = { ...saved, ledger: heard.reduce(noteOrder, saved.ledger) }
        if (chance(0.1)) restart()

        const open = openOrders(saved.ledger).map(({ clientId }) => clientId)
        for (const [id, { status }] of orders)
          if (status === "resting") expect(open).toContain(id)
        if (open.length > 0) continue

        const step = stepWith(saved.sent, [wants()])
        const [command] = commandsOf("run", step, now)
        if (command?.kind !== "place") throw new Error("There is no order.")
        if (chance(0.1)) continue // A crash before anything was saved.
        const ledger = startOrder(saved.ledger, command, now)
        if (!ledger) throw new Error("The id was used before.")
        saved = { sent: step.state.sent, ledger }
        if (chance(0.1)) {
          // A crash after saving. Nobody knows whether the order went out.
          restart()
          expect(startOrder(saved.ledger, command, now)).toBeNull()
          continue
        }
        const answer =
          line.send(command.request) ??
          orderWith({ ...command.request, status: "unknown" })
        saved = { ...saved, ledger: noteOrder(saved.ledger, answer) }
      }

      expect(received.length).toBeGreaterThan(0)
      expect(new Set(received).size).toBe(received.length)
      // Once every answer is in, both sides agree.
      const ledger = [...orders.values()].reduce(noteOrder, saved.ledger)
      for (const [id, { status, filledQty }] of orders)
        expect(ledger[id]?.order).toMatchObject({ status, filledQty })
    }
  })
})
