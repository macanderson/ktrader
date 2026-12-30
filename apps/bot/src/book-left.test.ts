/** Two strategies of one bot on one market: the second is offered what the orders before it leave. */
import type { Book, BotControl, Order, Rule } from "@ktrader/core"
import { CONTRACT, DOLLAR } from "@ktrader/core"
import type { MarketView } from "@ktrader/core/engine"
import { describe, expect, it } from "vitest"

import { bookLeft } from "./book-left"
import { bench, market, ruleWith } from "./testing/bench"
import type { Bench } from "./testing/bench"

const T = "BTC15-1"
const spec = market({ ticker: T, seriesTicker: "BTC15" })

/** One side of a book: the price in cents and the contracts there, best price first. */
type Side = [cents: number, contracts: number][]

const levels = (side: Side): Book["bids"] =>
  side.map(([cents, contracts]) => ({
    price: cents * 100,
    qty: contracts * CONTRACT,
  }))

/** Shows the market with its whole book, and the quote that goes with it. */
function show(desk: Bench, bids: Side, asks: Side): void {
  const ts = desk.now
  const book: Book = { ticker: T, ts, bids: levels(bids), asks: levels(asks) }
  const [bid, ask] = [book.bids[0], book.asks[0]]
  desk.feed({
    type: "quotes",
    quotes: [
      {
        ticker: T,
        ts,
        bid: bid?.price ?? null,
        bidQty: bid?.qty ?? 0,
        ask: ask?.price ?? null,
        askQty: ask?.qty ?? 0,
        last: null,
      },
    ],
  })
  desk.feed({ type: "book", book })
}

/** Buys five contracts at once where the odds leave `minEdge` cents after the fee, and pays up to 10 cents more than the price that it saw. */
const buyer = (minEdge: number, changes: Partial<Rule> = {}): Rule =>
  ruleWith({
    entry: { kind: "edge", minEdge, odds: "model" },
    size: { kind: "contracts", contracts: 5 },
    order: { kind: "take", maxSlippage: 10 },
    ...changes,
  })

/** Two strategies on the same market, `x` served before `y`. */
const both = (x: Rule, y: Rule): Partial<BotControl> => ({
  plan: {
    kind: "set",
    legs: [
      { id: "x", rule: x, markets: [{ series: "BTC15", share: 1 }] },
      { id: "y", rule: y, markets: [{ series: "BTC15", share: 1 }] },
    ],
  },
})

type Trader = ReturnType<Bench["trader"]>

/** What was sent: the strategy, the side of the book, and the contracts. */
const sent = ({ state }: Trader): [string, string, number][] =>
  Object.values(state?.ledger ?? {}).map(({ order }) => [
    order.clientId.split("-")[1] ?? "",
    order.book,
    order.qty / CONTRACT,
  ])

/** Shows the same book at every look until something is sent, and for no look longer. */
async function untilSent(
  desk: Bench,
  trader: Trader,
  bids: Side,
  asks: Side
): Promise<void> {
  const before = sent(trader).length
  for (let look = 0; look < 20 && sent(trader).length === before; look++) {
    show(desk, bids, asks)
    await desk.run(500)
  }
}

describe("two strategies that buy in the same look", () => {
  it("buy what is on offer once, and pay no price where they see no edge", async () => {
    const desk = bench()
    const trader = desk.trader("a")
    desk.list(spec)
    // At 62 cents the fee is 1.65, so odds of 65% leave 1.35. At 63 they leave 0.37, which is too little.
    desk.setOdds(T, 0.65)
    const rule = buyer(1)
    await desk.arm(rule, both(rule, rule))
    const asks: Side = [[62, 5], [63, 100]] // prettier-ignore
    await untilSent(desk, trader, [[60, 5]], asks)
    expect(sent(trader)).toEqual([["x", "bid", 5]])
    // On paper the real book goes on showing what x bought. The five are gone all the same.
    for (let look = 0; look < 6; look++) {
      show(desk, [[60, 5]], asks)
      await desk.run(500)
    }
    expect(sent(trader)).toHaveLength(1)
    // Five contracts at 62 cents.
    expect(trader.state?.account.positions[T]).toMatchObject({
      qty: 5 * CONTRACT,
      cost: 3.1 * DOLLAR,
    })
  })

  it("share what is on offer up to the last price with their edge", async () => {
    const desk = bench()
    const trader = desk.trader("a")
    desk.list(spec)
    // Odds of 67% leave 1.39 at 64 cents and 0.41 at 65, so 70 cents are too much.
    desk.setOdds(T, 0.67)
    const rule = buyer(1)
    await desk.arm(rule, both(rule, rule))
    const asks: Side = [[62, 5], [63, 3], [70, 100]] // prettier-ignore
    await untilSent(desk, trader, [[60, 5]], asks)
    expect(sent(trader)).toEqual([
      ["x", "bid", 5],
      ["y", "bid", 3],
    ])
    for (let look = 0; look < 4; look++) {
      show(desk, [[60, 5]], asks)
      await desk.run(500)
    }
    // 5 x $0.62 and 3 x $0.63.
    expect(trader.state?.account.positions[T]).toMatchObject({
      qty: 8 * CONTRACT,
      cost: 4.99 * DOLLAR,
    })
  })
})

