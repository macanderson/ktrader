import type { Book, Print } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import { ON_THE_WAY, PaperBids } from "./bids"
import type { Wanted } from "./bids"
import type { BidLine } from "./records"

const T = 1_000_000
const ticker = "KXETHD-27JAN0517-T3000"
const wanted = (changes: Partial<Wanted> = {}): Wanted => ({
  ticker,
  side: "yes",
  price: 4100,
  value: 0.5,
  minuteTs: T,
  minuteBid: 4000,
  minuteAsk: 4800,
  ...changes,
})
const book = (bids: [number, number][], asks: [number, number][]): Book => ({
  ticker,
  ts: T,
  bids: bids.map(([price, qty]) => ({ price, qty })),
  asks: asks.map(([price, qty]) => ({ price, qty })),
})
const USUAL = book([[4000, 5000]], [[4800, 5000]])

function setUp(first: Wanted = wanted(), at: Book = USUAL) {
  const lines: BidLine[] = []
  const bids = new PaperBids((line) => lines.push(line))
  const of = { ticker, side: first.side }
  bids.want(of, first, T)
  bids.tick(T + ON_THE_WAY, () => at)
  let trades = 0
  return {
    lines,
    bids,
    of,
    trade: (price: number, qty: number, ts: number, rest?: Partial<Print>) => {
      bids.hearTrade({
        id: `t${++trades}`,
        ticker,
        ts,
        price,
        qty,
        taker: first.side === "yes" ? "no" : "yes",
        block: false,
        ...rest,
      })
    },
    fills: () =>
      lines.flatMap((x) => (x.type === "fill" ? [[x.qty, x.by]] : [])),
    ended: () => lines.filter((x) => x.type === "ended"),
  }
}
const LATER = T + 10_000

describe("PaperBids", () => {
  it("writes down where and behind whom a bid stands", () => {
    const { lines } = setUp(
      wanted(),
      book(
        [
          [4100, 700],
          [4000, 5000],
        ],
        [[4800, 5000]]
      )
    )
    expect(lines).toEqual([
      expect.objectContaining({
        type: "placed",
        ts: T + ON_THE_WAY,
        price: 4100,
        qty: 1000,
        value: 0.5,
        minuteBid: 4000,
        bid: 4100,
        ask: 4800,
        ahead: 700,
      }),
    ])
  })

  it("is not filled by a trade at its price until those ahead had theirs", () => {
    const { trade, fills } = setUp(
      wanted(),
      book([[4100, 700]], [[4800, 5000]])
    )
    trade(4100, 600, LATER)
    expect(fills()).toEqual([])
    trade(4100, 300, LATER)
    expect(fills()).toEqual([[200, "at_price"]])
  })

  it("is filled first by a trade that went past it, up to 10 contracts", () => {
    const { trade, fills, ended, bids } = setUp(
      wanted(),
      book([[4100, 700]], [[4800, 5000]])
    )
    trade(4000, 400, LATER)
    trade(4000, 5000, LATER + 1)
    trade(4000, 5000, LATER + 2)
    expect(fills()).toEqual([
      [400, "through"],
      [600, "through"],
    ])
    bids.tick(LATER + 60_000, () => USUAL)
    expect(ended()).toEqual([
      expect.objectContaining({ reason: "filled", filled: 1000, ahead: 700 }),
    ])
  })

  it("reads a bid for NO from the other side of the book", () => {
    const no = wanted({ side: "no", price: 5300 })
    const { trade, fills } = setUp(
      no,
      book(
        [[4000, 5000]],
        [
          [4700, 200],
          [4800, 900],
        ]
      )
    )
    trade(4700, 300, LATER)
    trade(4800, 100, LATER)
    expect(fills()).toEqual([
      [100, "at_price"],
      [100, "through"],
    ])
  })

  it("leaves out trades that could not meet it", () => {
    const { trade, fills } = setUp()
    trade(4200, 500, LATER)
    trade(4000, 500, T + ON_THE_WAY)
    trade(4000, 500, LATER, { taker: "yes" })
    trade(4000, 500, LATER, { block: true })
    trade(4000, 500, LATER, { ticker: "KXETHD-27JAN0517-T3100" })
    expect(fills()).toEqual([])
  })

  it("is refused when it would trade at once", () => {
    const { lines, trade } = setUp(wanted(), book([[4000, 1]], [[4100, 1]]))
    trade(4000, 500, LATER)
    expect(lines.map(({ type }) => type)).toEqual(["refused"])
  })

  it("is not placed without a book", () => {
    const lines: BidLine[] = []
    const bids = new PaperBids((line) => lines.push(line))
    bids.want({ ticker, side: "yes" }, wanted(), T)
    bids.tick(T + ON_THE_WAY, () => null)
    expect(lines).toEqual([])
  })

  it("keeps its place at the same price, and gets a new one at another", () => {
    const { bids, of, lines, trade, fills } = setUp()
    bids.want(of, wanted({ value: 0.6 }), LATER)
    bids.tick(LATER + ON_THE_WAY, () => USUAL)
    expect(lines).toHaveLength(1)
    bids.want(of, wanted({ price: 4200 }), LATER)
    // The old one stands until the cancel is there.
    trade(4000, 300, LATER + ON_THE_WAY)
    bids.tick(LATER + ON_THE_WAY, () => USUAL)
    trade(4100, 5000, LATER + ON_THE_WAY + 1)
    expect(fills()).toEqual([
      [300, "through"],
      [700, "through"],
    ])
    const [first, second] = lines.filter(
      (x) => x.type === "placed" || x.type === "refused"
    )
    expect(second).toMatchObject({ price: 4200, replaces: first?.id })
  })

  it("goes at once when messages were missed, and says so", () => {
    const { bids, trade, fills, ended } = setUp()
    bids.pull("missed_messages", LATER)
    trade(4000, 500, LATER + 1)
    bids.close(LATER + 2)
    expect(fills()).toEqual([])
    expect(ended()).toEqual([
      expect.objectContaining({
        reason: "missed_messages",
        isIncomplete: true,
      }),
    ])
  })

  it("keeps the limit of a day over a restart", () => {
    const { trade, lines } = setUp()
    trade(4000, 800, LATER)
    const more: BidLine[] = []
    const next = new PaperBids((line) => more.push(line))
    next.restore(lines, LATER + 1)
    next.want({ ticker, side: "yes" }, wanted(), LATER + 1)
    next.tick(LATER + 1 + ON_THE_WAY, () => USUAL)
    expect(more).toEqual([
      expect.objectContaining({
        reason: "restart",
        filled: 800,
        isIncomplete: true,
      }),
      expect.objectContaining({ type: "placed", qty: 200 }),
    ])
  })
})

