import { describe, expect, it } from "vitest"

import type { Book, MarketSpec, Print, Side } from "../market"
import { PAPER_LIMITS } from "../money"
import type { BookSide, Fill, Order, OrderRequest } from "../orders"
import {
  feeOnFill,
  openAccount,
  recordFill,
  recordResult,
  STANDARD_FEES,
} from "../risk/account"
import { checkOrder } from "../risk/limits"
import type { LiveEvent } from "../stream"
import { createRandom } from "../testing/random"
import { DOLLAR } from "../units"
import { createPaperExchange } from "./paper-exchange"
import type { PaperEvent, PaperExchange } from "./paper-exchange"
import { judgeTurn } from "./rule-engine"
import { CLOSE, market, OPEN, requestWith, ruleWith, viewWith } from "./testing"

const DELAY = 100
const START = OPEN + 60_000

/** Best first, as [cents, contracts]. */
type Levels = readonly (readonly [cents: number, contracts: number])[]

const levels = (all: Levels) =>
  all.map(([cents, contracts]) => ({
    price: Math.round(cents * 100),
    qty: contracts * 100,
  }))

const bookAt = (ts: number, bids: Levels, asks: Levels): LiveEvent => ({
  type: "book",
  book: { ticker: "TEST-1", ts, bids: levels(bids), asks: levels(asks) },
})

let lastPrint = 0
const printAt = (
  ts: number,
  cents: number,
  contracts: number,
  taker: Side,
  changes: Partial<Print> = {}
): LiveEvent => ({
  type: "prints",
  prints: [
    {
      id: `print-${++lastPrint}`,
      ticker: "TEST-1",
      ts,
      price: cents * 100,
      qty: contracts * 100,
      taker,
      block: false,
      ...changes,
    },
  ],
})

/** An exchange with one open market, and a clock that only the test moves. */
function open({
  bids = [[48, 100]] as Levels,
  asks = [[50, 100]] as Levels,
  dollars = 100,
  specs = [market()],
} = {}) {
  const paper = createPaperExchange({
    account: openAccount(dollars * DOLLAR),
    delayMs: DELAY,
  })
  paper.push({ type: "markets", markets: specs }, START)
  paper.push(bookAt(START, bids, asks), START)
  return {
    paper,
    /** Sends an order for this many contracts and returns what came of it once it arrived. */
    order: ({
      contracts = 10,
      ...rest
    }: Partial<OrderRequest> & { contracts?: number }) => {
      paper.place(
        requestWith({
          qty: contracts * 100,
          expiresTs: CLOSE,
          postOnly: false,
          ...rest,
        }),
        START
      )
      return paper.advance(START + DELAY)
    },
  }
}

const fillsIn = (events: readonly PaperEvent[]): Fill[] =>
  events.flatMap((event) => (event.type === "fill" ? [event.fill] : []))
const ordersIn = (events: readonly PaperEvent[]): Order[] =>
  events.flatMap((event) => (event.type === "order" ? [event.order] : []))
/** Each fill as [cents, contracts]. */
const deals = (events: readonly PaperEvent[]) =>
  fillsIn(events).map(({ price, qty }) => [price / 100, qty / 100])
const held = (paper: PaperExchange) =>
  (paper.account().positions["TEST-1"]?.qty ?? 0) / 100

/** Every way to wait: at the best bid, right behind 100 contracts. */
const JOIN = { price: 4_800, postOnly: true }