describe("a strategy that wants to buy", () => {
  it("leaves out what an order of an earlier look will take when it arrives", async () => {
    const desk = bench()
    const trader = desk.trader("a")
    desk.list(spec)
    desk.setOdds(T, 0.65)
    const rule = buyer(1)
    await desk.arm(rule, both(rule, buyer(2)))
    const asks: Side = [[62, 8], [63, 100]] // prettier-ignore
    // The bot has to be up before its gateway can be told to keep an order on its way.
    show(desk, [], [])
    await desk.run(1_000)
    const [gateway] = desk.gateways
    if (!gateway) throw new Error("There is no gateway.")
    gateway.place = () => new Promise(() => undefined)
    // 1.35 cents of edge are enough for x, and too little for y.
    await untilSent(desk, trader, [[60, 5]], asks)
    expect(sent(trader)).toEqual([["x", "bid", 5]])
    // Odds of 66% leave 2.35 at 62 cents and 1.37 at 63: now y buys too, and not above 62.
    desk.setOdds(T, 0.66)
    await untilSent(desk, trader, [[60, 5]], asks)
    expect(sent(trader)).toEqual([
      ["x", "bid", 5],
      ["y", "bid", 3],
    ])
  })

  it("leaves out what another one sells in the same look", async () => {
    const desk = bench()
    const trader = desk.trader("a")
    desk.list(spec)
    desk.setOdds(T, 0.65)
    const seller = buyer(1, { exit: { ...buyer(1).exit, stop: 2 } })
    await desk.arm(seller, both(seller, buyer(2)))
    await untilSent(desk, trader, [[61, 5]], [[62, 100]])
    for (let look = 0; look < 4; look++) {
      show(desk, [[61, 5]], [[62, 100]])
      await desk.run(500)
    }
    expect(sent(trader)).toEqual([["x", "bid", 5]])
    // The bid falls two cents below what x paid, so x sells. A NO contract costs 40 cents and a fee of 1.68 where YES is
    // bid at 60, and odds of 44% for NO leave 2.32 there. At 59 they leave 1.31, too little for y. Both take the bids.
    desk.setOdds(T, 0.56)
    await untilSent(desk, trader, [[60, 8], [59, 100]], [[62, 100]]) // prettier-ignore
    expect(sent(trader).slice(1)).toEqual([
      ["x", "ask", 5],
      ["y", "ask", 3],
    ])
  })
})

describe("what orders leave of a book", () => {
  const book: Book = {
    ticker: T,
    ts: 7,
    bids: levels([[60, 4], [59, 9]]), // prettier-ignore
    asks: levels([[62, 5], [63, 3], [70, 100]]), // prettier-ignore
  }
  const view = {
    spec,
    ts: 9,
    bid: 6_000,
    bidQty: 4 * CONTRACT,
    ask: 6_200,
    askQty: 5 * CONTRACT,
  } as MarketView
  const order = (changes: Partial<Order>): Order => ({
    clientId: "r1-x-BTC15-1-0",
    ticker: T,
    book: "bid",
    price: 7_200,
    qty: 6 * CONTRACT,
    tif: "gtc",
    postOnly: false,
    reduceOnly: false,
    expiresTs: null,
    reason: "test",
    orderId: null,
    status: "pending",
    filledQty: 0,
    avgPrice: null,
    fees: 0,
    createdTs: 8,
    updatedTs: 8,
    error: null,
    ...changes,
  })

  it("takes from the best price on, and keeps a price that is used up with nothing in it", () => {
    expect(bookLeft(view, book, [order({})])).toEqual({
      ...book,
      asks: levels([[62, 0], [63, 2], [70, 100]]), // prettier-ignore
    })
  })

  it("takes nothing beyond the limit of an order", () => {
    const ten = order({ price: 6_200, qty: 10 * CONTRACT })
    expect(bookLeft(view, book, [ten])?.asks).toEqual(
      levels([[62, 0], [63, 3], [70, 100]]) // prettier-ignore
    )
  })

  it("takes the orders one after the other, each from its own side", () => {
    const orders = [
      order({ qty: 2 * CONTRACT }),
      order({ book: "ask", price: 5_900, qty: 5 * CONTRACT }),
      order({ qty: 4 * CONTRACT }),
    ]
    expect(bookLeft(view, book, orders)).toEqual({
      ...book,
      bids: levels([[60, 0], [59, 8]]), // prettier-ignore
      asks: levels([[62, 0], [63, 2], [70, 100]]), // prettier-ignore
    })
  })

  it("takes only what an order has not bought yet", () => {
    const half = order({ filledQty: 4 * CONTRACT })
    expect(bookLeft(view, book, [half])?.asks[0]?.qty).toBe(3 * CONTRACT)
  })

  it("leaves the book alone for an order that waits, one that the exchange has answered, and one on another market", () => {
    const none = [
      order({ postOnly: true }),
      order({ status: "resting" }),
      order({ status: "unknown" }),
      order({ ticker: "ETH15-1" }),
    ]
    expect(bookLeft(view, book, none)).toBe(book)
    expect(bookLeft(view, null, none)).toBe(null)
  })

  it("goes by the price and the size of the quote where the book has another best price, or is not there", () => {
    const two = order({ qty: 2 * CONTRACT })
    const quoted = [{ price: 6_100, qty: 1 * CONTRACT }]
    const moved = { ...view, ask: 6_100, askQty: 3 * CONTRACT }
    expect(bookLeft(moved, book, [two])?.asks).toEqual(quoted)
    expect(bookLeft(moved, null, [two])?.asks).toEqual(quoted)
    // A quote that does not say how many: nothing is known, so nothing is left out.
    expect(bookLeft({ ...moved, askQty: 0 }, null, [two])?.asks).toEqual([])
  })
})
