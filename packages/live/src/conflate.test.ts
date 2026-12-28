import { describe, expect, it } from "vitest"
import type { Book, CompleteFrom, LiveEvent, Print, Quote } from "@ktrader/core"
import { createConflator } from "./conflate"
import { encodeEvent, STREAM_PREAMBLE } from "./sse"

const quote = (ticker: string, bid: number): Quote => ({
  ticker,
  ts: 1,
  bid,
  bidQty: 100,
  ask: bid + 100,
  askQty: 100,
  last: null,
})
const print = (id: string): Print => ({
  id,
  ticker: "A",
  ts: 1,
  price: 5000,
  qty: 100,
  taker: "yes",
  block: false,
})
const book = (ts: number): Book => ({ ticker: "A", ts, bids: [], asks: [] })
/** A book with `levels` prices on each side, one cent apart, 1 contract each. */
const deepBook = (ticker: string, levels: number): Book => ({
  ticker,
  ts: 1,
  bids: Array.from({ length: levels }, (_, i) => ({
    price: 5_000 - i * 100,
    qty: 100,
  })),
  asks: Array.from({ length: levels }, (_, i) => ({
    price: 5_100 + i * 100,
    qty: 100,
  })),
})
const tick = (value: number): LiveEvent => ({
  type: "index",
  tick: { ts: value, value, source: "official" },
})

describe("createConflator", () => {
  it("keeps the latest price per market and every trade and index reading", () => {
    const merged = createConflator()
    merged.push({ type: "quotes", quotes: [quote("A", 5000), quote("B", 100)] })
    merged.push(tick(1))
    merged.push({ type: "prints", prints: [print("1")] })
    merged.push({ type: "book", book: book(1) })
    merged.push({ type: "quotes", quotes: [quote("A", 5100)] })
    merged.push(tick(2))
    merged.push({ type: "book", book: book(2) })
    merged.push({ type: "prints", prints: [print("2"), print("3")] })

    expect(merged.drain()).toEqual([
      tick(1),
      tick(2),
      { type: "quotes", quotes: [quote("A", 5100), quote("B", 100)] },
      { type: "book", book: book(2) },
      { type: "prints", prints: [print("1"), print("2"), print("3")] },
    ])
  })

  it("says that a price still stands only now and then, and passes on a change at once", () => {
    const merged = createConflator()
    const at = (ts: number, bid = 5_000): LiveEvent => ({
      type: "quotes",
      quotes: [{ ...quote("A", bid), ts }],
    })
    const after = (event: LiveEvent) => {
      merged.push(event)
      return merged.drain()
    }
    expect(after(at(1_000))).toEqual([at(1_000)])
    expect(after(at(1_250))).toEqual([])
    expect(after(at(1_749))).toEqual([])
    expect(after(at(1_750))).toEqual([at(1_750)])
    // In a quiet market the next word comes a second later, give or take a little.
    expect(after(at(2_740))).toEqual([at(2_740)])
    expect(after(at(2_800, 5_100))).toEqual([at(2_800, 5_100)])
    expect(after(at(2_900))).toEqual([at(2_900)])
  })

  it("starts empty again after each drain and never changes what it handed out", () => {
    const merged = createConflator()
    merged.push({ type: "prints", prints: [print("1")] })
    const sent = merged.drain()
    merged.push({ type: "prints", prints: [print("2")] })
    expect(sent).toEqual([{ type: "prints", prints: [print("1")] }])
    expect(merged.drain()).toEqual([{ type: "prints", prints: [print("2")] }])
    expect(merged.drain()).toEqual([])
  })

  it("passes on from when the trades are complete, the latest word per contract", () => {
    const merged = createConflator()
    const say = (completeFrom: CompleteFrom, id?: string) => {
      const prints = id === undefined ? [] : [print(id)]
      merged.push({ type: "prints", prints, completeFrom })
    }
    say({ A: 1, B: 1 })
    say({ A: 5 }, "1")
    expect(merged.drain()).toEqual([
      { type: "prints", prints: [print("1")], completeFrom: { A: 5, B: 1 } },
    ])
    // Even without a trade it is worth an event, but only once.
    say({ B: 7 })
    expect(merged.drain()).toEqual([
      { type: "prints", prints: [], completeFrom: { B: 7 } },
    ])
    expect(merged.drain()).toEqual([])
  })

  it("passes on when the trades were last read, the latest word per contract", () => {
    const merged = createConflator()
    merged.push({ type: "prints", prints: [], readAt: { A: 1, B: 1 } })
    merged.push({ type: "prints", prints: [print("1")], readAt: { A: 5 } })
    expect(merged.drain()).toEqual([
      { type: "prints", prints: [print("1")], readAt: { A: 5, B: 1 } },
    ])
    // A read that found nothing is worth an event too, but only once.
    merged.push({ type: "prints", prints: [], readAt: { B: 9 } })
    expect(merged.drain()).toEqual([
      { type: "prints", prints: [], readAt: { B: 9 } },
    ])
    expect(merged.drain()).toEqual([])
  })

  it("hands out every price of a book unless told how many", () => {
    const merged = createConflator()
    const full = deepBook("A", 40)
    merged.push({ type: "book", book: full })
    expect(merged.drain()).toEqual([{ type: "book", book: full }])
  })

  it("cuts each book to its best prices and says what is left out", () => {
    const merged = createConflator({ bookLevels: 25 })
    const [deep, shallow] = [deepBook("A", 40), deepBook("B", 25)]
    merged.push({ type: "book", book: deepBook("A", 60) })
    merged.push({ type: "book", book: deep })
    merged.push({ type: "book", book: shallow })
    const rest = { levels: 15, qty: 1_500 }
    expect(merged.drain()).toEqual([
      {
        type: "book",
        book: {
          ticker: "A",
          ts: 1,
          bids: deep.bids.slice(0, 25),
          asks: deep.asks.slice(0, 25),
          rest: { bids: rest, asks: rest },
        },
      },
      // A book that fits is sent as it is, without a word about a rest.
      { type: "book", book: shallow },
    ])
    // The book it was given stays whole, for whoever else holds it.
    expect(deep.bids).toHaveLength(40)
  })

  it("puts hello first, markets next and bye last whatever the arrival order", () => {
    const merged = createConflator()
    merged.push({ type: "bye", reason: "lifetime" })
    merged.push({ type: "quotes", quotes: [quote("A", 5000)] })
    merged.push({ type: "markets", markets: [] })
    merged.push({ type: "hello", mode: "poll", now: 0, lifetimeMs: 1 })
    expect(merged.drain().map((event) => event.type)).toEqual([
      "hello",
      "markets",
      "quotes",
      "bye",
    ])
  })
})

describe("encodeEvent", () => {
  it("stays on one data line even when text contains line breaks", () => {
    const text = encodeEvent({ type: "bye", reason: "two\nlines" })
    expect(text).toBe(
      'event: bye\ndata: {"type":"bye","reason":"two\\nlines"}\n\n'
    )
  })

  it("opens with enough bytes for Safari to start reading", () => {
    expect(STREAM_PREAMBLE.length).toBeGreaterThan(1024)
    expect(STREAM_PREAMBLE.endsWith("\n\n")).toBe(true)
  })
})
