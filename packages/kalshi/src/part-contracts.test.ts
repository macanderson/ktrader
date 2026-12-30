/**
 * Orders for a part of a contract, on their way to Kalshi and back: the request, the answer,
 * the fills and the position, and what the exchange still offers afterwards. The code counts
 * in hundredths of a contract, and Kalshi writes every count with two decimals.
 */
import type { Fill, Order, OrderRequest } from "@ktrader/core"
import { afterEach, describe, expect, it, vi } from "vitest"

import { KalshiGateway } from "./gateway"
import {
  fillReportFrom,
  newOrderBody,
  orderReportFrom,
  positionFrom,
  renewalBody,
  verdictOn,
} from "./order-wire"
import { KalshiRest } from "./rest"
import { authHeaders } from "./sign"
import { NOON, testClock, windowSpec } from "./testing/markets"
import { MockExchange } from "./testing/mock-exchange"
import { WireError } from "./wire"

const market = windowSpec(NOON)
const A = market.ticker
const CREATE = "POST /portfolio/events/orders"

/** Quick enough for tests. They move the clock ahead, which must not look like silence. */
const TIMING = {
  silenceMs: 1e9,
  retryMs: 10,
  longestRetryMs: 40,
  spacingMs: 5,
  tickMs: 5,
  answerMs: 3_000,
  graceMs: 150,
  unclearMs: 20,
  routineMs: 200,
  stopMs: 2_000,
}

const REQUEST: OrderRequest = {
  clientId: "one",
  ticker: A,
  book: "bid",
  price: 4_550,
  qty: 16,
  tif: "gtc",
  postOnly: true,
  reduceOnly: false,
  expiresTs: NOON + 70_000,
  reason: "test",
}

describe("the count of an order, on the wire", () => {
  const order = (qty: number): Order => ({
    ...REQUEST,
    qty,
    orderId: "k-1",
    status: "resting",
    filledQty: 0,
    avgPrice: null,
    fees: 0,
    createdTs: 0,
    updatedTs: 0,
    error: null,
  })
  const answer = (filled: string, waiting: string) =>
    verdictOn(
      {
        status: 201,
        code: null,
        body: {
          order_id: "k-1",
          client_order_id: "one",
          fill_count: filled,
          remaining_count: waiting,
          ts_ms: NOON,
        },
      },
      "one"
    )
  const listed = (filled: string, waiting: string) =>
    orderReportFrom({
      order_id: "k-1",
      client_order_id: "one",
      ticker: A,
      status: "resting",
      book_side: "bid",
      yes_price_dollars: "0.4550",
      fill_count_fp: filled,
      remaining_count_fp: waiting,
      taker_fees_dollars: "0.000000",
      maker_fees_dollars: "0.000000",
      created_time: "2027-01-05T17:00:00Z",
    })
  const filled = (count: unknown) =>
    fillReportFrom({
      trade_id: "f-1",
      order_id: "k-1",
      market_ticker: A,
      book_side: "bid",
      yes_price_dollars: "0.4550",
      count_fp: count,
      is_taker: false,
      fee_cost: "0.000000",
      ts_ms: NOON,
    })
  const position = (count: string) =>
    positionFrom({
      ticker: A,
      position_fp: count,
      market_exposure_dollars: "0.072800",
      realized_pnl_dollars: "0.000000",
      fees_paid_dollars: "0.000000",
    })

  it.each([
    [1, "0.01"],
    [16, "0.16"],
    [99, "0.99"],
    [100, "1.00"],
    [1_647, "16.47"],
    [1_000_001, "10000.01"],
  ])("goes out and comes back unharmed: %i hundredths are %s", (qty, text) => {
    const route = { shard: 2, subaccount: 0, groupId: null }
    expect(newOrderBody({ ...REQUEST, qty }, route)).toMatchObject({
      count: text,
    })
    expect(renewalBody(order(qty), NOON + 80_000, 2)).toMatchObject({
      count: text,
    })
    expect(answer("0.00", text)).toMatchObject({ filledQty: 0, isOpen: true })
    expect(answer(text, "0.00")).toMatchObject({
      filledQty: qty,
      isOpen: false,
    })
    expect(listed("0.00", text)).toMatchObject({ qty, filledQty: 0 })
    expect(listed(text, "0.00")).toMatchObject({ qty, filledQty: qty })
    expect(filled(text).qty).toBe(qty)
    expect(position(text).qty).toBe(qty)
    expect(position(`-${text}`).qty).toBe(-qty)
  })

  it("always has two decimals, the form that Kalshi writes itself", () => {
    const route = { shard: 2, subaccount: 0, groupId: null }
    for (let qty = 1; qty <= 1_000; qty++) {
      const { count } = newOrderBody({ ...REQUEST, qty }, route)
      expect(count).toMatch(/^\d+\.\d{2}$/)
      expect(filled(count).qty).toBe(qty)
    }
  })

  it("adds up when part of a part has filled", () => {
    expect(answer("0.15", "0.01")).toMatchObject({
      filledQty: 15,
      isOpen: true,
    })
    expect(listed("0.06", "0.10")).toMatchObject({ qty: 16, filledQty: 6 })
  })

  it("is not guessed at when it is finer than a hundredth", () => {
    expect(() => listed("0.165", "0.00")).toThrow(WireError)
    expect(() => filled("0.165")).toThrow(WireError)
    expect(() => filled(0.16)).toThrow(WireError)
    expect(() => position("0.165")).toThrow(WireError)
    // An order whose answer cannot be read may exist, so it is looked up.
    expect(answer("0.165", "0.00")).toMatchObject({ kind: "unknown" })
  })
})

