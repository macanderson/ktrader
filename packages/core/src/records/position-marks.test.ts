import { describe, expect, it } from "vitest"

import { SIGNAL_GENESIS, type SignalEntry, type SignalLine } from "../bot"
import type { Side } from "../market"
import { WAITING_AT_TARGET } from "../orders"
import { CENT, CONTRACT } from "../units"
import { bothSides, edgesOf, entrySeen, strikeGap } from "./position-marks"

describe("edgesOf", () => {
  const spec = { floorStrike: 94_000, capStrike: null, floorInclusive: true }

  it("is the strike of a market, with the rule of a level that pays only above it", () => {
    expect(edgesOf(spec)).toEqual({ floor: 94_000, cap: null })
    expect(edgesOf({ ...spec, floorInclusive: false })).toEqual({
      floor: 94_000,
      cap: null,
      floorInclusive: false,
    })
  })

  it("is nothing for a market without a strike", () => {
    expect(edgesOf({ ...spec, floorStrike: null })).toBeNull()
  })
})

describe("strikeGap", () => {
  it("is above the price to beat by the dollars and the part of it", () => {
    expect(strikeGap(94_500, { floor: 94_000, cap: null })).toEqual({
      level: 94_000,
      dollars: 500,
      share: 500 / 94_000,
      side: "yes",
    })
  })

  it("is below zero, and NO's, under the level", () => {
    expect(strikeGap(93_900, { floor: 94_000, cap: null })).toMatchObject({
      dollars: -100,
      side: "no",
    })
  })

  it("counts a price on the price to beat for YES, and one on an hourly level for NO", () => {
    expect(strikeGap(94_000, { floor: 94_000, cap: null })).toMatchObject({
      dollars: 0,
      share: 0,
      side: "yes",
    })
    const level = { floor: 94_000, cap: null, floorInclusive: false }
    expect(strikeGap(94_000, level)).toMatchObject({ dollars: 0, side: "no" })
    expect(strikeGap(94_000.01, level)?.side).toBe("yes")
  })

  it("goes by the nearer edge of a range, and is YES's inside it", () => {
    const range = { floor: 94_000, cap: 94_250 }
    expect(strikeGap(94_200, range)).toMatchObject({
      level: 94_250,
      dollars: -50,
      side: "yes",
    })
    expect(strikeGap(94_300, range)).toMatchObject({
      level: 94_250,
      dollars: 50,
      side: "no",
    })
    expect(strikeGap(93_000, range)).toMatchObject({
      level: 94_000,
      dollars: -1_000,
      side: "no",
    })
  })

  it("is YES's below a cap that stands alone", () => {
    expect(strikeGap(90_000, { floor: null, cap: 91_000 })).toMatchObject({
      level: 91_000,
      dollars: -1_000,
      side: "yes",
    })
  })

  it("says nothing without a price or without an edge", () => {
    expect(strikeGap(null, { floor: 94_000, cap: null })).toBeNull()
    expect(strikeGap(Number.NaN, { floor: 94_000, cap: null })).toBeNull()
    expect(strikeGap(94_000, { floor: null, cap: null })).toBeNull()
    expect(strikeGap(94_000, { floor: 0, cap: null })).toBeNull()
  })
})

describe("bothSides", () => {
  const book = {
    bids: [
      { price: 62 * CENT, qty: 300 * CONTRACT },
      { price: 61 * CENT, qty: 100 * CONTRACT },
    ],
    asks: [
      { price: 64 * CENT, qty: 50 * CONTRACT },
      { price: 65 * CENT, qty: 20 * CONTRACT },
      { price: 70 * CENT, qty: 10 * CONTRACT },
    ],
  }

  it("has YES as the book lists it", () => {
    expect(bothSides(book).yes).toEqual({
      bid: 62 * CENT,
      ask: 64 * CENT,
      bids: { levels: 2, qty: 400 * CONTRACT },
      asks: { levels: 3, qty: 80 * CONTRACT },
    })
  })

  it("has NO as the same orders from the other end", () => {
    expect(bothSides(book).no).toEqual({
      bid: 36 * CENT,
      ask: 38 * CENT,
      bids: { levels: 3, qty: 80 * CONTRACT },
      asks: { levels: 2, qty: 400 * CONTRACT },
    })
  })

  it("adds what a shortened book leaves out", () => {
    const { yes } = bothSides({
      ...book,
      rest: {
        bids: { levels: 4, qty: 900 * CONTRACT },
        asks: { levels: 0, qty: 0 },
      },
    })
    expect(yes.bids).toEqual({ levels: 6, qty: 1_300 * CONTRACT })
    expect(yes.asks).toEqual({ levels: 3, qty: 80 * CONTRACT })
  })

  it("has no price where nobody waits", () => {
    expect(bothSides({ bids: [], asks: book.asks })).toMatchObject({
      yes: { bid: null, ask: 64 * CENT, bids: { levels: 0, qty: 0 } },
      no: { bid: 36 * CENT, ask: null, asks: { levels: 0, qty: 0 } },
    })
  })
})

