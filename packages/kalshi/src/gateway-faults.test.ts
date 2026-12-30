/** Long random runs with everything going wrong at once. In the end our view has to equal the exchange's. */
import type { Fill, Order, OrderRequest } from "@ktrader/core"
import { describe, expect, it, vi } from "vitest"

import { KalshiGateway } from "./gateway"
import { NOON, testClock, windowSpec } from "./testing/markets"
import { MockExchange } from "./testing/mock-exchange"
import type { Trouble } from "./testing/mock-exchange"

const A = windowSpec(NOON)
const B = windowSpec(NOON, {
  ticker: "KXBTCD-27JAN0513-T60000",
  eventTicker: "KXBTCD-27JAN0513",
  seriesTicker: "KXBTCD",
  closeTs: NOON + 3_600_000,
})
const TICKERS = [A.ticker, B.ticker]
const CREATE = "POST /portfolio/events/orders"

const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Always the same numbers for the same seed, so that a failure can be repeated. */
function randomness(seed: number) {
  let state = seed
  const next = (): number => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
  }
  const below = (n: number): number => Math.floor(next() * n)
  const pick = <T>(items: readonly T[]): T | undefined =>
    items[below(items.length)]
  return { below, pick, chance: (p: number): boolean => next() < p }
}

async function run(seed: number) {
  const { below, pick, chance } = randomness(seed)
  const clock = testClock(NOON + 60_000)
  const exchange = await MockExchange.start({ now: clock.now })
  const { floor } = exchange
  const offer = (ticker: string): void => {
    floor.setBook(ticker, {
      bid: [
        [4_500, below(4) * 100],
        [4_400, 100_000],
      ],
      ask: [
        [4_700, below(5) * 100],
        [4_800, 100_000],
      ],
    })
  }
  for (const spec of [A, B]) {
    floor.addMarket(spec)
    offer(spec.ticker)
  }
  const gateway = new KalshiGateway({
    mode: "demo",
    credentials: exchange.credentials,
    hosts: exchange.hosts,
    shard: A.shard,
    groupLimit: 100_000,
    now: clock.now,
    timing: {
      silenceMs: 1e9,
      retryMs: 10,
      longestRetryMs: 40,
      spacingMs: 5,
      tickMs: 5,
      answerMs: 2_000,
      graceMs: 60,
      unclearMs: 20,
      routineMs: 100,
      stopMs: 20_000,
      // This clock runs far ahead of the pause before a repeated request, so waiting long means nothing here.
      hopelessMs: 1e9,
    },
  })
  const fills: Fill[] = []
  const latest = new Map<string, Order>()
  const halts: string[] = []
  gateway.onHalt((why) => halts.push(why))
  gateway.onFill((fill) => fills.push(fill))
  gateway.onOrder((order) => {
    latest.set(order.clientId, order)
    const passedOn = fills
      .filter(({ clientId }) => clientId === order.clientId)
      .reduce((sum, { qty }) => sum + qty, 0)
    expect(order.filledQty, "fills before the order").toBe(passedOn)
  })
  await gateway.start()

  const requests: OrderRequest[] = []
  const place = async (ticker: string): Promise<void> => {
    const isExit = chance(0.2)
    const isMaker = !isExit && chance(0.6)
    const request: OrderRequest = {
      clientId: `order-${requests.length}`,
      ticker,
      book: isExit ? "ask" : "bid",
      price: isExit ? 4_400 : isMaker ? 4_500 : 4_800,
      qty: (1 + below(9)) * 50,
      tif: isExit ? "ioc" : "gtc",
      postOnly: isMaker,
      reduceOnly: isExit,
      expiresTs: isExit
        ? null
        : Math.floor(clock.now() / 1_000 + 3 + below(8)) * 1_000,
      reason: "test",
    }
    requests.push(request)
    const order = await gateway.place(request)
    expect(order.status).not.toBe("pending")
    // What others trade in the meantime can have filled it already.
    if (order.status !== "unknown")
      expect(latest.has(order.clientId)).toBe(true)
  }
  const troubles = (): Trouble =>
    pick<Trouble>([
      { kind: "request lost" },
      { kind: "answer lost" },
      { kind: "answer lost" },
      { kind: "request late", ms: below(200) },
      { kind: "request slow", ms: below(80) },
      { kind: "answer late", ms: below(40) },
      { kind: "refused", status: 503, code: "service_unavailable" },
    ]) ?? { kind: "answer lost" }

  const stopAndGoOn = async (): Promise<void> => {
    await gateway.halt()
    expect(floor.resting().filter(({ groupId }) => groupId)).toEqual([])
    // A fault can hit this too. Then trading stays stopped until it works.
    await vi.waitFor(() => gateway.resume(), { interval: 1, timeout: 3_000 })
  }
  /** Whether an order for this market would be sent, so that a fault meets one. */
  const isFree = (ticker: string): boolean =>
    gateway.problem === null &&
    ![...latest.values()].some(
      (order) => order.ticker === ticker && order.status === "unknown"
    )

  const waiting: Promise<unknown>[] = []
  for (let step = 0; step < 200; step++) {
    const ticker = pick(TICKERS) ?? A.ticker
    const resting = [...latest.values()].filter(
      ({ status }) => status === "resting"
    )
    const order = pick(resting)
    const dice = below(100)
    if (dice < 40) {
      if (chance(0.3) && isFree(ticker)) exchange.trouble(CREATE, troubles())
      waiting.push(place(ticker))
    } else if (dice < 55) floor.trade(ticker, "no", 4_500, (1 + below(12)) * 50)
    else if (dice < 60) exchange.skip(pick(["fill", "user_orders"]) ?? "fill")
    else if (dice < 66 && order) {
      if (chance(0.4)) exchange.trouble("DELETE", troubles())
      waiting.push(gateway.cancel(order).catch(() => undefined))
    } else if (dice < 74 && order) {
      if (chance(0.2)) exchange.trouble(CREATE, troubles())
      const until = Math.floor(clock.now() / 1_000 + 10) * 1_000
      waiting.push(gateway.renew(order, until))
    } else if (dice < 76) exchange.disconnect()
    else if (dice < 78) exchange.trouble("GET /portfolio/", troubles())
    else if (dice < 80) await stopAndGoOn()
    else if (dice < 85) offer(ticker)
    else clock.jump(below(6_000))
    await later(below(10))
  }
  await Promise.all(waiting)

  // From here on nothing new goes wrong, and every order comes to its end.
  await vi.waitFor(
    () => {
      clock.jump(500)
      const open = [...latest.values()].filter(({ status }) =>
        ["unknown", "resting", "pending"].includes(status)
      )
      expect(open).toEqual([])
      expect(gateway.problem).toBeNull()
    },
    { interval: 10, timeout: 8_000 }
  )
  gateway.stop()
  await exchange.stop()
  return { exchange, fills, latest, halts, requests, gateway }
}

