import type { Fill, LiveEvent, Order, OrderRequest } from "@ktrader/core"
import { CONTRACT, DOLLAR } from "@ktrader/core"
import { openAccount } from "@ktrader/core/risk/account"
import { market, OPEN } from "@ktrader/core/sim/testing"
import { describe, expect, it } from "vitest"

import { createPaperGateway, PAPER_DELAY_MS } from "./paper-gateway"

const TICKER = "TEST-1"
const START = OPEN + 60_000
type Levels = [cents: number, contracts: number][]

const bookAt = (ts: number, bids: Levels, asks: Levels): LiveEvent => ({
  type: "book",
  book: {
    ticker: TICKER,
    ts,
    bids: bids.map(([cents, n]) => ({ price: cents * 100, qty: n * CONTRACT })),
    asks: asks.map(([cents, n]) => ({ price: cents * 100, qty: n * CONTRACT })),
  },
})

const request = (changes: Partial<OrderRequest> = {}): OrderRequest => ({
  clientId: "one",
  ticker: TICKER,
  book: "bid",
  price: 5_500,
  qty: 3 * CONTRACT,
  tif: "gtc",
  postOnly: false,
  reduceOnly: false,
  expiresTs: START + 3_000,
  reason: "A test.",
  ...changes,
})

async function open(bids: Levels = [[48, 100]], asks: Levels = [[50, 100]]) {
  const gateway = createPaperGateway({
    account: openAccount(100 * DOLLAR),
    id: "p1",
    now: START,
  })
  const fills: Fill[] = []
  const orders: Order[] = []
  gateway.onFill((fill) => fills.push(fill))
  gateway.onOrder((order) => orders.push(order))
  await gateway.start()
  gateway.hear({ type: "markets", markets: [market()] }, START)
  gateway.hear(bookAt(START, bids, asks), START)
  return { gateway, fills, orders }
}

/** Each fill as [cents, contracts]. */
const deals = (fills: readonly Fill[]) =>
  fills.map(({ price, qty }) => [price / 100, qty / CONTRACT])

describe("a paper fill", () => {
  it("is at the prices on offer, level by level, and never better", async () => {
    // One contract is offered at 50, one at 52 and a hundred at 60. The order pays up to 55.
    const { gateway, fills } = await open(
      [[48, 100]],
      [
        [50, 1],
        [52, 1],
        [60, 100],
      ]
    )
    const answer = gateway.place(request())
    gateway.advance(START + PAPER_DELAY_MS)
    const order = await answer
    // Not three at 50, and nothing of what costs more than the limit.
    expect(deals(fills)).toEqual([
      [50, 1],
      [52, 1],
    ])
    expect(order).toMatchObject({ status: "resting", filledQty: 2 * CONTRACT })
    expect(fills.every(({ maker, fee }) => !maker && fee > 0)).toBe(true)
    // A buyer never pays less than the lowest price on offer, and the fee comes on top.
    const cash = await gateway.balance()
    const fees = fills.reduce((sum, { fee }) => sum + fee, 0)
    expect(cash).toBe(100 * DOLLAR - (5_000 + 5_200) * CONTRACT - fees)
  })

  it("does not come from a price that only stands in the book", async () => {
    // A bid at 49 waits. The offer comes down to 50, but nobody sells to us.
    const { gateway, fills } = await open()
    const answer = gateway.place(request({ price: 4_900, postOnly: true }))
    gateway.advance(START + PAPER_DELAY_MS)
    expect(await answer).toMatchObject({ status: "resting", filledQty: 0 })
    gateway.hear(bookAt(START + 1_000, [[48, 100]], [[50, 100]]), START + 1_000)
    gateway.advance(START + 2_000)
    expect(fills).toEqual([])
    // Somebody sells at our price. It fills there, not lower.
    gateway.hear(
      {
        type: "prints",
        prints: [
          {
            id: "t1",
            ticker: TICKER,
            ts: START + 2_000,
            price: 4_900,
            qty: CONTRACT,
            taker: "no",
            block: false,
          },
        ],
      },
      START + 2_000
    )
    expect(deals(fills)).toEqual([[49, 1]])
    expect(fills[0]).toMatchObject({ maker: true, fee: 0 })
  })

  it("does not come from the same contracts twice", async () => {
    const { gateway, fills } = await open([[48, 100]], [[50, 2]])
    void gateway.place(request({ clientId: "one", qty: 2 * CONTRACT }))
    gateway.advance(START + PAPER_DELAY_MS)
    void gateway.place(request({ clientId: "two", qty: 2 * CONTRACT }))
    gateway.advance(START + 2 * PAPER_DELAY_MS)
    expect(deals(fills)).toEqual([[50, 2]])
  })
})

