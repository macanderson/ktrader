import { describe, expect, it } from "vitest"
import type { Book, LiveEvent, Print, Quote } from "@ktrader/core"
import { createConflator } from "./conflate"
import { encodeEvent, STREAM_PREAMBLE } from "./sse"
import type { PrintsEvent } from "./tape"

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
    const say = (completeFrom: PrintsEvent["completeFrom"], id?: string) => {
      const prints = id === undefined ? [] : [print(id)]
      const event: PrintsEvent = { type: "prints", prints, completeFrom }
      merged.push(event)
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