describe("entrySeen", () => {
  const TICKER = "KXBTC15M-26DEC281215-15"
  const entries = (lines: SignalLine[]): SignalEntry[] =>
    lines.map((line, at) => ({
      seq: at + 1,
      prev: SIGNAL_GENESIS,
      hash: SIGNAL_GENESIS,
      line,
    }))
  const signal = (
    side: Side,
    index: number | null,
    over: {
      ts?: number
      qty?: number
      ticker?: string
      refused?: boolean
      reason?: string
    } = {}
  ): SignalLine => ({
    ...{ kind: "signal", runId: "run", side, index },
    ts: over.ts ?? 1_000,
    ticker: over.ticker ?? TICKER,
    closeTs: 900_000,
    reason: over.reason ?? "",
    quote: { ts: 0, bid: null, bidQty: 0, ask: null, askQty: 0 },
    book: null,
    model: null,
    blended: null,
    order: over.refused
      ? null
      : {
          clientId: "order",
          book: side === "yes" ? "bid" : "ask",
          price: 50 * CENT,
          qty: (over.qty ?? 1) * CONTRACT,
          expiresTs: null,
        },
    refused: over.refused ? "A limit said no." : null,
  })
  const fill = (of: number, qty: number): SignalLine => ({
    ...{ kind: "fill", ts: 2_000, signal: of, clientId: "order" },
    ...{ price: 50 * CENT, qty: qty * CONTRACT, fee: 0, maker: false },
    fillTs: 2_000,
  })
  const ended = (of: number, filled: number): SignalLine => ({
    ...{ kind: "order", ts: 3_000, signal: of, clientId: "order" },
    ...{ status: "canceled", filledQty: filled * CONTRACT, error: null },
  })
  const bought = { ticker: TICKER, side: "yes" } as const

  it("is the coin's price at the buy", () => {
    expect(entrySeen(entries([signal("yes", 94_120.5)]), bought)).toEqual({
      spot: 94_120.5,
      ts: 1_000,
    })
  })

  it("takes no sale of NO that waits at its target for a buy of YES", () => {
    const sale = signal("yes", 90_000, { reason: WAITING_AT_TARGET })
    expect(entrySeen(entries([sale, fill(1, 2)]), bought)).toBeNull()
    expect(
      entrySeen(entries([sale, fill(1, 2), signal("yes", 88_000)]), bought)
    ).toEqual({ spot: 88_000, ts: 1_000 })
  })

  it("averages several buys by the contracts that each brought", () => {
    const lines = entries([
      signal("yes", 94_000, { qty: 10 }),
      signal("yes", 94_400, { ts: 5_000, qty: 10 }),
      fill(1, 3),
      fill(2, 1),
    ])
    expect(entrySeen(lines, bought)).toEqual({ spot: 94_100, ts: 1_000 })
  })

  it("reads the lines in any order", () => {
    const lines = entries([
      signal("yes", 94_000, { qty: 10 }),
      signal("yes", 94_400, { ts: 5_000, qty: 10 }),
      fill(1, 3),
      ended(1, 3),
      fill(2, 1),
    ])
    expect(entrySeen(lines.toReversed(), bought)?.spot).toBe(94_100)
  })

  it("leaves out an order that ended without a fill", () => {
    const lines = entries([
      signal("yes", 90_000),
      signal("yes", 94_400, { ts: 5_000 }),
      ended(1, 0),
    ])
    expect(entrySeen(lines, bought)).toEqual({ spot: 94_400, ts: 5_000 })
  })

  it("goes by what an order says it filled when its fills are cut off", () => {
    const lines = entries([
      signal("yes", 94_000, { qty: 10 }),
      signal("yes", 94_400, { ts: 5_000, qty: 10 }),
      ended(1, 3),
      ended(2, 1),
    ])
    expect(entrySeen(lines, bought)?.spot).toBe(94_100)
  })

  it("knows nothing of the other side, another market, a refusal or a buy without a price", () => {
    const lines = entries([
      signal("no", 94_000),
      signal("yes", 94_000, { ticker: "KXBTC15M-26DEC281230-30" }),
      signal("yes", 94_000, { refused: true }),
      signal("yes", null),
    ])
    expect(entrySeen(lines, bought)).toBeNull()
  })
})
