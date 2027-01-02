import { describe, expect, it } from "vitest"

import { bitstamp, bitstampSpot } from "./bitstamp"
import { kraken, krakenSpot } from "./kraken"

// Made-up prices in the exact shape each exchange sends.
const krakenTicker = (over: object = {}) => ({
  channel: "ticker",
  type: "update",
  data: [
    {
      symbol: "BTC/USD",
      bid: 61000.1,
      bid_qty: 0.5,
      ask: 61000.2,
      ask_qty: 0.25,
      last: 61000.2,
      volume: 1000,
      timestamp: "2027-01-05T14:30:00.123456Z",
      ...over,
    },
  ],
})

describe("kraken", () => {
  it("asks for every change of the best price", () => {
    expect(kraken.subscribe.map((s) => JSON.parse(s) as unknown)).toEqual([
      {
        method: "subscribe",
        params: {
          channel: "ticker",
          symbol: ["BTC/USD"],
          event_trigger: "bbo",
        },
      },
    ])
  })

  it("reads the best prices and the last trade", () => {
    expect(kraken.read(krakenTicker())).toEqual({
      kind: "book",
      ts: Date.UTC(2027, 0, 5, 14, 30, 0, 123),
      tsUs: 456,
      bid: 61000.1,
      ask: 61000.2,
      last: 61000.2,
    })
    expect(kraken.read(krakenTicker({ last: undefined }))).toMatchObject({
      last: null,
    })
  })

  it.each([
    ["2027-01-05T14:30:00.123456Z", 456],
    ["2027-01-05T14:30:00.12345Z", 450],
    ["2027-01-05T14:30:00.12Z", 0],
    ["2027-01-05T14:30:00Z", 0],
  ])("reads the microseconds of %s", (timestamp, tsUs) => {
    expect(kraken.read(krakenTicker({ timestamp }))).toMatchObject({ tsUs })
  })

  it.each([{ bid: undefined }, { ask: null }, { timestamp: "soon" }])(
    "ignores a ticker without %o",
    (over) => {
      expect(kraken.read(krakenTicker(over))).toBeNull()
    }
  )

  it("says when the engine is not matching orders", () => {
    const status = (system: string) => ({
      channel: "status",
      type: "update",
      data: [{ system, api_version: "v2" }],
    })
    expect(kraken.read(status("online"))).toEqual({
      kind: "status",
      halted: null,
    })
    expect(kraken.read(status("maintenance"))).toEqual({
      kind: "status",
      halted: "maintenance",
    })
  })

  it("starts again when the subscription is refused", () => {
    expect(
      kraken.read({
        method: "subscribe",
        success: false,
        error: "Currency pair not supported",
      })
    ).toEqual({ kind: "restart", reason: "Currency pair not supported" })
  })

  it.each([
    { channel: "heartbeat" },
    { method: "subscribe", success: true, result: { channel: "ticker" } },
    null,
    "text",
    [],
    { channel: "ticker" },
  ])("ignores %o", (message) => {
    expect(kraken.read(message)).toBeNull()
  })
})

describe("bitstamp", () => {
  const book = (bids: unknown, asks: unknown) => ({
    event: "data",
    channel: "order_book_btcusd",
    data: {
      timestamp: "1799159400",
      microtimestamp: "1799159400123456",
      bids,
      asks,
    },
  })

  it("asks for the order book and the trades", () => {
    expect(bitstamp.subscribe.map((s) => JSON.parse(s) as unknown)).toEqual([
      { event: "bts:subscribe", data: { channel: "order_book_btcusd" } },
      { event: "bts:subscribe", data: { channel: "live_trades_btcusd" } },
    ])
  })

  it("takes the best level of each side", () => {
    expect(
      bitstamp.read(
        book(
          [
            ["61000.10", "0.5"],
            ["61000.00", "1"],
          ],
          [
            ["61000.90", "0.5"],
            ["61001.00", "1"],
          ]
        )
      )
    ).toEqual({
      kind: "book",
      ts: 1799159400123,
      tsUs: 456,
      bid: 61000.1,
      ask: 61000.9,
      last: null,
    })
  })

  it("ignores a book with an empty side", () => {
    expect(bitstamp.read(book([], [["61000.90", "0.5"]]))).toBeNull()
    expect(bitstamp.read(book([["", "0.5"]], [["61000.90", "1"]]))).toBeNull()
  })

  it("reads a trade", () => {
    expect(
      bitstamp.read({
        event: "trade",
        channel: "live_trades_btcusd",
        data: {
          id: 1,
          price: 61000.5,
          price_str: "61000.50",
          amount_str: "0.01",
          type: 0,
          microtimestamp: "1799159401000000",
        },
      })
    ).toEqual({
      kind: "trade",
      ts: 1799159401000,
      tsUs: 0,
      price: 61000.5,
    })
  })

  it("starts again when asked to, or when refused", () => {
    const say = (event: string) =>
      bitstamp.read({ event, channel: "", data: "" })
    expect(say("bts:request_reconnect")).toMatchObject({ kind: "restart" })
    expect(say("bts:error")).toMatchObject({ kind: "restart" })
    expect(say("bts:subscription_succeeded")).toBeNull()
  })
})

describe("the other coins", () => {
  it("asks Kraken for the pair it was made for and reads it the same way", () => {
    const ether = krakenSpot("ETH/USD")
    expect(ether.subscribe.map((s) => JSON.parse(s) as unknown)).toEqual([
      {
        method: "subscribe",
        params: {
          channel: "ticker",
          symbol: ["ETH/USD"],
          event_trigger: "bbo",
        },
      },
    ])
    expect(
      ether.read(krakenTicker({ symbol: "ETH/USD", bid: 3000.1, ask: 3000.2 }))
    ).toMatchObject({ kind: "book", bid: 3000.1, ask: 3000.2 })
    expect(ether).toMatchObject({ id: "kraken", url: kraken.url })
  })

  it("asks Bitstamp for the pair it was made for and reads it the same way", () => {
    const solana = bitstampSpot("solusd")
    expect(solana.subscribe.map((s) => JSON.parse(s) as unknown)).toEqual([
      { event: "bts:subscribe", data: { channel: "order_book_solusd" } },
      { event: "bts:subscribe", data: { channel: "live_trades_solusd" } },
    ])
    expect(
      solana.read({
        event: "data",
        channel: "order_book_solusd",
        data: {
          microtimestamp: "1799159400123456",
          bids: [["150.10", "5"]],
          asks: [["150.20", "5"]],
        },
      })
    ).toEqual({
      kind: "book",
      ts: 1799159400123,
      tsUs: 456,
      bid: 150.1,
      ask: 150.2,
      last: null,
    })
    expect(solana).toMatchObject({ id: "bitstamp", url: bitstamp.url })
  })
})
