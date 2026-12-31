import { afterEach, describe, expect, it } from "vitest"

import { Portfolio } from "./portfolio"
import { KalshiRest } from "./rest"
import { authHeaders } from "./sign"
import { NOON, testClock } from "./testing/markets"
import { MockExchange } from "./testing/mock-exchange"

const MOVE = "POST /portfolio/intra_exchange_instance_transfer"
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
  const portfolio = new Portfolio(rest, 2, 0)
  return { clock, exchange, rest, portfolio, asked }
}

describe("cash that an order here cannot use", () => {
  it("is what our own subaccount has on Kalshi's other exchanges", async () => {
    const { clock, exchange, portfolio } = await setUp()
    const { floor } = exchange
    floor.open(100_000_000, 25_500_000)
    // Another subaccount has cash too. It is not ours.
    floor.openSubaccount(3, 7_000_000, 9_000_000)
    expect(await portfolio.cashSplit()).toEqual({
      here: 100_000_000,
      elsewhere: [{ shard: 0, cash: 25_500_000, changedTs: 0 }],
    })
    expect(await portfolio.balance()).toBe(100_000_000)
    const movedTs = clock.now()
    floor.transfer({ clientId: null, from: 0, to: 2, amount: 25_500_000 })
    const { here, elsewhere } = await portfolio.cashSplit()
    const [place] = elsewhere
    expect(here).toBe(125_500_000)
    expect(place).toMatchObject({ shard: 0, cash: 0 })
    // Kalshi says it in whole seconds.
    expect(Math.abs((place?.changedTs ?? 0) - movedTs)).toBeLessThan(1_000)
    expect(await portfolio.balance()).toBe(125_500_000)
  })
})

describe("bringing that cash here", () => {
  const move = { clientId: "one", from: 0, amount: 25_500_000 }

  it("moves it inside the account for event contracts, in hundredths of a cent", async () => {
    const { exchange, portfolio } = await setUp()
    exchange.floor.open(1_000_000, 25_500_000)
    expect(await portfolio.bring(move)).toBeNull()
    const { floor, requests } = exchange
    expect(requests.find(({ call }) => call === MOVE)?.body).toEqual({
      client_transfer_id: "one",
      source: "event_contract",
      destination: "event_contract",
      source_exchange_shard: 0,
      destination_exchange_shard: 2,
      amount: 255_000,
    })
    expect(floor.cash).toBe(26_500_000)
    expect(await portfolio.transfers()).toMatchObject([
      {
        clientId: "one",
        from: 0,
        to: 2,
        amount: 25_500_000,
        status: "complete",
      },
    ])
  })

  it("counts a name that Kalshi has had before as taken in, and moves nothing for it", async () => {
    const { exchange, portfolio } = await setUp()
    const { floor } = exchange
    floor.open(0, 60_000_000)
    exchange.trouble(MOVE, { kind: "answer lost" })
    await expect(portfolio.bring(move)).rejects.toThrow()
    expect(floor.cash).toBe(25_500_000)
    expect(await portfolio.bring(move)).toBeNull()
    expect(floor.cash).toBe(25_500_000)
  })

  it("says why Kalshi refuses, and what a key needs that may not move money", async () => {
    const { exchange, portfolio } = await setUp()
    exchange.floor.open(0, 1_000_000)
    expect(await portfolio.bring(move)).toMatch(/insufficient balance/)
    const refused = { kind: "refused", status: 403, code: "forbidden" } as const
    exchange.trouble(MOVE, refused)
    expect(await portfolio.bring(move)).toMatch(/"write::transfer"/)
    expect(exchange.floor.transfers).toEqual([])
  })

  it("throws when nobody knows whether Kalshi took it in", async () => {
    const { exchange, portfolio } = await setUp()
    exchange.trouble(MOVE, { kind: "refused", status: 500, code: "internal" })
    await expect(portfolio.bring(move)).rejects.toThrow("500")
  })

  it("asks for nothing in a numbered subaccount, or from the exchange that it is on", async () => {
    const { exchange, rest, portfolio } = await setUp()
    await expect(new Portfolio(rest, 2, 3).bring(move)).rejects.toThrow()
    await expect(portfolio.bring({ ...move, from: 2 })).rejects.toThrow()
    expect(exchange.requests.filter(({ call }) => call === MOVE)).toEqual([])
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
