import { CONTRACT, DOLLAR } from "@ktrader/core"
import { afterEach, describe, expect, it } from "vitest"

import {
  readAllCash,
  readCash,
  readFills,
  readFillsOn,
  readOrderNames,
  readPositions,
  readSettlements,
  settlementFrom,
} from "./account-record"
import { KalshiRest } from "./rest"
import { authHeaders } from "./sign"
import { NOON, windowSpec } from "./testing/markets"
import { MockExchange } from "./testing/mock-exchange"

const running: { stop: () => unknown }[] = []
afterEach(async () => {
  for (const item of running.splice(0).reverse()) await item.stop()
})

/** The stand-in exchange on this computer, with one market that somebody offers YES of at 40 cents. */
async function setUp() {
  const clock = { ts: NOON + 60_000 }
  const now = (): number => clock.ts
  const exchange = await MockExchange.start({ now })
  running.push(exchange)
  const { credentials, hosts, floor } = exchange
  const rest = new KalshiRest({
    hosts,
    sign: (method, path, ts) => authHeaders(credentials, method, path, ts),
    now,
    tries: 1,
  })
  const market = windowSpec(NOON)
  floor.addMarket(market)
  floor.open(100 * DOLLAR)
  floor.openSubaccount(3, 50 * DOLLAR)
  floor.setBook(market.ticker, {
    ask: [[4_000, 100 * CONTRACT]],
    bid: [[3_900, 100 * CONTRACT]],
  })
  const buy = (clientId: string, subaccount: number) =>
    floor.place({
      ...{ clientId, subaccount, ticker: market.ticker },
      ...{ book: "bid", price: 4_000, qty: 10 * CONTRACT, tif: "ioc" },
      ...{ postOnly: false, reduceOnly: false, expiresTs: null, groupId: null },
    })
  return { clock, exchange, floor, rest, market, buy }
}

describe("what the account at Kalshi did", () => {
  it("is read for one subaccount, from a moment on, and with nothing but GET", async () => {
    const { clock, exchange, floor, rest, market, buy } = await setUp()
    buy("early", 3)
    clock.ts += 60_000
    const fromTs = clock.ts
    const own = buy("run-1", 3)
    buy("somebody else's", 0)
    const range = { subaccount: 3, fromTs }
    const fills = await readFills(rest, range)
    expect(fills).toMatchObject([
      {
        orderId: own.orderId,
        ticker: market.ticker,
        book: "bid",
        price: 4_000,
        qty: 10 * CONTRACT,
        fee: own.fees.taker,
      },
    ])
    expect(await readOrderNames(rest, range)).toEqual([
      { orderId: own.orderId, clientId: "run-1" },
    ])
    expect(await readCash(rest, { subaccount: 3, shard: 2 })).toBe(
      50 * DOLLAR - 2 * (4 * DOLLAR + own.fees.taker)
    )

    expect(await readSettlements(rest, range)).toEqual([])
    clock.ts += 60_000
    floor.settle(market.ticker, "yes")
    expect(await readSettlements(rest, range)).toEqual([
      {
        ticker: market.ticker,
        ts: clock.ts,
        result: "yes",
        held: 20 * CONTRACT,
        paid: 20 * DOLLAR,
      },
    ])
    expect(
      await readSettlements(rest, { ...range, fromTs: clock.ts + 1_000 })
    ).toEqual([])
    expect(
      exchange.requests.filter(({ call }) => !call.startsWith("GET "))
    ).toEqual([])
  })
})

describe("all cash that the key may see", () => {
  it("is each subaccount on each exchange that it is on, or that of a locked key alone", async () => {
    const { exchange, floor, rest } = await setUp()
    floor.openSubaccount(5, 7 * DOLLAR, 3 * DOLLAR)
    const all = await readAllCash(rest)
    expect(new Set(all.map(({ subaccount }) => subaccount))).toEqual(
      new Set([0, 3, 5])
    )
    const own = [
      { subaccount: 5, shard: 2, cash: 7 * DOLLAR },
      { subaccount: 5, shard: 0, cash: 3 * DOLLAR },
    ]
    expect(all.filter(({ subaccount }) => subaccount === 5)).toEqual(
      expect.arrayContaining(own)
    )
    exchange.lockedTo = 5
    expect(await readAllCash(rest)).toHaveLength(own.length)
  })
})

describe("every fill on some markets", () => {
  it("is read however old it is, once, and for one subaccount", async () => {
    const { clock, exchange, rest, market, buy } = await setUp()
    const old = buy("run-1", 3)
    clock.ts += 60_000
    exchange.archivedBefore = clock.ts
    const recent = buy("run-2", 3)
    buy("somebody else's", 0)
    const range = { subaccount: 3 }
    const fills = await readFillsOn(rest, range, ["ANOTHER", market.ticker])
    expect(fills.map(({ orderId }) => orderId).sort()).toEqual(
      [old.orderId, recent.orderId].sort()
    )
    expect(await readFills(rest, { ...range, fromTs: 0 })).toHaveLength(1)
    const asked = exchange.requests.length
    expect(await readFillsOn(rest, range, [])).toEqual([])
    expect(exchange.requests).toHaveLength(asked)
  })
})

describe("what the account holds", () => {
  it("is at its cost, on markets that are still open, in one subaccount and on one exchange", async () => {
    const { clock, floor, rest, market, buy } = await setUp()
    buy("run-1", 3)
    const place = { subaccount: 3, shard: market.shard }
    const { ticker } = market
    expect(await readPositions(rest, place)).toMatchObject([
      { ticker, qty: 10 * CONTRACT, cost: 4 * DOLLAR },
    ])
    expect(await readPositions(rest, { ...place, subaccount: 0 })).toEqual([])
    expect(
      await readPositions(rest, { ...place, shard: market.shard + 1 })
    ).toEqual([])
    clock.ts += 60_000
    floor.settle(ticker, "yes")
    expect(await readPositions(rest, place)).toEqual([])
  })
})

describe("one settlement", () => {
  const row = {
    ticker: "MARKET",
    market_result: "no",
    yes_count_fp: "0.00",
    no_count_fp: "2.50",
    revenue: 250,
    revenue_dollars: "2.500000",
    settled_time: "2026-12-29T17:00:00Z",
    value_dollars: "0.0000",
  }
  const settled = (over: Record<string, unknown>) =>
    settlementFrom({ ...row, ...over })

  it("counts contracts of NO below zero", () => {
    expect(settled({})).toEqual({
      ticker: "MARKET",
      ts: Date.UTC(2026, 11, 29, 17),
      result: "no",
      held: -250,
      paid: 2_500_000,
    })
  })

  it("goes by the older amount in cents when the exact one is missing, and says when there is neither", () => {
    expect(settled({ revenue_dollars: undefined }).paid).toBe(2_500_000)
    expect(
      settled({ revenue_dollars: null, revenue: undefined }).paid
    ).toBeNull()
  })

  it("has the value of a market that ended in between, or no result", () => {
    const scalar = { market_result: "scalar", value_dollars: "0.2500" }
    expect(settled(scalar).result).toBe(2_500)
    expect(settled({ ...scalar, value_dollars: null }).result).toBeNull()
  })

  it("does not count contracts of both sides against each other", () => {
    expect(settled({ yes_count_fp: "1.00" }).held).toBeNull()
  })
})