describe("an order for a part of a contract, at the exchange", () => {
  const running: { stop: () => unknown }[] = []
  afterEach(async () => {
    for (const item of running.splice(0).reverse()) await item.stop()
  })
  const eventually = (check: () => void) =>
    vi.waitFor(check, { interval: 5, timeout: 3_000 })

  /** A gateway at an exchange that bids 45 cents and offers at 47, for three contracts each. */
  async function setUp() {
    const clock = testClock(NOON + 60_000)
    const exchange = await MockExchange.start({ now: clock.now })
    running.push(exchange)
    const { floor } = exchange
    floor.addMarket(market)
    floor.setBook(A, { bid: [[4_500, 300]], ask: [[4_700, 300]] })
    const gateway = new KalshiGateway({
      mode: "demo",
      credentials: exchange.credentials,
      hosts: exchange.hosts,
      shard: market.shard,
      now: clock.now,
      timing: TIMING,
    })
    running.push(gateway)
    const fills: Fill[] = []
    const orders: Order[] = []
    const halts: string[] = []
    gateway.onFill((fill) => fills.push(fill))
    gateway.onOrder((order) => orders.push(order))
    gateway.onHalt((why) => halts.push(why))
    await gateway.start()
    let made = 0
    const inSeconds = (seconds: number): number =>
      Math.floor(clock.now() / 1_000 + seconds) * 1_000
    /** Waits at 46 cents, a price of its own, so it is first in line. */
    const bid = (qty: number, change: Partial<OrderRequest> = {}) =>
      gateway.place({
        ...REQUEST,
        clientId: `order-${++made}`,
        price: 4_600,
        qty,
        expiresTs: inSeconds(10),
        ...change,
      })
    return {
      clock,
      exchange,
      floor,
      gateway,
      fills,
      halts,
      inSeconds,
      bid,
      /** Buys what is on offer, for up to 57 cents. */
      buy: (qty: number) => bid(qty, { price: 5_700, postOnly: false }),
      /** Sells what is held to whoever bids. */
      sell: (qty: number) =>
        bid(qty, {
          book: "ask",
          price: 4_400,
          tif: "ioc",
          postOnly: false,
          reduceOnly: true,
          expiresTs: null,
        }),
      latest: ({ clientId }: Order) =>
        orders.findLast((order) => order.clientId === clientId),
      /** The count in each request for a new order, as it was sent. */
      sent: () =>
        exchange.requests
          .filter(({ call }) => call === CREATE)
          .map(({ body }) => body?.count),
    }
  }

  it("fills 0.16 against an offer of 3, and leaves 2.84", async () => {
    const { floor, gateway, fills, buy, sent } = await setUp()
    const order = await buy(16)
    expect(sent()).toEqual(["0.16"])
    expect(order).toMatchObject({
      status: "filled",
      qty: 16,
      filledQty: 16,
      avgPrice: 4_700,
      // 7% of 0.47 x 0.53 x 0.16 contracts, rounded up to a millionth of a dollar.
      fees: 2_790,
    })
    expect(fills).toMatchObject([{ price: 4_700, qty: 16, fee: 2_790 }])
    expect(floor.levels(A, "ask")).toEqual([[4_700, 284]])
    expect(await gateway.positions()).toMatchObject([
      { ticker: A, qty: 16, cost: 16 * 4_700, fees: 2_790 },
    ])
    // Whoever wants three contracts now gets what is left.
    expect(await buy(300)).toMatchObject({ status: "resting", filledQty: 284 })
    expect(floor.levels(A, "ask")).toEqual([])
  })

  it("fills a hundredth of a contract, the smallest order there is", async () => {
    const { floor, buy, sent } = await setUp()
    expect(await buy(1)).toMatchObject({ status: "filled", filledQty: 1 })
    expect(sent()).toEqual(["0.01"])
    expect(floor.levels(A, "ask")).toEqual([[4_700, 299]])
  })

  it("waits, fills in part, and leaves the rest to a second order, to the hundredth", async () => {
    const { floor, gateway, fills, bid, buy, latest, sent } = await setUp()
    const first = await bid(16)
    expect(first).toMatchObject({ status: "resting", filledQty: 0 })
    expect(floor.levels(A, "bid")[0]).toEqual([4_600, 16])
    floor.trade(A, "no", 4_600, 5)
    await eventually(() => {
      expect(latest(first)).toMatchObject({ status: "resting", filledQty: 5 })
    })
    expect(floor.levels(A, "bid")[0]).toEqual([4_600, 11])
    await gateway.cancel(first)
    await eventually(() => {
      expect(latest(first)).toMatchObject({ status: "canceled", filledQty: 5 })
    })
    const second = await buy(16 - (latest(first)?.filledQty ?? 0))
    expect(second).toMatchObject({ status: "filled", filledQty: 11 })
    expect(sent()).toEqual(["0.16", "0.11"])
    await eventually(() => {
      expect(fills.map(({ price, qty }) => [price, qty])).toEqual([
        [4_600, 5],
        [4_700, 11],
      ])
    })
    expect(await gateway.positions()).toMatchObject([
      { qty: 16, cost: 5 * 4_600 + 11 * 4_700 },
    ])
  })

  it("is read from the lists when the socket says nothing", async () => {
    const { exchange, floor, fills, gateway, bid, latest } = await setUp()
    const order = await bid(16)
    exchange.muted.add("fill").add("user_orders")
    floor.trade(A, "no", 4_600, 7)
    await gateway.cancel(order)
    // The cancel gives up waiting for the lists after a moment, and they are read on.
    await eventually(() => {
      expect(latest(order)).toMatchObject({ status: "canceled", filledQty: 7 })
      expect(fills.map(({ qty }) => qty)).toEqual([7])
    })
  })

  it("is renewed at the size that it was sent with", async () => {
    const { clock, exchange, floor, gateway, bid, inSeconds } = await setUp()
    const order = await bid(16)
    clock.jump(3_000)
    const until = inSeconds(10)
    expect((await gateway.renew(order, until)).expiresTs).toBe(until)
    const renewal = exchange.requests.findLast(
      ({ body }) => body?.expiration_time === until / 1_000
    )
    expect(renewal?.body).toMatchObject({ count: "0.16" })
    expect(floor.resting(A)).toMatchObject([
      { orderId: order.orderId, qty: 16, filled: 0 },
    ])
  })

  it("is sold again as the part that it is", async () => {
    const { clock, floor, gateway, buy, sell } = await setUp()
    await buy(16)
    clock.jump(1_000)
    expect(await sell(6)).toMatchObject({ status: "filled", filledQty: 6 })
    expect(await gateway.positions()).toMatchObject([{ qty: 10 }])
    clock.jump(1_000)
    // It asks for more than is held, and closes what there is.
    expect(await sell(16)).toMatchObject({ status: "canceled", filledQty: 10 })
    expect(await gateway.positions()).toEqual([])
    expect(floor.levels(A, "bid")).toEqual([[4_500, 284]])
  })

  it("is like any refused order in a market that trades whole contracts only", async () => {
    const { exchange, gateway, halts, buy, sent } = await setUp()
    exchange.trouble(CREATE, {
      kind: "refused",
      status: 400,
      code: "invalid_order_size",
    })
    const refused = await buy(16)
    expect(refused).toMatchObject({
      status: "rejected",
      orderId: null,
      filledQty: 0,
      error:
        "This market does not take an order of this size. Some markets trade whole contracts only. Kalshi answered 400: invalid order size",
    })
    // Nothing stops, and the next order goes out as it is.
    expect(halts).toEqual([])
    expect(gateway.halted).toBeNull()
    expect(await buy(100)).toMatchObject({ status: "filled", filledQty: 100 })
    expect(sent()).toEqual(["1.00"])
  })

  /**
   * Kalshi's own words, at https://docs.kalshi.com/api-reference/orders/create-order-v2: a request
   * takes 0 to 2 decimals, an answer always has 2, and 0.01 contracts is the smallest step.
   */
  describe("written by somebody else than the gateway", () => {
    async function sender() {
      const { clock, exchange, floor, inSeconds } = await setUp()
      const { credentials, hosts } = exchange
      const rest = new KalshiRest({
        hosts,
        now: clock.now,
        sign: (method, path, now) =>
          authHeaders(credentials, method, path, now),
      })
      const route = { shard: 2, subaccount: 0, groupId: null }
      let made = 0
      const send = async (count: unknown) => {
        const request = {
          ...REQUEST,
          clientId: `by-hand-${++made}`,
          price: 4_600,
          expiresTs: inSeconds(10),
        }
        const body = { ...newOrderBody(request, route), count }
        const path = "/portfolio/events/orders"
        return rest.send({ method: "POST", path, body })
      }
      return { floor, send }
    }

    it.each([
      ["1", "1.00"],
      ["1.5", "1.50"],
      ["0.16", "0.16"],
      ["10.00", "10.00"],
    ])(
      "is taken by the stand-in as %s, and answered as %s",
      async (count, answered) => {
        const { floor, send } = await sender()
        const { status, body } = await send(count)
        expect(status).toBe(201)
        expect(body).toMatchObject({
          fill_count: "0.00",
          remaining_count: answered,
        })
        expect(floor.resting(A)).toMatchObject([
          { qty: Math.round(Number(answered) * 100), filled: 0 },
        ])
      }
    )

    it("is turned away by the stand-in when it is finer than a hundredth, nothing at all, or not text", async () => {
      const { floor, send } = await sender()
      for (const count of ["0.165", "0.00", "", 0.16, undefined])
        expect((await send(count)).status).toBe(400)
      expect(floor.resting(A)).toEqual([])
      // The same order with a count that can be read is taken, so it was the count.
      expect((await send("0.16")).status).toBe(201)
    })
  })

  it("is not sent when it is not a whole number of hundredths", async () => {
    const { buy, sent } = await setUp()
    for (const qty of [0, 0.5, 16.4, -16, NaN])
      expect(await buy(qty)).toMatchObject({
        status: "rejected",
        error: "The order has no valid size.",
      })
    expect(sent()).toEqual([])
  })
})
