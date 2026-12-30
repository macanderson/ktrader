/** What the gateway does when its own clock was wrong and is put right. */
import type { Order, OrderRequest } from "@ktrader/core"
import { afterEach, expect, it, vi } from "vitest"

import { KalshiGateway } from "./gateway"
import { NOON, windowSpec } from "./testing/markets"
import { MockExchange } from "./testing/mock-exchange"

const market = windowSpec(NOON)
const ORDERS = "GET /portfolio/orders"

const running: { stop: () => unknown }[] = []
afterEach(async () => {
  for (const item of running.splice(0).reverse()) await item.stop()
})

it("looks an order without an answer up at once after its clock was set back", async () => {
  /** Kalshi's time. Only this test moves it on, so a slow machine changes nothing. */
  let kalshiTs = NOON + 60_000
  let aheadMs = 4_000
  const now = (): number => kalshiTs + aheadMs
  const exchange = await MockExchange.start({ now: () => kalshiTs })
  running.push(exchange)
  exchange.floor.addMarket(market)
  const gateway = new KalshiGateway({
    mode: "demo",
    credentials: exchange.credentials,
    hosts: exchange.hosts,
    shard: market.shard,
    now,
    timing: { silenceMs: 1e9, spacingMs: 1, tickMs: 5, unclearMs: 20 },
    ownGroups: new Set(),
  })
  running.push(gateway)
  /** Time passes until this holds, and no longer than up to `lastTs`. */
  const until = (check: () => void, lastTs = Infinity) =>
    vi.waitFor(
      () => {
        kalshiTs = Math.min(kalshiTs + 5, lastTs)
        check()
      },
      { interval: 5, timeout: 7_000 }
    )
  const orders: Order[] = []
  gateway.onOrder((order) => orders.push(order))
  let isStarted = false
  void gateway.start().then(() => (isStarted = true))
  await until(() => expect(isStarted).toBe(true))

  const request = (clientId: string): OrderRequest => ({
    clientId,
    ticker: market.ticker,
    book: "bid",
    price: 4_500,
    qty: 500,
    tif: "gtc",
    postOnly: true,
    reduceOnly: false,
    expiresTs: Math.floor(now() / 1_000) * 1_000 + 10_000,
    reason: "test",
  })
  const lost = request("order-1")
  exchange.trouble("POST /portfolio/events/orders", { kind: "request lost" })
  await gateway.place(lost)
  const status = () =>
    orders.findLast(({ clientId }) => clientId === lost.clientId)?.status
  // Ten seconds after its last possible moment it can no longer turn up.
  const endTs = (lost.expiresTs ?? 0) + 10_000
  kalshiTs = endTs - 1_000
  const lists = () => exchange.requests.filter(({ call }) => call === ORDERS)
  const before = lists().length
  await until(
    () => expect(lists().length).toBeGreaterThan(before + 1),
    endTs - 100
  )
  expect(status()).toBe("unknown")

  const oldTs = now()
  aheadMs = 0
  await until(() => expect(status()).toBe("rejected"))
  // Nothing waited for the old time to come round again.
  expect(now()).toBeLessThan(oldTs)
  expect(await gateway.place(request("order-2"))).toMatchObject({
    status: "resting",
    error: null,
  })
}, 30_000)