describe("an order that trades at once", () => {
  it("takes what is on offer up to its limit, pays the fee and waits with the rest", () => {
    const { paper, order } = open({
      asks: [
        [49, 3],
        [50, 4],
        [51, 9],
      ],
    })
    const events = order({ price: 5_000 })
    expect(deals(events)).toEqual([
      [49, 3],
      [50, 4],
    ])
    // 7% of 0.49 × 0.51 × 3 = $0.052479 and of 0.5 × 0.5 × 4 = $0.07, with the balance rounded down.
    const fees = fillsIn(events).map(({ fee }) => fee)
    expect(fees).toEqual([52_500, 70_000])
    expect(paper.account().cash).toBe(
      100 * DOLLAR - 1_470_000 - 2_000_000 - 122_500
    )
    expect(ordersIn(events)).toMatchObject([
      {
        status: "resting",
        filledQty: 700,
        avgPrice: 34_700 / 7,
        fees: 122_500,
      },
    ])
    const [waiting] = paper.openOrders()
    expect(fillsIn(events).map(({ orderId }) => orderId)).toEqual([
      waiting?.orderId,
      waiting?.orderId,
    ])
  })

  it("buys NO from the bids in the same way", () => {
    const { paper, order } = open({
      bids: [
        [48, 3],
        [47, 4],
        [46, 9],
      ],
    })
    const events = order({ book: "ask", price: 4_700 })
    expect(deals(events)).toEqual([
      [48, 3],
      [47, 4],
    ])
    expect(paper.account().positions["TEST-1"]).toMatchObject({
      qty: -700,
      cost: 3 * 520_000 + 4 * 530_000,
    })
  })

  it("says what it left of a book that goes on showing it, for as long as the price is there", () => {
    const { paper, order } = open({ asks: [[49, 3], [50, 15]] }) // prettier-ignore
    const shown: Book = {
      ticker: "TEST-1",
      ts: START,
      bids: levels([[48, 20]]),
      asks: levels([[49, 3], [50, 15]]), // prettier-ignore
    }
    // Nothing was taken yet, on this market or on one that nobody listed.
    expect(paper.left(shown)).toBe(shown)
    const other = { ...shown, ticker: "TEST-2" }
    expect(paper.left(other)).toBe(other)
    // Ten contracts: three at 49 cents, and seven of the fifteen at 50.
    order({ price: 5_000 })
    expect(paper.left(shown)).toEqual({
      ...shown,
      asks: levels([[49, 0], [50, 8]]), // prettier-ignore
    })
    // A later picture with fewer contracts than were taken there has none for us.
    expect(paper.left({ ...shown, asks: levels([[50, 5]]) }).asks).toEqual(
      levels([[50, 0]])
    )
    // Both prices were gone, so what comes back is new.
    paper.push(bookAt(START + 500, [], [[51, 15]]), START + 500)
    paper.push(bookAt(START + 600, [], [[49, 3], [50, 15]]), START + 600) // prettier-ignore
    expect(paper.left(shown)).toBe(shown)
  })

  it("does not get the same contracts twice", () => {
    const { paper, order } = open({ asks: [[50, 15]] })
    expect(deals(order({}))).toEqual([[50, 10]])
    paper.place(
      requestWith({ clientId: "run-2", qty: 1_000, postOnly: false }),
      START + 200
    )
    expect(deals(paper.advance(START + 300))).toEqual([[50, 5]])
    // The book goes on showing them, because nobody else knows of our trade.
    expect(
      deals(paper.push(bookAt(START + 400, [], [[50, 15]]), START + 400))
    ).toEqual([])
    // Once the price was gone, what comes back is new.
    paper.push(bookAt(START + 500, [], [[51, 15]]), START + 500)
    expect(
      deals(paper.push(bookAt(START + 600, [], [[50, 15]]), START + 600))
    ).toEqual([[50, 5]])
  })

  it("meets the book as it is when it arrives", () => {
    const { paper } = open()
    paper.place(requestWith({ qty: 1_000, postOnly: false }), START)
    const early = paper.push(bookAt(START + 99, [], [[52, 100]]), START + 99)
    expect(early).toEqual([])
    const events = paper.advance(START + 100)
    expect(ordersIn(events)).toMatchObject([
      { status: "resting", filledQty: 0, updatedTs: START + 100 },
    ])
  })

  it("only closes what is held when it is meant to close", () => {
    const { paper, order } = open()
    order({ contracts: 4 })
    const close = { tif: "ioc", reduceOnly: true, expiresTs: null } as const
    paper.place(
      requestWith({
        ...close,
        clientId: "run-2",
        book: "ask",
        price: 4_000,
        qty: 1_000,
        postOnly: false,
      }),
      START + 200
    )
    const events = paper.advance(START + 300)
    expect(deals(events)).toEqual([[48, 4]])
    expect(ordersIn(events)).toMatchObject([
      { status: "canceled", error: null },
    ])
    expect(held(paper)).toBe(0)
    paper.place(
      requestWith({ ...close, clientId: "run-3", postOnly: false }),
      START + 400
    )
    expect(ordersIn(paper.advance(START + 500))).toMatchObject([
      { status: "rejected", error: "There is nothing for it to close." },
    ])
  })

  it("does not trade with our own orders", () => {
    const { paper, order } = open({
      asks: [
        [49, 3],
        [51, 9],
      ],
    })
    order({ ...JOIN, book: "ask", price: 5_000 })
    paper.place(
      requestWith({
        clientId: "run-2",
        price: 5_100,
        qty: 1_000,
        postOnly: false,
      }),
      START + 200
    )
    const events = paper.advance(START + 300)
    expect(deals(events)).toEqual([[49, 3]])
    expect(ordersIn(events)).toMatchObject([
      { status: "canceled", error: "An order of our own was in the way." },
    ])
  })

  it("is not in the way of another one at a price that does not meet it", () => {
    const { paper, order } = open()
    order({ ...JOIN, book: "ask", price: 5_000 })
    paper.place(
      requestWith({ clientId: "run-2", price: 4_900, postOnly: false }),
      START + 200
    )
    expect(ordersIn(paper.advance(START + 300))).toMatchObject([
      { status: "resting", error: null },
    ])
  })

  it("can use all of the cash, and what is held does not need to be paid twice", () => {
    // 200 contracts at 48¢ cost $96, their fee $3.49, and a cent is kept for rounding.
    const all = open({ dollars: 99.51 })
    expect(ordersIn(all.order({ ...JOIN, contracts: 200 }))).toMatchObject([
      { status: "resting" },
    ])
    const less = open({ dollars: 99.5 })
    expect(ordersIn(less.order({ ...JOIN, contracts: 200 }))).toMatchObject([
      { status: "rejected", error: "There is not enough cash." },
    ])

    // At twice the fee, which is $6.99 then, it is that much more.
    const specs = [market({ fees: { kind: "quadratic", multiplier: 2 } })]
    for (const [dollars, status] of [
      [103, "resting"],
      [102.99, "rejected"],
    ] as const)
      expect(
        ordersIn(open({ dollars, specs }).order({ ...JOIN, contracts: 200 }))
      ).toMatchObject([{ status }])

    // Ten contracts for $5.18 leave $14.82 of $20. Each further one takes 49.7¢ of it, fee included.
    for (const [contracts, status] of [
      [29, "resting"],
      [30, "rejected"],
    ] as const) {
      const { paper, order } = open({ dollars: 20 })
      expect(deals(order({ contracts: 10 }))).toEqual([[50, 10]])
      paper.place(
        requestWith({ ...JOIN, clientId: "run-2", qty: contracts * 100 }),
        START + 200
      )
      expect(ordersIn(paper.advance(START + 300))).toMatchObject([{ status }])
    }
  })
})

