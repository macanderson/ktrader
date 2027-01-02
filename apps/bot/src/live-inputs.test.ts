import type { Book, Print } from "@ktrader/core"
import { CONTRACT } from "@ktrader/core"
import type { MarketEvent } from "@ktrader/core/variables/events"
import { describe, expect, it } from "vitest"

import { LiveInputs, PRINTS_KEPT, tickerOf } from "./live-inputs"

const TICKER = "KXETH15M-27JAN020015-15"
const OTHER = "KXSOL15M-27JAN020015-15"
const print = (n: number, ticker = TICKER): Print => ({
  ...{ id: `t${n}`, ticker, ts: n, price: 5_000, qty: n * CONTRACT },
  ...{ taker: n % 2 ? "yes" : "no", block: false },
})
const traded = (n: number, ticker = TICKER): MarketEvent => ({
  ...{ type: "print", print: print(n, ticker), seenTs: n },
})
const index = (id: string, seenTs: number): MarketEvent => ({
  ...{ type: "index", index: id, ts: seenTs - 200, value: 3_000, seenTs },
})
const gap = (stream: "book" | "trades", seenTs: number): MarketEvent => ({
  ...{ type: "gap", stream, tickers: [TICKER], seenTs },
})
const complete = (seenTs: number): MarketEvent => ({
  ...{ type: "complete", tickers: [TICKER], seenTs },
})

const setUp = () => {
  let book: Book | null = null
  const live = new LiveInputs({
    book: (ticker) => (ticker === TICKER ? book : null),
    indexOf: (ticker) => (ticker === TICKER ? "ETHUSD_RTI" : null),
  })
  const hear = (...events: MarketEvent[]): void => {
    for (const event of events) live.hear(event)
  }
  return {
    live,
    hear,
    setBook: (next: Book | null): void => {
      book = next
    },
  }
}

describe("what the feed has brought of a market", () => {
  it("has the trades with their sizes and sides, and the age of each input", () => {
    const { live, hear, setBook } = setUp()
    setBook({ ticker: TICKER, ts: 90, bids: [], asks: [] })
    hear(complete(1), traded(3), traded(5), traded(6, OTHER))
    hear(index("ETHUSD_RTI", 60), index("BRTI", 99))
    expect(live.marketOf(TICKER, 100)).toEqual({
      book: { ticker: TICKER, ts: 90, bids: [], asks: [] },
      prints: [print(3), print(5)],
      arePrintsWhole: true,
      ages: { book: 10, prints: 95, index: 40 },
    })
  })

  it("says of a market that it never heard of that nothing is known", () => {
    expect(setUp().live.marketOf("KXXRP15M-X", 100)).toEqual({
      ...{ book: null, prints: [], arePrintsWhole: false },
      ages: { book: null, prints: null, index: null },
    })
  })

  it("says that trades are missing from a gap on, and begins anew with the next whole stretch", () => {
    const { live, hear } = setUp()
    hear(complete(1), traded(2), gap("trades", 3), traded(4))
    expect(live.marketOf(TICKER, 5)).toMatchObject({ arePrintsWhole: false })
    hear(complete(6), traded(7))
    expect(live.marketOf(TICKER, 8)).toMatchObject({
      ...{ arePrintsWhole: true, prints: [print(7)] },
    })
  })

  it("keeps the trades when only the book broke, and the book is the connection's to hide", () => {
    const { live, hear } = setUp()
    hear(complete(1), traded(2), gap("book", 3))
    expect(live.marketOf(TICKER, 4)).toMatchObject({
      ...{ book: null, arePrintsWhole: true, prints: [print(2)] },
    })
  })

  it("keeps the newest state and no queue, however many events come", () => {
    const { live, hear } = setUp()
    hear(complete(0))
    for (let n = 1; n <= 10_000; n++) hear(traded(n))
    const { prints } = live.marketOf(TICKER, 10_000)
    expect(prints).toHaveLength(PRINTS_KEPT)
    expect(prints.at(-1)).toEqual(print(10_000))
  })

  it("hands out a list that later trades do not change", () => {
    const { live, hear } = setUp()
    hear(complete(0), traded(1))
    const before = live.marketOf(TICKER, 1)
    hear(traded(2))
    expect(before.prints).toEqual([print(1)])
  })

  it("names the newest event about a market, or of its own index", () => {
    const { live, hear } = setUp()
    expect(live.triggerOf(TICKER)).toBeNull()
    hear(traded(5))
    expect(live.triggerOf(TICKER)).toEqual({ type: "print", seenTs: 5 })
    hear(index("BRTI", 7))
    expect(live.triggerOf(TICKER)).toEqual({ type: "print", seenTs: 5 })
    hear(index("ETHUSD_RTI", 8))
    expect(live.triggerOf(TICKER)).toEqual({ type: "index", seenTs: 8 })
    hear(gap("book", 9))
    expect(live.triggerOf(TICKER)).toEqual({ type: "gap", seenTs: 9 })
  })

  it("takes a market's facts and its minute bars for no news of it", () => {
    const { live, hear } = setUp()
    hear(complete(1), traded(3))
    const before = live.marketOf(TICKER, 100)
    hear({
      ...{ type: "minute", ticker: TICKER, seenTs: 7 },
      bar: {
        ...{ endTs: 6, bid: 4_000, ask: 5_000 },
        ...{ price: null, qty: 0, openInterest: null },
      },
    })
    hear({
      ...{ type: "facts", ticker: TICKER, ts: 8, seenTs: 8 },
      facts: {
        ...{ kind: "updown", openTs: 0, closeTs: 900_000 },
        ...{ floorStrike: 3_000, capStrike: null, floorInclusive: true },
        ...{ bands: [], fees: { kind: "quadratic", multiplier: 1 } },
        ...{ decimals: 2, index: "ETHUSD_RTI", averageSeconds: 60 },
        ...{ listedTs: null, seriesSinceTs: null },
        ...{ eventStrikes: null, before: null },
      },
    })
    expect(live.marketOf(TICKER, 100)).toEqual(before)
    expect(live.triggerOf(TICKER)).toEqual({ type: "print", seenTs: 3 })
  })

  it("forgets a market that nobody follows any more", () => {
    const { live, hear } = setUp()
    hear(complete(1), traded(2), { type: "end", ticker: TICKER, seenTs: 3 })
    expect(live.marketOf(TICKER, 4)).toMatchObject({
      ...{ prints: [], arePrintsWhole: false },
    })
  })

  it("knows which events are about one market", () => {
    expect(tickerOf(traded(1))).toBe(TICKER)
    expect(tickerOf(index("BRTI", 1))).toBeNull()
    expect(tickerOf(gap("book", 1))).toBeNull()
    expect(tickerOf({ type: "end", ticker: TICKER, seenTs: 1 })).toBe(TICKER)
    // No rule with a pace sees these two: they wake none, and are not counted.
    const facts = { type: "facts", ticker: TICKER, ts: 1, seenTs: 1 }
    expect(tickerOf(facts as MarketEvent)).toBeNull()
    const minute = { type: "minute", ticker: TICKER, seenTs: 1 }
    expect(tickerOf(minute as MarketEvent)).toBeNull()
  })
})
