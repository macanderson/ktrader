import type { Book, Print } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import { PaperBids } from "./bids"
import type { BidLine, StrangerBid } from "./records"

const T = 1_000_000
const ticker = "KXETHD-27JAN0517-T3000"

const book = (ts: number, bid: number | null, ask = 4800): Book => ({
  ticker,
  ts,
  bids: bid === null ? [] : [{ price: bid, qty: 300 }],
  asks: [{ price: ask, qty: 5000 }],
})

/** The rule wants a bid for YES, and the best bid there is 40 cents. */
function setUp(side: "yes" | "no" = "yes") {
  const lines: BidLine[] = []
  const bids = new PaperBids((line) => lines.push(line))
  bids.hearBook(book(T, 4000), true)
  const of = { ticker, side }
  bids.want(
    of,
    {
      ...of,
      price: side === "yes" ? 4100 : 5300,
      value: 0.9,
      minuteTs: T,
      minuteBid: 4000,
      minuteAsk: 4800,
    },
    T
  )
  return {
    bids,
    of,
    see: (ts: number, bid: number | null, ask?: number) => {
      bids.hearBook(book(ts, bid, ask))
    },
    trade: (price: number, ts: number, rest?: Partial<Print>) => {
      bids.hearTrade({
        ...{ id: `t${ts}`, ticker, ts, price, qty: 100 },
        taker: side === "yes" ? "no" : "yes",
        block: false,
        ...rest,
      })
    },
    strangers: () =>
      lines.filter((x): x is StrangerBid => x.type === "stranger"),
  }
}

describe("a stranger's new best bid", () => {
  it("is written down with when it was topped and that a better one had the seller", () => {
    const { see, trade, strangers } = setUp()
    see(T + 1_000, 4200)
    see(T + 1_750, 4300)
    trade(4300, T + 3_000)
    expect(strangers()).toEqual([
      expect.objectContaining({
        side: "yes",
        ts: T + 1_000,
        price: 4200,
        qty: 300,
        toppedMs: 750,
        next: "better",
        nextMs: 2_000,
        nextBy: "trade",
        endedTs: T + 3_000,
        reason: null,
        form: 2,
      }),
    ])
  })

  it("would have had the next seller at its price or below, also when it had left", () => {
    const { bids, see, trade, strangers } = setUp()
    see(T + 1_000, 4200)
    see(T + 2_000, 4000)
    trade(4000, T + 3_000)
    bids.close(T + 10_000)
    expect(strangers()).toEqual([
      expect.objectContaining({
        price: 4200,
        next: "it",
        toppedMs: null,
        endedTs: T + 10_000,
        reason: "stopped",
      }),
    ])
  })

  it("counts an offer that comes down to it as a seller", () => {
    const { bids, see, strangers } = setUp()
    see(T + 1_000, 4200)
    see(T + 1_500, null, 4200)
    bids.close(T + 2_000)
    expect(strangers()).toEqual([
      expect.objectContaining({ next: "it", nextBy: "offer", nextMs: 500 }),
    ])
  })

  it("is neither topped nor sold to by the end", () => {
    const { bids, see, trade, strangers } = setUp()
    see(T + 1_000, 4200)
    trade(4200, T + 2_000, { block: true })
    trade(4200, T + 2_000, { taker: "yes" })
    bids.pull("closing", T + 60_000)
    trade(4200, T + 60_001)
    bids.tick(T + 70_000, () => null)
    expect(strangers()).toEqual([
      expect.objectContaining({
        toppedMs: null,
        next: null,
        endedTs: T + 60_000,
        reason: "closing",
        isIncomplete: false,
      }),
    ])
  })

  it("is read from the asks for NO", () => {
    const { bids, see, trade, strangers } = setUp("no")
    see(T + 1_000, 4000, 4700)
    trade(4700, T + 2_000)
    bids.close(T + 3_000)
    expect(strangers()).toEqual([
      expect.objectContaining({ side: "no", price: 5300, next: "it" }),
    ])
  })

  it("is only a better best price, in a wanted book that was seen to change", () => {
    const { bids, of, see, strangers } = setUp()
    see(T + 1_000, 3900)
    bids.hearBook(book(T + 2_000, 4200), true)
    see(T + 3_000, 4200)
    bids.want(of, "narrow", T + 4_000)
    see(T + 5_000, 4300)
    bids.close(T + 6_000)
    expect(strangers()).toEqual([])
  })

  it("stays watched when the book is wanted no longer, and is marked after a hole", () => {
    const { bids, of, see, trade, strangers } = setUp()
    see(T + 1_000, 4200)
    bids.want(of, "narrow", T + 2_000)
    bids.pull("missed_messages", T + 3_000)
    trade(4200, T + 3_000)
    bids.close(T + 4_000)
    expect(strangers()).toEqual([
      expect.objectContaining({
        next: null,
        reason: "missed_messages",
        isIncomplete: true,
      }),
    ])
  })
})
