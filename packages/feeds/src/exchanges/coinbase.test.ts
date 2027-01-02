import { describe, expect, it } from "vitest"

import { coinbaseFuture, coinbaseSpot, MOST_LEVELS } from "./coinbase"

// Made-up prices in the exact shape Coinbase sends.
const T = Date.UTC(2027, 0, 5, 14, 30, 0, 123)
const TIME = "2027-01-05T14:30:00.123456Z"
const spot = (type: string, more: object = {}) => ({
  type,
  product_id: "BTC-USD",
  time: TIME,
  ...more,
})
const snapshot = spot("snapshot", {
  time: undefined,
  bids: [
    ["61000.10", "0.5"],
    ["60999.00", "2"],
  ],
  asks: [
    ["61000.20", "0.25"],
    ["61001.00", "1"],
  ],
})
const change = (...changes: string[][]) => spot("l2update", { changes })
const match = (trade_id: number, more: object = {}) =>
  spot("match", {
    trade_id,
    side: "sell",
    size: "0.01",
    price: "61000.20",
    ...more,
  })

describe("Coinbase Exchange", () => {
  it("asks for the channels that need no key", () => {
    expect(
      coinbaseSpot("BTC-USD").subscribe.map((s) => JSON.parse(s) as unknown)
    ).toEqual([
      {
        type: "subscribe",
        product_ids: ["BTC-USD"],
        channels: ["level2_batch", "matches", "heartbeat"],
      },
    ])
  })

  it("keeps the best prices through changes of the book", () => {
    const read = coinbaseSpot("BTC-USD").reader()
    expect(read(change(["buy", "1", "1"]))).toEqual([])
    expect(read(snapshot)).toEqual([
      {
        kind: "quote",
        ts: null,
        sentTs: null,
        bid: 61000.1,
        bidQty: 0.5,
        ask: 61000.2,
        askQty: 0.25,
      },
    ])
    expect(read(change(["buy", "61000.15", "3"]))).toMatchObject([
      { ts: T, bid: 61000.15, bidQty: 3 },
    ])
    // The best ones go, and the next ones are the best.
    expect(
      read(
        change(
          ["buy", "61000.15", "0"],
          ["buy", "61000.10", "0"],
          ["sell", "61000.20", "0.00000000"]
        )
      )
    ).toMatchObject([{ bid: 60999, bidQty: 2, ask: 61001, askQty: 1 }])
  })

  it("finds the best prices again after a jump, with one look through the book", () => {
    const read = coinbaseSpot("BTC-USD").reader()
    const level = (i: number) => String(61_000 - i * 0.01)
    const all = Array.from({ length: 30_000 }, (_, i) => level(i))
    read({
      ...snapshot,
      bids: all.map((price) => [price, "1"]),
    })
    const taken = all.slice(0, 20_000).map((price) => ["buy", price, "0"])
    const before = process.cpuUsage()
    const [quote] = read(change(...taken, ["buy", level(19_999), "3"]))
    const { user, system } = process.cpuUsage(before)
    expect(quote).toMatchObject({ bid: Number(level(19_999)), bidQty: 3 })
    // Below 30 ms. A look for each level that goes takes seconds.
    expect((user + system) / 1_000).toBeLessThan(500)
  })

  it("says nothing while the book is crossed or a side is empty", () => {
    const read = coinbaseSpot("BTC-USD").reader()
    read(snapshot)
    expect(read(change(["buy", "61005", "1"]))).toEqual([])
    expect(
      read(
        change(
          ["buy", "61005", "0"],
          ["sell", "61000.20", "0"],
          ["sell", "61001.00", "0"]
        )
      )
    ).toEqual([])
  })

  it("reads a trade, and turns the maker's side into the taker's", () => {
    const read = coinbaseSpot("BTC-USD").reader()
    expect(
      read(spot("last_match", { trade_id: 6, price: "1", size: "1" }))
    ).toEqual([])
    expect(read(match(7))).toEqual([
      {
        kind: "trade",
        ts: T,
        tsUs: 456,
        sentTs: null,
        id: "7",
        price: 61000.2,
        qty: 0.01,
        taker: "buy",
      },
    ])
    expect(read(match(9))).toMatchObject([{ kind: "missed" }, { id: "9" }])
  })

  it("starts again after a refusal or a change that it cannot read", () => {
    const read = coinbaseSpot("BTC-USD").reader()
    expect(read({ type: "error", message: "no such channel" })).toEqual([
      { kind: "restart", reason: "Coinbase refused: no such channel" },
    ])
    read(snapshot)
    expect(read(change(["buy", "what", "1"]))).toMatchObject([
      { kind: "restart" },
    ])
    expect(read(change(["left", "1", "1"]))).toMatchObject([
      { kind: "restart" },
    ])
  })

  it("does not let a book grow without end", () => {
    const read = coinbaseSpot("BTC-USD").reader()
    read(snapshot)
    const levels = Array.from({ length: MOST_LEVELS }, (_, i) => [
      "buy",
      `${i / 100}`,
      "1",
    ])
    expect(read(spot("l2update", { changes: levels }))).toMatchObject([
      { kind: "restart" },
    ])
  })

  it.each([
    null,
    7,
    "text",
    {},
    { type: "l2update" },
    spot("heartbeat"),
    { ...match(1), product_id: "ETH-USD" },
  ])("ignores %j", (message) => {
    expect(coinbaseSpot("BTC-USD").reader()(message)).toEqual([])
  })
})