describe("with everything going wrong", () => {
  it.concurrent.each([1, 2, 3, 4, 5, 6])(
    "our view equals the exchange's, run %i",
    async (seed) => {
      const { exchange, fills, latest, halts, requests } = await run(seed)
      const { floor } = exchange
      const { orders, fills: theirs, positions } = floor.account(0)

      // No order was sent twice.
      const sent = exchange.requests
        .filter(({ call }) => call === CREATE)
        .map(({ body }) => body?.client_order_id)
      expect(new Set(sent).size).toBe(sent.length)

      // Every fill arrived once, as it happened.
      const key = ({ id }: { id: string }) => id
      expect(fills.map(key).sort()).toEqual(theirs.map(key).sort())
      for (const { id, order, price, qty, fee } of theirs)
        expect(fills.find((fill) => fill.id === id)).toMatchObject({
          clientId: order.clientId,
          orderId: order.orderId,
          price,
          qty,
          fee,
        })

      // Every order ended as it did there, and those that never got there were turned down.
      expect(latest.size).toBe(requests.length)
      for (const { clientId, qty } of requests) {
        const there = orders.find((order) => order.clientId === clientId)
        const here = latest.get(clientId)
        if (!there) expect(here?.status).toBe("rejected")
        else if (here?.status !== "rejected" || there.filled > 0)
          expect(here).toMatchObject({
            orderId: there.orderId,
            status: there.filled === qty ? "filled" : "canceled",
            filledQty: there.filled,
          })
      }
      for (const ticker of TICKERS) {
        const held = fills
          .filter((fill) => fill.ticker === ticker)
          .reduce(
            (sum, { book, qty }) => sum + (book === "bid" ? qty : -qty),
            0
          )
        const position = positions.find((row) => row.ticker === ticker)
        expect(position?.qty ?? 0).toBe(held)
      }
      expect(halts).toEqual([])
    },
    30_000
  )
})
