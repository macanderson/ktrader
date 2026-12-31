import { afterEach, describe, expect, it } from "vitest"

import { Portfolio } from "./portfolio"
import { KalshiRest } from "./rest"
import { authHeaders } from "./sign"
import { NOON, testClock } from "./testing/markets"
import { MockExchange } from "./testing/mock-exchange"

const CREATE_GROUP = "POST /portfolio/order_groups/create"

const running: { stop: () => unknown }[] = []
afterEach(async () => {
  for (const item of running.splice(0).reverse()) await item.stop()
})

/** Our own account at the stand-in exchange on this computer. */
async function setUp() {
  const clock = testClock(NOON + 60_000)
  const exchange = await MockExchange.start({ now: clock.now })
  running.push(exchange)
  const { credentials, hosts } = exchange
  const rest = new KalshiRest({
    hosts,
    sign: (method, path, now) => authHeaders(credentials, method, path, now),
    now: clock.now,
    timeoutMs: 300,
    tries: 1,
  })
  const asked = (): number =>
    exchange.requests.filter(({ call }) => call === CREATE_GROUP).length
  return { exchange, portfolio: new Portfolio(rest, 2, 0), asked }
}

describe("cash that an order here cannot use", () => {
  it("is what our own subaccount has on Kalshi's other exchanges", async () => {
    const { exchange, portfolio } = await setUp()
    const { floor } = exchange
    floor.open(100_000_000, 25_500_000)
    // Another subaccount has cash too. It is not ours.
    floor.openSubaccount(3, 7_000_000, 9_000_000)
    expect(await portfolio.cashElsewhere()).toBe(25_500_000)
    expect(await portfolio.balance()).toBe(100_000_000)
    floor.transfer({ clientId: null, from: 0, to: 2, amount: 25_500_000 })
    expect(await portfolio.cashElsewhere()).toBe(0)
    expect(await portfolio.balance()).toBe(125_500_000)
  })
})

describe("making an order group", () => {
  it("asks again when the answer gets lost", async () => {
    const { exchange, portfolio, asked } = await setUp()
    exchange.trouble(CREATE_GROUP, { kind: "answer lost" })
    const id = await portfolio.createGroup(50)
    expect(asked()).toBe(2)
    // The one whose answer got lost is still there. It holds no order.
    expect(exchange.floor.groups.size).toBe(2)
    expect(exchange.floor.groups.has(id)).toBe(true)
  })

  it("does not ask again when Kalshi says no", async () => {
    const { exchange, portfolio } = await setUp()
    // Refused once only: a second request would be answered with a group.
    exchange.trouble(CREATE_GROUP, {
      kind: "refused",
      status: 400,
      code: "invalid_parameters",
    })
    await expect(portfolio.createGroup(50)).rejects.toThrow(
      "invalid parameters"
    )
    expect(exchange.floor.groups.size).toBe(0)
  })
})

describe("tripping an order group", () => {
  it("sends the JSON body that Kalshi asks of every PUT", async () => {
    const { exchange, portfolio } = await setUp()
    const id = await portfolio.createGroup(50)
    await portfolio.tripGroup(id)
    const sent = exchange.requests.find(({ call }) => call.startsWith("PUT "))
    expect(sent?.body).toEqual({})
    const [group] = await portfolio.groups()
    expect(group).toMatchObject({ id, isTripped: true })
  })
})