describe("an offer that comes down to our bid", () => {
  const offers = (...asks: [number, number][]) => ({
    ...book([[4000, 100]], asks),
    ts: LATER,
  })
  const NONE = offers([4800, 5000])

  it("is a fill of a third kind, apart from the strict count", () => {
    const { bids, fills, ended, lines } = setUp()
    bids.hearBook(offers([4100, 800]))
    bids.close(LATER)
    expect(fills()).toEqual([[800, "offered"]])
    expect(lines[1]).toMatchObject({ offerPrice: 4100, price: 4100, form: 2 })
    expect(ended()).toEqual([
      expect.objectContaining({
        offered: 800,
        filled: 0,
        filledWithOffers: 800,
      }),
    ])
  })

  it("adds up several offers, up to what the bid has open", () => {
    const { bids, fills } = setUp()
    bids.hearBook(offers([4100, 300], [4800, 5000]))
    const two = { ...offers([4050, 200], [4100, 300]), bids: [] }
    bids.hearBook(two)
    bids.hearBook({ ...offers([4050, 900], [4100, 900]), bids: [] })
    expect(fills()).toEqual([
      [300, "offered"],
      [200, "offered"],
      [500, "offered"],
    ])
  })

  it("is not sold twice when it is made smaller, taken away and sent again", () => {
    const { bids, fills } = setUp()
    for (const now of [
      offers([4100, 600]),
      offers([4100, 200]),
      NONE,
      offers([4100, 600]),
      offers([4100, 700]),
    ])
      bids.hearBook(now)
    expect(fills()).toEqual([
      [600, "offered"],
      [100, "offered"],
    ])
  })

  it("takes nothing from the trades, and each contract of a bid counts once with offers", () => {
    const { bids, trade, lines, ended } = setUp()
    bids.hearBook(offers([4100, 800]))
    // A buyer takes the offer: its contracts were ours already, and this trade fills no bid.
    trade(4100, 800, LATER + 1, { taker: "yes" })
    trade(4000, 500, LATER + 2)
    bids.close(LATER + 3)
    expect(lines[2]).toMatchObject({
      by: "through",
      qty: 500,
      withOffered: 200,
    })
    expect(ended()).toEqual([
      expect.objectContaining({ filled: 500, filledWithOffers: 1000 }),
    ])
  })

  it("fills nothing when it was there before the bid arrived", () => {
    const refused = setUp(wanted(), offers([4100, 800]))
    refused.bids.hearBook(offers([4100, 900]))
    expect(refused.fills()).toEqual([])

    const { bids, fills } = setUp()
    bids.hearBook({ ...offers([4100, 800]), ts: T + ON_THE_WAY })
    bids.hearBook(offers([4100, 800]))
    expect(fills()).toEqual([])
  })

  it("fills nothing from a book that is sent anew, or after a hole", () => {
    const anew = setUp()
    anew.bids.hearBook(offers([4100, 800]), true)
    anew.bids.hearBook(offers([4100, 800]))
    expect(anew.fills()).toEqual([])

    const holed = setUp()
    holed.bids.pull("missed_messages", LATER)
    holed.bids.hearBook(offers([4100, 800]))
    expect(holed.fills()).toEqual([])
  })

  it("still counts while the cancel is on its way", () => {
    const { bids, of, fills } = setUp()
    bids.want(of, "narrow", LATER)
    bids.hearBook({ ...offers([4100, 100]), ts: LATER + ON_THE_WAY })
    bids.hearBook({ ...offers([4100, 900]), ts: LATER + ON_THE_WAY + 1 })
    expect(fills()).toEqual([[100, "offered"]])
  })

  it("keeps both counts over a restart", () => {
    const first = setUp()
    first.bids.hearBook(offers([4100, 700]))
    first.trade(4000, 200, LATER + 1)
    const more: BidLine[] = []
    const next = new PaperBids((line) => more.push(line))
    next.restore(first.lines, LATER + 2)
    next.want(first.of, wanted(), LATER + 2)
    next.tick(LATER + 2 + ON_THE_WAY, () => USUAL)
    next.hearBook({ ...offers([4100, 900]), ts: LATER + 60_000 })
    expect(more).toEqual([
      expect.objectContaining({ filled: 200, filledWithOffers: 900 }),
      expect.objectContaining({ type: "placed", qty: 800 }),
      expect.objectContaining({ by: "offered", qty: 100 }),
    ])
  })
})