describe("the paper gateway", () => {
  it("is paid for a result that the stream did not show, one time", async () => {
    const { gateway, fills } = await open()
    void gateway.place(request())
    gateway.advance(START + PAPER_DELAY_MS)
    expect(deals(fills)).toEqual([[50, 3]])
    const paid = await gateway.balance()

    gateway.settle(TICKER, "yes", START + 1_000)
    expect(await gateway.balance()).toBe(paid + 3 * DOLLAR)
    expect(await gateway.positions()).toEqual([])
    gateway.settle(TICKER, "yes", START + 2_000)
    expect(await gateway.balance()).toBe(paid + 3 * DOLLAR)
  })

  it("names its fills and orders after its own process", async () => {
    const { gateway, fills, orders } = await open()
    void gateway.place(request())
    gateway.advance(START + PAPER_DELAY_MS)
    expect(fills[0]?.id.startsWith("p1-")).toBe(true)
    expect(fills[0]?.orderId.startsWith("p1-")).toBe(true)
    expect(orders.at(-1)?.orderId?.startsWith("p1-")).toBe(true)

    const other = createPaperGateway({
      account: openAccount(100 * DOLLAR),
      id: "p2",
      now: START,
    })
    const theirs: Fill[] = []
    other.onFill((fill) => theirs.push(fill))
    await other.start()
    other.hear({ type: "markets", markets: [market()] }, START)
    other.hear(bookAt(START, [[48, 100]], [[50, 100]]), START)
    void other.place(request())
    other.advance(START + PAPER_DELAY_MS)
    expect(theirs).toHaveLength(fills.length)
    const ids = [...fills, ...theirs].map(({ id }) => id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it("sends an id once, however often it is asked", async () => {
    const { gateway, fills } = await open()
    const first = gateway.place(request())
    const again = gateway.place(request())
    gateway.advance(START + PAPER_DELAY_MS)
    expect(await first).toMatchObject({ status: "filled" })
    expect(await again).toMatchObject({ status: "filled" })
    expect(await gateway.place(request())).toMatchObject({ status: "filled" })
    gateway.advance(START + 2 * PAPER_DELAY_MS)
    expect(deals(fills)).toEqual([[50, 3]])
  })

  it("places nothing before it is started and nothing after it is stopped", async () => {
    const gateway = createPaperGateway({
      account: openAccount(100 * DOLLAR),
      id: "p1",
      now: START,
    })
    gateway.hear({ type: "markets", markets: [market()] }, START)
    gateway.hear(bookAt(START, [[48, 100]], [[50, 100]]), START)
    expect(gateway.problem).toBe("The gateway is not running.")
    expect(await gateway.place(request())).toMatchObject({
      status: "rejected",
      error: "The gateway is not running.",
    })
    expect(gateway.reachOf?.("one")).toBe("kept")
    await gateway.start()
    expect(gateway.problem).toBe(null)
    gateway.stop()
    expect(await gateway.place(request({ clientId: "two" }))).toMatchObject({
      status: "rejected",
    })
    gateway.advance(START + 1_000)
    expect(await gateway.positions()).toEqual([])
  })

  it("takes waiting orders off at a halt and opens nothing until it is resumed", async () => {
    const { gateway, fills } = await open()
    void gateway.place(
      request({ clientId: "waits", price: 4_900, postOnly: true })
    )
    void gateway.place(request({ clientId: "held", qty: CONTRACT }))
    gateway.advance(START + PAPER_DELAY_MS)
    expect(await gateway.openOrders()).toHaveLength(1)

    await gateway.halt()
    gateway.advance(START + 2 * PAPER_DELAY_MS)
    expect(await gateway.openOrders()).toEqual([])
    expect(gateway.problem).toBe("Trading was stopped.")
    expect(await gateway.place(request({ clientId: "more" }))).toMatchObject({
      status: "rejected",
      error: "Trading was stopped.",
    })
    // What is held can still be sold.
    const before = fills.length
    const close = gateway.place(
      request({
        clientId: "close",
        book: "ask",
        price: 4_300,
        qty: CONTRACT,
        tif: "ioc",
        reduceOnly: true,
        expiresTs: null,
      })
    )
    gateway.advance(START + 3 * PAPER_DELAY_MS)
    expect(await close).toMatchObject({ status: "filled" })
    expect(deals(fills.slice(before))).toEqual([[48, 1]])

    await gateway.resume()
    expect(gateway.problem).toBe(null)
  })

  it("ends the orders of a process that is gone, and keeps what they had filled", async () => {
    const gateway = createPaperGateway({
      account: openAccount(100 * DOLLAR),
      id: "p2",
      now: START,
    })
    const resting: Order = {
      ...request({ price: 4_900, postOnly: true }),
      orderId: "p1-1",
      status: "resting",
      filledQty: CONTRACT,
      avgPrice: 4_900,
      fees: 0,
      createdTs: START - 10_000,
      updatedTs: START - 5_000,
      error: null,
    }
    const done: Order = { ...resting, clientId: "done", status: "filled" }
    const answers = await gateway.start([resting, done])
    expect(answers).toMatchObject([
      {
        clientId: "one",
        status: "canceled",
        filledQty: CONTRACT,
        error: "It ended with the process that had placed it.",
      },
      { clientId: "done", status: "filled" },
    ])
    expect(await gateway.openOrders()).toEqual([])
  })

  it("says so when no price has arrived for a while", async () => {
    const { gateway } = await open()
    gateway.advance(START + 14_000)
    expect(gateway.problem).toBe(null)
    gateway.advance(START + 20_000)
    const since = new Date(START).toISOString().slice(11, 19)
    const problem = `No prices have arrived since ${since} UTC.`
    expect(gateway.problem).toBe(problem)
    expect(gateway.quietSinceTs).toBe(START)
    // The words stay the same however long it lasts.
    gateway.advance(START + 80_000)
    expect(gateway.problem).toBe(problem)
    gateway.hear(
      bookAt(START + 81_000, [[48, 100]], [[50, 100]]),
      START + 81_000
    )
    expect(gateway.problem).toBe(null)
    expect(gateway.quietSinceTs).toBe(null)
  })

  it("goes on by a clock that was set back", async () => {
    const { gateway, orders } = await open()
    gateway.setBack(40_000)
    const now = START - 40_000
    // The time without a price is counted by the clock as it is now.
    gateway.advance(now + 14_000)
    expect(gateway.problem).toBe(null)
    gateway.advance(now + 16_000)
    expect(gateway.quietSinceTs).toBe(now)
    const placed = gateway.place(request({ expiresTs: now + 19_000 }))
    gateway.advance(now + 17_000)
    expect(await placed).toMatchObject({ status: "filled" })
    expect(orders.at(-1)).toMatchObject({ createdTs: now + 16_000 })
  })
})