describe("Coinbase Derivatives", () => {
  const PRODUCT = "BIP-20DEC30-CDE"
  const from = (sequence_num: number, channel: string, event: object) => ({
    channel,
    timestamp: "2027-01-05T14:30:00.130987654Z",
    sequence_num,
    events: [event],
  })
  const book = (
    seq: number,
    type: string,
    ...levels: [string, string, string][]
  ) =>
    from(seq, "l2_data", {
      type,
      product_id: PRODUCT,
      updates: levels.map(([side, price_level, new_quantity]) => ({
        side,
        price_level,
        new_quantity,
        event_time: TIME,
      })),
    })
  const whole = book(
    0,
    "snapshot",
    ["bid", "61000", "10"],
    ["offer", "61005", "20"]
  )
  const trades = (seq: number, type: string) =>
    from(seq, "market_trades", {
      type,
      trades: [
        {
          product_id: PRODUCT,
          trade_id: "15",
          price: "61005",
          size: "2",
          time: TIME,
          side: "BUY",
        },
      ],
    })

  it("reads the best prices, with the time of the change and of the message", () => {
    const read = coinbaseFuture(PRODUCT).reader()
    expect(read(whole)).toMatchObject([
      { ts: null, sentTs: T + 7, bid: 61000, ask: 61005 },
    ])
    expect(read(book(1, "update", ["bid", "61000", "4"]))).toEqual([
      {
        kind: "quote",
        ts: T,
        tsUs: 456,
        sentTs: T + 7,
        sentUs: 987,
        bid: 61000,
        bidQty: 4,
        ask: 61005,
        askQty: 20,
      },
    ])
  })

  it("takes the newest change of a message for its time, to the microsecond", () => {
    const read = coinbaseFuture(PRODUCT).reader()
    read(whole)
    const message = book(1, "update", ["bid", "61000", "4"], ["bid", "1", "4"])
    const { updates } = message.events[0] as { updates: object[] }
    Object.assign(updates[1] ?? {}, {
      event_time: TIME.replace(/\.\d+Z/, ".123789Z"),
    })
    expect(read(message)).toMatchObject([{ ts: T, tsUs: 789 }])
  })

  it("reads new trades and not those from before it came", () => {
    const read = coinbaseFuture(PRODUCT).reader()
    expect(read(trades(0, "snapshot"))).toEqual([])
    expect(read(trades(1, "update"))).toEqual([
      {
        kind: "trade",
        ts: T,
        tsUs: 456,
        sentTs: T + 7,
        sentUs: 987,
        id: "15",
        price: 61005,
        qty: 2,
        taker: "sell",
      },
    ])
  })

  it("starts again when a message is missing, whatever its channel", () => {
    const read = coinbaseFuture(PRODUCT).reader()
    read(whole)
    read(from(1, "heartbeats", {}))
    expect(read(book(3, "update", ["bid", "61000", "4"]))).toEqual([
      { kind: "restart", reason: "Messages are missing." },
    ])
  })
})