describe("an order for a part of a contract", () => {
  it("fills 0.16 of a contract against an offer of 3, and leaves 2.84", () => {
    const { paper, order } = open({ asks: [[72, 3]] })
    const events = order({ price: 7_200, qty: 16 })
    expect(deals(events)).toEqual([[72, 0.16]])
    expect(ordersIn(events)).toMatchObject([
      { status: "filled", qty: 16, filledQty: 16, avgPrice: 7_200 },
    ])
    expect(held(paper)).toBe(0.16)
    // $0.1152 and a fee of $0.002258, with the balance on the next hundredth of a cent.
    expect(fillsIn(events)).toMatchObject([{ fee: 2_300 }])
    expect(paper.account().cash).toBe(100 * DOLLAR - 117_500)
    // Somebody who wants all 3 gets what is left.
    const next = { clientId: "run-2", price: 7_200, qty: 300, postOnly: false }
    paper.place(requestWith({ ...next, expiresTs: CLOSE }), START + 200)
    const rest = paper.advance(START + 300)
    expect(deals(rest)).toEqual([[72, 2.84]])
    expect(ordersIn(rest)).toMatchObject([
      { status: "resting", filledQty: 284 },
    ])
  })

  it("fills the smallest one there is, a hundredth of a contract", () => {
    const { paper, order } = open({ asks: [[72, 3]] })
    expect(deals(order({ price: 7_200, qty: 1 }))).toEqual([[72, 0.01]])
    expect(paper.account().cash).toBe(100 * DOLLAR - 7_400)
  })

  it("waits, and fills to the hundredth when somebody trades with it", () => {
    const { paper, order } = open()
    // A price of its own, so it is first in line.
    order({ price: 4_900, postOnly: true, qty: 16 })
    const later = START + 1_000
    const first = paper.push(printAt(later, 49, 0.05, "no"), later)
    expect(deals(first)).toEqual([[49, 0.05]])
    expect(ordersIn(first)).toMatchObject([
      { status: "resting", qty: 16, filledQty: 5 },
    ])
    const last = paper.push(printAt(later, 49, 3, "no"), later)
    expect(deals(last)).toEqual([[49, 0.11]])
    expect(ordersIn(last)).toMatchObject([{ status: "filled", filledQty: 16 }])
  })

  it("is closed again, or paid out, as the part that it is", () => {
    const { paper, order } = open({ asks: [[50, 3]] })
    order({ qty: 16 })
    const close = { tif: "ioc", reduceOnly: true, expiresTs: null } as const
    const sale = {
      ...close,
      book: "ask",
      price: 4_800,
      postOnly: false,
    } as const
    paper.place(
      requestWith({ ...sale, clientId: "run-2", qty: 6 }),
      START + 200
    )
    expect(deals(paper.advance(START + 300))).toEqual([[48, 0.06]])
    expect(held(paper)).toBe(0.1)
    const before = paper.account().cash
    paper.settle("TEST-1", "yes", CLOSE + 1_000)
    // A tenth of a contract pays ten cents.
    expect(paper.account().cash).toBe(before + 100_000)
  })
})

describe("an order that waits", () => {
  it("fills after everybody who was there before it, for free", () => {
    const { paper, order } = open()
    expect(ordersIn(order(JOIN))).toMatchObject([{ status: "resting" }])
    const later = START + 1_000
    expect(paper.push(printAt(later, 48, 60, "no"), later)).toEqual([])
    const first = paper.push(printAt(later, 48, 44, "no"), later)
    expect(deals(first)).toEqual([[48, 4]])
    expect(fillsIn(first)).toMatchObject([{ maker: true, fee: 0 }])
    expect(ordersIn(first)).toMatchObject([
      { status: "resting", filledQty: 400 },
    ])
    // From now on it is first in line.
    expect(deals(paper.push(printAt(later, 48, 2, "no"), later))).toEqual([
      [48, 2],
    ])
    const last = paper.push(printAt(later, 48, 50, "no"), later)
    expect(deals(last)).toEqual([[48, 4]])
    expect(ordersIn(last)).toMatchObject([
      { status: "filled", filledQty: 1_000 },
    ])
    expect(paper.openOrders()).toEqual([])
  })

  it("does not fill from the last trade that others were waiting for", () => {
    const { paper, order } = open()
    order(JOIN)
    const at = START + 1_000
    expect(paper.push(printAt(at, 48, 100, "no"), at)).toEqual([])
    expect(deals(paper.push(printAt(at, 48, 1, "no"), at))).toEqual([[48, 1]])
  })

  it.each<[string, LiveEvent]>([
    ["trades on the other side", printAt(START + 1_000, 48, 900, "yes")],
    ["trades at a better price", printAt(START + 1_000, 49, 900, "no")],
    ["trades from before it arrived", printAt(START + DELAY, 48, 900, "no")],
    [
      "trades agreed elsewhere",
      printAt(START + 1_000, 48, 900, "no", { block: true }),
    ],
    [
      "trades on another market",
      printAt(START + 1_000, 48, 900, "no", { ticker: "TEST-2" }),
    ],
  ])("does not fill from %s", (_which, event) => {
    const { paper, order } = open()
    order(JOIN)
    expect(paper.push(event, START + 1_000)).toEqual([])
  })

  it("counts a trade once, however often it is reported", () => {
    const { paper, order } = open()
    order(JOIN)
    const trade = printAt(START + 1_000, 48, 60, "no")
    for (let i = 0; i < 5; i++)
      expect(paper.push(trade, START + 1_000)).toEqual([])
  })

  it("moves up with every trade, whatever the book shows by then", () => {
    const { paper, order } = open()
    order(JOIN)
    // Of the 100 ahead 65 trade. The 60 in the book are the last 35 of them and 25 who came later.
    const at = START + 1_000
    paper.push(printAt(at, 48, 65, "no"), at)
    paper.push(bookAt(at + 1, [[48, 60]], [[50, 100]]), at + 1)
    expect(deals(paper.push(printAt(at + 2, 48, 36, "no"), at + 2))).toEqual([
      [48, 1],
    ])
  })

  it("moves up when others leave, but not back when they join", () => {
    const { paper, order } = open()
    order(JOIN)
    paper.push(bookAt(START + 1_000, [[48, 30]], [[50, 100]]), START + 1_000)
    paper.push(bookAt(START + 2_000, [[48, 500]], [[50, 100]]), START + 2_000)
    const events = paper.push(
      printAt(START + 3_000, 48, 33, "no"),
      START + 3_000
    )
    expect(deals(events)).toEqual([[48, 3]])
  })

  it("takes a trade of the same moment to be in the picture already", () => {
    const { paper, order } = open()
    order(JOIN)
    const at = START + 1_000
    paper.push(bookAt(at, [[48, 20]], [[50, 100]]), at)
    expect(paper.push(printAt(at, 48, 65, "no"), at)).toEqual([])
    expect(deals(paper.push(printAt(at + 1, 48, 22, "no"), at + 1))).toEqual([
      [48, 2],
    ])
  })

  it("does not count a trade twice when the book shows it before it is reported", () => {
    const { paper, order } = open()
    order(JOIN)
    // 60 trade at 1.0 s. The book at 1.1 s is already without them.
    paper.push(bookAt(START + 1_100, [[48, 40]], [[50, 100]]), START + 1_100)
    const at = START + 1_200
    expect(paper.push(printAt(START + 1_000, 48, 60, "no"), at)).toEqual([])
    expect(deals(paper.push(printAt(START + 1_150, 48, 42, "no"), at))).toEqual(
      [[48, 2]]
    )
  })

  it("knows from a late report that most of a newer picture came after it", () => {
    const { paper, order } = open()
    order(JOIN)
    // 90 of the 100 ahead trade at 1.0 s, and 30 others join. Both are in the 40 of 1.1 s.
    paper.push(bookAt(START + 1_100, [[48, 40]], [[50, 100]]), START + 1_100)
    const at = START + 1_200
    expect(paper.push(printAt(START + 1_000, 48, 90, "no"), at)).toEqual([])
    expect(deals(paper.push(printAt(START + 1_150, 48, 13, "no"), at))).toEqual(
      [[48, 3]]
    )
  })

  it("is first in line at a price of its own", () => {
    const { paper, order } = open()
    order({ ...JOIN, price: 4_900 })
    const at = START + 1_000
    expect(deals(paper.push(printAt(at, 49, 3, "no"), at))).toEqual([[49, 3]])
  })

  it("fills only when passed if nobody knows how many are ahead of it", () => {
    const { paper, order } = open()
    // The last known bid is 48¢.
    order({ ...JOIN, price: 4_500 })
    const at = START + 1_000
    expect(paper.push(printAt(at, 45, 9_999, "no"), at)).toEqual([])
    expect(deals(paper.push(printAt(at, 44, 4, "no"), at))).toEqual([[45, 4]])
  })

  it("fills at its own price when somebody trades or offers through it", () => {
    const at = START + 1_000
    const passed = open()
    passed.order(JOIN)
    expect(deals(passed.paper.push(printAt(at, 47, 7, "no"), at))).toEqual([
      [48, 7],
    ])
    const crossed = open()
    crossed.order(JOIN)
    const book = bookAt(
      at,
      [[46, 10]],
      [
        [47, 2],
        [48, 3],
        [49, 9],
      ]
    )
    const events = crossed.paper.push(book, at)
    expect(deals(events)).toEqual([[48, 5]])
    expect(fillsIn(events)).toMatchObject([{ maker: true, fee: 0 }])
    // The same offers do not fill it a second time.
    expect(deals(crossed.paper.push(book, at))).toEqual([])
  })

  it("shares one trade between two of our orders", () => {
    const { paper, order } = open()
    order(JOIN)
    paper.place(
      requestWith({
        clientId: "run-2",
        price: 4_700,
        qty: 1_000,
        expiresTs: CLOSE,
      }),
      START + 200
    )
    paper.advance(START + 300)
    const at = START + 1_000
    // Goes through both prices: the better one is served first.
    expect(deals(paper.push(printAt(at, 46, 12, "no"), at))).toEqual([
      [48, 10],
      [47, 2],
    ])
  })

  it("is refused when it would trade at once", () => {
    const { paper, order } = open()
    const error = "It would have traded at once."
    expect(ordersIn(order({ ...JOIN, price: 5_000 }))).toMatchObject([
      { status: "rejected", error, orderId: null },
    ])
    paper.place(requestWith({ clientId: "run-2", ...JOIN }), START + 200)
    paper.place(
      requestWith({ clientId: "run-3", ...JOIN, book: "ask" }),
      START + 200
    )
    expect(ordersIn(paper.advance(START + 300))).toMatchObject([
      { clientId: "run-2", status: "resting" },
      { clientId: "run-3", status: "rejected", error },
    ])
  })
})

describe("the end of an order", () => {
  it("comes some time after the cancel, and a trade can be quicker", () => {
    const { paper, order } = open()
    order({ ...JOIN, price: 4_900 })
    paper.cancel("run-1", START + 1_000)
    const at = START + 1_099
    expect(deals(paper.push(printAt(at, 49, 3, "no"), at))).toEqual([[49, 3]])
    expect(ordersIn(paper.advance(START + 1_100))).toMatchObject([
      { status: "canceled", filledQty: 300, updatedTs: START + 1_100 },
    ])
    expect(
      paper.push(printAt(START + 1_200, 47, 9, "no"), START + 1_200)
    ).toEqual([])
    // Too late, twice, or for an order that nobody knows: nothing happens.
    for (const id of ["run-1", "run-9"]) paper.cancel(id, START + 1_300)
    expect(paper.advance(START + 2_000)).toEqual([])
  })

  it("comes when it expires, unless it was renewed in time", () => {
    const { paper, order } = open()
    const expiresTs = START + 10_000
    order({ ...JOIN, expiresTs })
    paper.renew("run-1", START + 20_000, expiresTs - DELAY)
    expect(ordersIn(paper.advance(expiresTs))).toMatchObject([
      { status: "canceled", error: "It expired." },
    ])
    const other = open()
    other.order({ ...JOIN, expiresTs })
    other.paper.renew("run-1", START + 20_000, expiresTs - DELAY - 1)
    expect(ordersIn(other.paper.advance(START + 19_999))).toMatchObject([
      { status: "resting", expiresTs: START + 20_000 },
    ])
    expect(ordersIn(other.paper.advance(START + 20_000))).toMatchObject([
      { status: "canceled" },
    ])
  })

  it("comes when the market pauses or closes", () => {
    const paused = open()
    paused.order(JOIN)
    const events = paused.paper.push(
      { type: "markets", markets: [market({ status: "paused" })] },
      START + 1_000
    )
    expect(ordersIn(events)).toMatchObject([
      { status: "canceled", error: "The market is paused." },
    ])
    const closed = open()
    closed.order(JOIN)
    expect(ordersIn(closed.paper.advance(CLOSE))).toMatchObject([
      { status: "canceled", error: "The market closed." },
    ])
  })

  it.each<[string, Partial<OrderRequest>, Partial<MarketSpec>, string]>([
    [
      "the market is paused",
      {},
      { status: "paused" },
      "The market is not open.",
    ],
    [
      "the market is not open yet",
      {},
      { openTs: START + 101 },
      "The market is not open.",
    ],
    [
      "the market closed",
      {},
      { closeTs: START + 100 },
      "The market is not open.",
    ],
    ["it expired", { expiresTs: START + 100 }, {}, "It expired on the way."],
    [
      "the price is no price",
      { price: 4_850 },
      {},
      "This market does not accept that price.",
    ],
    [
      "the market is unknown",
      { ticker: "TEST-2" },
      {},
      "This market is not being followed.",
    ],
    [
      "the money is not there",
      { qty: 21_000 },
      {},
      "There is not enough cash.",
    ],
  ])("comes at once when %s", (_why, request, changes, error) => {
    const { paper, order } = open({ specs: [market(changes)] })
    expect(ordersIn(order({ ...JOIN, ...request }))).toMatchObject([
      { status: "rejected", error },
    ])
    expect(paper.openOrders()).toEqual([])
  })

  it("does not come in the first moment of the market", () => {
    const { order } = open({ specs: [market({ openTs: START + DELAY })] })
    expect(ordersIn(order(JOIN))).toMatchObject([{ status: "resting" }])
  })

  it("does not come from an id that was used before", () => {
    const { paper, order } = open()
    order(JOIN)
    const again = paper.place(requestWith({ qty: 9_900 }), START + 200)
    expect(again).toMatchObject({ status: "resting", qty: 1_000 })
    expect(paper.advance(START + 1_000)).toEqual([])
    expect(paper.openOrders()).toHaveLength(1)
  })
})

describe("the result", () => {
  const settled = { status: "settled", result: "yes" } as const

  it("pays out once", () => {
    const { paper, order } = open()
    order({ contracts: 10 })
    const event: LiveEvent = { type: "markets", markets: [market(settled)] }
    const pnl = 5_000_000 - 175_000
    expect(paper.push(event, CLOSE + 1_000)).toEqual([
      { type: "settled", ts: CLOSE + 1_000, ticker: "TEST-1", pnl },
    ])
    expect(paper.push(event, CLOSE + 2_000)).toEqual([])
    expect(paper.settle("TEST-1", "no", CLOSE + 3_000)).toEqual([])
    expect(paper.account().cash).toBe(100 * DOLLAR + pnl)
  })

  it("pays what a contract is worth in a market that was settled between yes and no", () => {
    const { paper, order } = open()
    order({ contracts: 10 })
    const odd = market({ status: "settled", payout: 4_000 })
    const pnl = 4_000_000 - 5_000_000 - 175_000
    expect(
      paper.push({ type: "markets", markets: [odd] }, CLOSE + 1_000)
    ).toEqual([{ type: "settled", ts: CLOSE + 1_000, ticker: "TEST-1", pnl }])
    expect(paper.account().cash).toBe(100 * DOLLAR + pnl)
    expect(paper.account().positions["TEST-1"]).toMatchObject({ qty: 0 })
  })

  it("can be told from outside when the stream has lost it", () => {
    const { paper, order } = open()
    order({ contracts: 10 })
    paper.push({ type: "markets", markets: [] }, CLOSE + 1_000)
    expect(paper.settle("TEST-1", "no", CLOSE + 2_000)).toMatchObject([
      { type: "settled", pnl: -5_175_000 },
    ])
  })

  it("is nothing to report for a market without a position", () => {
    const event: LiveEvent = { type: "markets", markets: [market(settled)] }
    expect(open().paper.push(event, CLOSE + 1_000)).toEqual([])
    // Bought and sold again.
    const { paper, order } = open()
    order({ contracts: 10 })
    paper.place(
      requestWith({
        clientId: "run-2",
        book: "ask",
        price: 4_800,
        qty: 1_000,
        tif: "ioc",
        postOnly: false,
        reduceOnly: true,
        expiresTs: null,
      }),
      START + 200
    )
    expect(deals(paper.advance(START + 300))).toEqual([[48, 10]])
    expect(paper.push(event, CLOSE + 1_000)).toEqual([])
  })
})

describe("the stream", () => {
  it("can repeat what is known about a market without disturbing anything", () => {
    const { paper, order } = open()
    order({ contracts: 10 })
    paper.place(
      requestWith({ clientId: "run-2", ...JOIN, expiresTs: CLOSE }),
      START + 200
    )
    paper.advance(START + 300)
    const same: LiveEvent = { type: "markets", markets: [market()] }
    expect(paper.push(same, START + 400)).toEqual([])
    expect(held(paper)).toBe(10)
    expect(paper.openOrders()).toMatchObject([{ clientId: "run-2" }])
    // It still knows the book.
    paper.place(
      requestWith({ clientId: "run-3", qty: 9_000, postOnly: false }),
      START + 500
    )
    expect(deals(paper.advance(START + 600))).toEqual([[50, 90]])
  })

  it("lets go of a market once it is closed and no longer listed", () => {
    const { paper, order } = open({
      specs: [market(), market({ ticker: "TEST-2", closeTs: CLOSE + 60_000 })],
    })
    order(JOIN)
    paper.place(
      requestWith({ clientId: "run-2", ticker: "TEST-2", expiresTs: CLOSE }),
      START + 200
    )
    const errorAt = (now: number): string | null | undefined => {
      const clientId = `at-${now}`
      const request = { clientId, price: 4_700, expiresTs: now + 5_000 }
      paper.place(requestWith(request), now)
      return ordersIn(paper.advance(now + DELAY))[0]?.error
    }
    paper.push({ type: "markets", markets: [] }, START + 1_000)
    expect(errorAt(START + 1_000)).toBeNull()
    paper.push({ type: "markets", markets: [market()] }, CLOSE + 1_000)
    expect(errorAt(CLOSE + 1_000)).toBe("The market is not open.")
    paper.push({ type: "markets", markets: [] }, CLOSE + 2_000)
    expect(errorAt(CLOSE + 2_000)).toBe("This market is not being followed.")

    // The orders of that market are forgotten with it, and no others.
    const statusOf = (clientId: string) =>
      paper.place(requestWith({ clientId }), CLOSE + 3_000).status
    expect(statusOf("run-1")).toBe("pending")
    expect(statusOf("run-2")).toBe("canceled")
  })

  it("empties one side of the book when nobody is left there", () => {
    const { paper } = open()
    const quote = {
      ticker: "TEST-1",
      ts: START + 10,
      bid: 4_800,
      bidQty: 100,
      ask: null,
      askQty: 0,
      last: null,
    }
    paper.push({ type: "quotes", quotes: [quote] }, START + 10)
    paper.place(requestWith({ qty: 1_000, postOnly: false }), START + 10)
    expect(ordersIn(paper.advance(START + 110))).toMatchObject([
      { status: "resting", filledQty: 0 },
    ])
  })

  it("does not trade on a book from before a new connection", () => {
    const { paper } = open()
    paper.push(
      { type: "hello", mode: "socket", now: START, lifetimeMs: 1 },
      START + 50
    )
    paper.place(requestWith({ qty: 1_000, postOnly: false }), START + 60)
    expect(deals(paper.advance(START + 200))).toEqual([])
    // The first new picture may carry an earlier time than the last old one.
    const events = paper.push(bookAt(START - 1, [], [[50, 4]]), START + 300)
    expect(deals(events)).toEqual([[50, 4]])
  })

  it("goes by the later of two pictures of the same moment", () => {
    const { paper } = open()
    paper.push(bookAt(START, [], [[50, 3]]), START)
    paper.place(requestWith({ qty: 1_000, postOnly: false }), START)
    expect(deals(paper.advance(START + 100))).toEqual([[50, 3]])
  })

  it("does not go back to an older picture", () => {
    const { paper } = open()
    paper.push(bookAt(START - 1, [], [[20, 100]]), START)
    paper.place(requestWith({ qty: 1_000, postOnly: false }), START)
    expect(deals(paper.advance(START + 100))).toEqual([[50, 10]])
  })

  it("puts a new best price on top of the levels it knows", () => {
    const { paper } = open({
      asks: [
        [50, 5],
        [51, 5],
        [52, 5],
      ],
    })
    const quote = {
      ticker: "TEST-1",
      ts: START + 10,
      bid: 4_800,
      bidQty: 100,
      ask: 5_100,
      askQty: 300,
      last: null,
    }
    paper.push({ type: "quotes", quotes: [quote] }, START + 10)
    paper.place(
      requestWith({ price: 5_200, qty: 1_000, postOnly: false }),
      START + 10
    )
    expect(deals(paper.advance(START + 110))).toEqual([
      [51, 3],
      [52, 5],
    ])
  })
})

/** A contract of which only the best prices come, as for an hourly level: no book. */
describe("a market of which only the best prices are known", () => {
  type Best = readonly [cents: number, contracts: number]
  const quoteAt = (ts: number, bid: Best, ask: Best): LiveEvent => ({
    type: "quotes",
    quotes: [
      {
        ticker: "TEST-1",
        ts,
        bid: bid[0] * 100,
        bidQty: bid[1] * 100,
        ask: ask[0] * 100,
        askQty: ask[1] * 100,
        last: null,
      },
    ],
  })
  function quoted(bid: Best, ask: Best) {
    const paper = createPaperExchange({
      account: openAccount(1_000 * DOLLAR),
      delayMs: DELAY,
    })
    paper.push({ type: "markets", markets: [market()] }, START)
    paper.push(quoteAt(START, bid, ask), START)
    let ids = 0
    let now = START
    return {
      paper,
      quote(nextBid: Best, nextAsk: Best) {
        now += 1_000
        paper.push(quoteAt(now, nextBid, nextAsk), now)
      },
      order({
        contracts,
        ...rest
      }: Partial<OrderRequest> & { contracts: number }) {
        const clientId = `quoted-${++ids}`
        const request = { clientId, qty: contracts * 100, ...rest }
        paper.place(
          requestWith({ expiresTs: CLOSE, postOnly: false, ...request }),
          now
        )
        now += DELAY
        return paper.advance(now)
      },
      print(cents: number, contracts: number, taker: Side) {
        now += 1_000
        return paper.push(printAt(now, cents, contracts, taker), now)
      },
    }
  }

  it("offers nothing of an old best price behind a new one", () => {
    const desk = quoted([35, 300], [60, 100])
    desk.quote([40, 10], [60, 100])
    const sale = { book: "ask", price: 3_000, tif: "ioc" } as const
    expect(deals(desk.order({ ...sale, contracts: 200 }))).toEqual([[40, 10]])
  })

  it("does not know who waits behind the best price", () => {
    const desk = quoted([35, 300], [60, 100])
    desk.quote([40, 10], [60, 100])
    desk.order({ price: 3_700, contracts: 10 })
    expect(deals(desk.print(37, 5, "no"))).toEqual([])
    // Somebody sells below our price: that reaches us whoever waited.
    expect(deals(desk.print(36, 5, "no"))).toEqual([[37, 5]])
  })

  it("keeps what was taken while a better price stood in front of it", () => {
    const desk = quoted([30, 100], [50, 10])
    const buy = { price: 5_000, tif: "ioc" } as const
    expect(deals(desk.order({ ...buy, contracts: 4 }))).toEqual([[50, 4]])
    desk.quote([30, 100], [49, 1])
    desk.quote([30, 100], [50, 10])
    expect(deals(desk.order({ ...buy, contracts: 10 }))).toEqual([[50, 6]])
    // Once the best price was a worse one, what stands at 50 again is new.
    desk.quote([30, 100], [51, 5])
    desk.quote([30, 100], [50, 10])
    expect(deals(desk.order({ ...buy, contracts: 10 }))).toEqual([[50, 10]])
  })

  it("is one again on a new connection, until a book comes", () => {
    const desk = quoted([20, 50], [60, 100])
    desk.paper.push(bookAt(START, [[20, 50]], [[60, 100]]), START)
    const hello = { type: "hello", mode: "socket", lifetimeMs: 1 } as const
    desk.paper.push({ ...hello, now: START }, START)
    desk.quote([20, 50], [60, 100])
    desk.quote([22, 3], [60, 100])
    const sale = { book: "ask", price: 1_500, tif: "ioc" } as const
    expect(deals(desk.order({ ...sale, contracts: 8 }))).toEqual([[22, 3]])
  })
})

describe("a clock that is set back", () => {
  const BACK = 45_000
  /** The true time when our clock, which runs ahead, shows `START`. */
  const TRUE = START - BACK

  it("does not hold up an order that is on its way, or make it expire", () => {
    const { paper } = open()
    const take = { price: 5_000, postOnly: false }
    paper.place(requestWith({ ...take, clientId: "before" }), START)
    paper.setBack(BACK)
    const expiresTs = TRUE + 3_000
    paper.place(
      requestWith({ ...take, clientId: "after", expiresTs }),
      TRUE + 10
    )
    expect(paper.advance(TRUE + DELAY - 1)).toEqual([])
    const orders = ordersIn(paper.advance(TRUE + DELAY + 10))
    expect(orders).toMatchObject([
      { clientId: "before", status: "filled", updatedTs: TRUE + DELAY },
      { clientId: "after", status: "filled", updatedTs: TRUE + DELAY + 10 },
    ])
  })

  it("does not hide the trades that a waiting order meets", () => {
    const { paper, order } = open()
    // What the exchange shows is dated by its own clock, which is right.
    paper.push(
      { type: "hello", mode: "socket", now: START, lifetimeMs: 1 },
      START
    )
    paper.push(bookAt(TRUE, [[48, 100]], [[50, 100]]), START)
    expect(ordersIn(order(JOIN))).toMatchObject([{ status: "resting" }])
    paper.setBack(BACK)
    // The 100 contracts ahead trade, and then ours.
    const next = TRUE + 1_000
    const events = paper.push(printAt(next, 48, 110, "no"), next)
    expect(deals(events)).toEqual([[48, 10]])
  })
})

describe("any sequence of events", () => {
  const flip = (price: number): number => 10_000 - price
  const other = (book: BookSide): BookSide => (book === "bid" ? "ask" : "bid")

  /** The same event for somebody who looks at it from the other side. */
  function mirror(event: LiveEvent): LiveEvent {
    if (event.type === "prints")
      return {
        ...event,
        prints: event.prints.map((print) => ({
          ...print,
          price: flip(print.price),
          taker: print.taker === "yes" ? "no" : "yes",
        })),
      }
    if (event.type !== "book") return event
    const turned = (all: typeof event.book.bids) =>
      all.map(({ price, qty }) => ({ price: flip(price), qty }))
    const { bids, asks } = event.book
    return {
      ...event,
      book: { ...event.book, bids: turned(asks), asks: turned(bids) },
    }
  }

  it("adds up, keeps to every limit, and treats both sides alike", () => {
    const random = createRandom(4)
    const pick = (limit: number): number => Math.floor(random.uniform() * limit)
    let trades = 0
    for (let run = 0; run < 150; run++) {
      const options = { account: openAccount(20 * DOLLAR), delayMs: pick(300) }
      const paper = createPaperExchange(options)
      const mirrored = createPaperExchange(options)
      const events: PaperEvent[] = []
      const reflected: PaperEvent[] = []
      const push = (event: LiveEvent, now: number): void => {
        events.push(...paper.push(event, now))
        reflected.push(...mirrored.push(mirror(event), now))
      }
      const requests = new Map<string, OrderRequest>()
      let middle = 50
      push({ type: "markets", markets: [market()] }, START)
      for (let i = 0; i < 120; i++) {
        const now = START + i * 250
        middle = Math.min(80, Math.max(20, middle + pick(5) - 2))
        const side = (way: 1 | -1): Levels =>
          Array.from(
            { length: pick(4) },
            (_, n) => [middle + way * (1 + n), 1 + pick(20)] as const
          )
        push(bookAt(now - pick(20), side(-1), side(1)), now)
        if (pick(2) === 0)
          push(
            printAt(
              now - pick(400),
              middle + pick(5) - 2,
              1 + pick(30),
              pick(2) === 0 ? "yes" : "no"
            ),
            now
          )
        const clientId = `run-${1 + pick(i + 1)}`
        const act = pick(8)
        if (act === 0)
          for (const one of [paper, mirrored]) one.cancel(clientId, now)
        if (act === 1)
          for (const one of [paper, mirrored])
            one.renew(clientId, now + 5_000, now)
        if (act > 2 || requests.has(clientId)) continue
        const isWaiting = pick(2) === 0
        const reduceOnly = !isWaiting && pick(3) === 0
        const request = requestWith({
          clientId,
          book: pick(2) === 0 ? "bid" : "ask",
          price: (middle + pick(7) - 3) * 100,
          qty: 100 * (1 + pick(12)),
          postOnly: isWaiting,
          tif: reduceOnly ? "ioc" : "gtc",
          reduceOnly,
          expiresTs: reduceOnly ? null : now + 1_000 * (1 + pick(10)),
        })
        requests.set(clientId, request)
        paper.place(request, now)
        mirrored.place(
          { ...request, book: other(request.book), price: flip(request.price) },
          now
        )
      }
      const result = pick(2) === 0 ? "yes" : "no"
      events.push(...paper.settle("TEST-1", result, CLOSE))
      reflected.push(
        ...mirrored.settle("TEST-1", result === "yes" ? "no" : "yes", CLOSE)
      )

      // Whoever only reads the events arrives at the same account.
      let account = openAccount(20 * DOLLAR)
      const filled = new Map<string, number>()
      for (const { clientId, price, qty, book, maker, fee, ...fill } of fillsIn(
        events
      )) {
        trades++
        const request = requests.get(clientId)
        if (!request) throw new Error("Nobody sent this order.")
        expect(book).toBe(request.book)
        const better =
          book === "bid" ? request.price - price : price - request.price
        expect(better).toBeGreaterThanOrEqual(0)
        if (maker) expect(better).toBe(0)
        const liquidity = maker ? "maker" : "taker"
        expect(fee).toBe(feeOnFill(book, price, qty, STANDARD_FEES, liquidity))
        const total = (filled.get(clientId) ?? 0) + qty
        expect(total).toBeLessThanOrEqual(request.qty)
        filled.set(clientId, total)
        const before = account.positions["TEST-1"]?.qty ?? 0
        account = recordFill(account, {
          clientId,
          price,
          qty,
          book,
          maker,
          fee,
          ...fill,
        })
        expect(account.cash).toBeGreaterThanOrEqual(0)
        const after = account.positions["TEST-1"]?.qty ?? 0
        if (request.reduceOnly) {
          expect(Math.abs(after)).toBeLessThan(Math.abs(before))
          expect(after * before).toBeGreaterThanOrEqual(0)
        }
      }
      account = recordResult(account, "TEST-1", result, CLOSE)
      expect(paper.account().cash).toBe(account.cash)
      expect(paper.account().positions).toEqual(account.positions)

      // The last word on every order matches its fills.
      const last = new Map(ordersIn(events).map((one) => [one.clientId, one]))
      expect(paper.openOrders()).toEqual([])
      expect(last.size).toBe(requests.size)
      for (const { clientId, filledQty, status, qty } of last.values()) {
        expect(filledQty).toBe(filled.get(clientId) ?? 0)
        expect(status === "filled").toBe(filledQty === qty)
        expect(["filled", "canceled", "rejected"]).toContain(status)
      }

      expect(deals(reflected)).toEqual(
        deals(events).map(([cents = 0, contracts]) => [100 - cents, contracts])
      )
      expect(ordersIn(reflected).map(({ status }) => status)).toEqual(
        ordersIn(events).map(({ status }) => status)
      )
    }
    expect(trades).toBeGreaterThan(1_000)
  })

  it("has the money for every order that the limits let go", () => {
    // The bot asks `checkOrder` before it sends. Refused here for want of money, an order would use up its turn.
    const random = createRandom(5)
    const pick = (limit: number): number => Math.floor(random.uniform() * limit)
    const answers = { taken: 0, refused: 0 }
    for (let run = 0; run < 60; run++) {
      const specs = [1, 2].map((multiplier) =>
        market({
          ticker: `TEST-${multiplier}`,
          fees: { kind: "quadratic", multiplier },
        })
      )
      const paper = createPaperExchange({
        account: openAccount((1 + pick(4_000)) * (DOLLAR / 100)),
        delayMs: DELAY,
      })
      paper.push({ type: "markets", markets: specs }, START)
      for (let i = 0; i < 40; i++) {
        const now = START + i * 5_000
        for (const { ticker } of specs) {
          const middle = 500 + 100 * pick(90)
          const book: Book = {
            ticker,
            ts: now,
            bids: [{ price: middle - 100, qty: 1 + pick(3_000) }],
            asks: [{ price: middle + 100, qty: 1 + pick(3_000) }],
          }
          paper.push({ type: "book", book }, now)
        }
        const spec = specs[pick(2)] ?? market()
        const request = requestWith({
          clientId: `run-${i}`,
          ticker: spec.ticker,
          book: pick(2) === 0 ? "bid" : "ask",
          price: 100 * (2 + pick(97)),
          qty: 1 + pick(2_500),
          postOnly: false,
          // It is still there when the next one is sent.
          expiresTs: now + 9_000,
        })
        const check = checkOrder(request, {
          now,
          spec,
          quoteAgeMs: 0,
          account: paper.account(),
          orders: paper.openOrders(),
          sentTimes: [],
          limits: PAPER_LIMITS,
          feesOf: (ticker) => specs.find((one) => one.ticker === ticker)?.fees,
        })
        paper.place(request, now)
        const answer = ordersIn(paper.advance(now + DELAY)).find(
          ({ clientId }) => clientId === request.clientId
        )
        expect(check.ok || check.forMoney).toBe(true)
        expect(answer?.error === "There is not enough cash.").toBe(!check.ok)
        answers[check.ok ? "taken" : "refused"]++
      }
    }
    expect(answers.taken).toBeGreaterThan(500)
    expect(answers.refused).toBeGreaterThan(200)
  })
})

describe("the first bid of a turn that stands one price step below the offer", () => {
  const RULE = ruleWith({
    every: 60,
    size: { kind: "contracts", contracts: 10 },
    order: {
      kind: "take",
      maxSlippage: 10,
      bidFirst: 5,
      bidAt: "below_offer",
    },
  })
  /** The bid that the rule sends for these prices, on an exchange that shows them, with what came of it when it arrived. */
  function bidOf(bids: Levels, asks: Levels) {
    const { paper, order } = open({ bids, asks })
    const [bid, ask] = [levels(bids)[0]?.price, levels(asks)[0]?.price]
    const { request } = judgeTurn(
      RULE,
      viewWith({ ts: START, bid, ask }),
      START
    )
    if (request === null) throw new Error("The rule sent nothing.")
    return { paper, request, events: order(request) }
  }
  const sell = (paper: PaperExchange, cents: number, contracts: number) =>
    paper.push(printAt(START + 1_000, cents, contracts, "no"), START + 1_000)

  it("is the first in its line where nobody else bids, and pays no fee", () => {
    const { paper, request, events } = bidOf([[48, 100]], [[52, 100]])
    expect(request).toMatchObject({ price: 5_100, postOnly: true })
    expect(ordersIn(events)).toMatchObject([{ status: "resting" }])
    // The first four contracts that somebody sells at 51 cents are ours.
    const sold = sell(paper, 51, 4)
    expect(deals(sold)).toEqual([[51, 4]])
    expect(fillsIn(sold)).toMatchObject([{ maker: true, fee: 0 }])
    expect(held(paper)).toBe(4)
  })

  it("waits behind the others where the best bid stands there already", () => {
    const { paper, request } = bidOf([[51, 100]], [[52, 100]])
    expect(request.price).toBe(5_100)
    expect(deals(sell(paper, 51, 100))).toEqual([])
    expect(
      deals(paper.push(printAt(START + 1_500, 51, 6, "no"), START + 1_500))
    ).toEqual([[51, 6]])
  })

  it("is refused when the offer came down to it on the way", () => {
    const { paper, order } = open({ bids: [[48, 100]], asks: [[52, 100]] })
    paper.push(bookAt(START, [[48, 100]], [[51, 100]]), START)
    expect(ordersIn(order({ price: 5_100, postOnly: true }))).toMatchObject([
      { status: "rejected", error: "It would have traded at once." },
    ])
    expect(held(paper)).toBe(0)
  })
})
