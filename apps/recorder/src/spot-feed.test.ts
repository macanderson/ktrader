import type { Exchange } from "@ktrader/feeds/exchanges/exchange"
import { fakeSockets } from "@ktrader/feeds/exchanges/fake-socket"
import type { FakeSocket } from "@ktrader/feeds/exchanges/fake-socket"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { COINS, SPOT_STREAM } from "./families"
import type { Coin } from "./families"
import type { Line } from "./format"
import { restartGapId } from "./journal"
import { ForbiddenSourceError } from "./sources"
import { SpotFeed } from "./spot-feed"
import { only } from "./testing/files"

const START = Date.parse("2027-01-05T17:00:00Z")
const KRAKEN = "wss://ws.kraken.com/v2"
const BITSTAMP = "wss://ws.bitstamp.net"

// Made-up prices in the exact shape each exchange sends.
const krakenTicker = (
  symbol: string,
  bid: number,
  ask: number,
  last = ask
) => ({
  channel: "ticker",
  type: "update",
  data: [
    {
      symbol,
      bid,
      ask,
      last,
      timestamp: new Date(Date.now() - 20).toISOString(),
    },
  ],
})
const krakenStatus = (system: string) => ({
  channel: "status",
  type: "update",
  data: [{ system, api_version: "v2" }],
})
const bitstampBook = (pair: string, bid: string, ask: string) => ({
  event: "data",
  channel: `order_book_${pair}`,
  data: {
    microtimestamp: `${(Date.now() - 30) * 1_000}`,
    bids: [[bid, "1"]],
    asks: [[ask, "1"]],
  },
})
const bitstampTrade = (pair: string, price: number) => ({
  event: "trade",
  channel: `live_trades_${pair}`,
  data: { id: 1, price, microtimestamp: `${Date.now() * 1_000}` },
})

interface Running {
  feed: SpotFeed
  lines: Line[]
  made: FakeSocket[]
  /** The newest socket to an exchange that asked for a symbol. */
  socket(url: string, symbol: string): FakeSocket
  open(): void
}

const feeds: SpotFeed[] = []

function run(
  coins: readonly Coin[] = ["BTC"],
  lastSeenTs: number | null = null,
  exchanges?: (coin: Coin) => Exchange[]
): Running {
  const sockets = fakeSockets()
  const lines: Line[] = []
  const feed = new SpotFeed({
    coins,
    write: (stream, line) => {
      expect(stream).toBe(SPOT_STREAM)
      lines.push(line)
    },
    now: () => Date.now(),
    WebSocket: sockets.WebSocket,
    exchanges,
  })
  feeds.push(feed)
  feed.start(lastSeenTs)
  const opened = new Set<FakeSocket>()
  const test: Running = {
    feed,
    lines,
    made: sockets.made,
    open: () => {
      for (const socket of sockets.made) {
        if (opened.has(socket) || socket.closed) continue
        opened.add(socket)
        socket.emit("open")
      }
    },
    socket: (url, symbol) => {
      const found = sockets.made.findLast(
        (socket) =>
          socket.url === url && JSON.stringify(socket.sent).includes(symbol)
      )
      if (!found) throw new Error(`No socket to ${url} for ${symbol}`)
      return found
    },
  }
  test.open()
  return test
}

beforeEach(() => {
  vi.useFakeTimers({ now: START })
})
afterEach(() => {
  for (const feed of feeds.splice(0)) feed.stop()
  vi.useRealTimers()
})

describe("recording the best prices on Kraken and Bitstamp", () => {
  it("opens one connection for each coin on each exchange, and no other", () => {
    const test = run(COINS)
    expect(test.made.map(({ url }) => url).sort()).toEqual([
      ...Array<string>(4).fill(BITSTAMP),
      ...Array<string>(4).fill(KRAKEN),
    ])
    const asked = test.made.map(({ sent }) => JSON.stringify(sent)).join(" ")
    for (const symbol of ["BTC/USD", "ETH/USD", "SOL/USD", "XRP/USD"])
      expect(asked).toContain(symbol)
    for (const pair of ["btcusd", "ethusd", "solusd", "xrpusd"]) {
      expect(asked).toContain(`order_book_${pair}`)
      expect(asked).toContain(`live_trades_${pair}`)
    }
  })

  it("writes the best prices with the exchange's time and the time they arrived", () => {
    const test = run(["BTC", "ETH"])
    test.lines.length = 0
    test
      .socket(KRAKEN, "BTC/USD")
      .say(krakenTicker("BTC/USD", 64_000.1, 64_000.2))
    vi.advanceTimersByTime(100)
    test
      .socket(BITSTAMP, "ethusd")
      .say(bitstampBook("ethusd", "3100.10", "3100.90"))

    expect(only(test.lines, "spot")).toEqual([
      {
        t: "spot",
        ts: START - 20,
        tsUs: 0,
        seenTs: START,
        venue: "kraken",
        coin: "BTC",
        bid: 64_000.1,
        ask: 64_000.2,
        last: 64_000.2,
      },
      {
        t: "spot",
        ts: START + 70,
        tsUs: 0,
        seenTs: START + 100,
        venue: "bitstamp",
        coin: "ETH",
        bid: 3_100.1,
        ask: 3_100.9,
        last: null,
      },
    ])
  })

  it("writes a change at once, and a price that stands still once a second", () => {
    const test = run()
    const socket = test.socket(BITSTAMP, "btcusd")
    test.lines.length = 0
    // Bitstamp repeats its book several times a second.
    for (let i = 0; i < 10; i++) {
      socket.say(bitstampBook("btcusd", "64000.10", "64000.90"))
      vi.advanceTimersByTime(250)
    }
    expect(
      only(test.lines, "spot").map(({ seenTs }) => seenTs - START)
    ).toEqual([0, 1_000, 2_000])
    socket.say(bitstampBook("btcusd", "64000.20", "64000.90"))
    socket.say(bitstampTrade("btcusd", 64_000.9))
    expect(
      only(test.lines, "spot")
        .slice(3)
        .map(({ bid, last }) => [bid, last])
    ).toEqual([
      [64_000.2, null],
      [64_000.2, 64_000.9],
    ])
  })

  it("keeps the exchange's time of a trade beside that of the best prices, to the microsecond", () => {
    const test = run()
    const socket = test.socket(BITSTAMP, "btcusd")
    test.lines.length = 0
    const micros = (ts: number, us: number) => `${ts * 1_000 + us}`
    const book = bitstampBook("btcusd", "64000.10", "64000.90")
    book.data.microtimestamp = micros(START - 30, 456)
    socket.say(book)
    const trade = bitstampTrade("btcusd", 64_000.9)
    trade.data.microtimestamp = micros(START - 9, 7)
    socket.say(trade)
    const [first, second] = only(test.lines, "spot")
    expect(first).toMatchObject({ ts: START - 30, tsUs: 456 })
    expect(first).not.toHaveProperty("tradeTs")
    expect(second).toMatchObject({
      ts: START - 30,
      tsUs: 456,
      tradeTs: START - 9,
      tradeUs: 7,
      last: 64_000.9,
    })
  })

  it("takes a heartbeat as a sign that the last prices still stand", () => {
    const test = run()
    const socket = test.socket(KRAKEN, "BTC/USD")
    socket.say(krakenTicker("BTC/USD", 64_000.1, 64_000.2))
    test.lines.length = 0
    vi.advanceTimersByTime(1_000)
    socket.say({ channel: "heartbeat" })
    expect(only(test.lines, "spot")).toEqual([
      expect.objectContaining({
        // Still the time of the prices, not of the heartbeat.
        ts: START - 20,
        seenTs: START + 1_000,
        bid: 64_000.1,
      }),
    ])
  })

  it("starts with a gap for each exchange and coin, which ends at its first prices", () => {
    const lastSeenTs = START - 60_000
    const test = run(["BTC"], lastSeenTs)
    expect(only(test.lines, "gap")).toEqual([
      expect.objectContaining({
        cause: "restart",
        fromTs: lastSeenTs,
        scope: "kraken:BTC",
        id: restartGapId(lastSeenTs, "kraken:BTC"),
      }),
      expect.objectContaining({ cause: "restart", scope: "bitstamp:BTC" }),
    ])
    test
      .socket(KRAKEN, "BTC/USD")
      .say(krakenTicker("BTC/USD", 64_000.1, 64_000.2))
    expect(only(test.lines, "resume").map(({ id }) => id)).toEqual([
      restartGapId(lastSeenTs, "kraken:BTC"),
    ])
    expect(test.feed.status()).toEqual({
      "kraken:BTC": START,
      "bitstamp:BTC": null,
    })
  })

  it("marks a lost connection, connects again and goes on", () => {
    const test = run()
    const first = test.socket(KRAKEN, "BTC/USD")
    first.say(krakenTicker("BTC/USD", 64_000.1, 64_000.2))
    test.lines.length = 0
    vi.advanceTimersByTime(700)
    first.emit("close")
    expect(only(test.lines, "gap")).toEqual([
      expect.objectContaining({
        cause: "lost connection",
        scope: "kraken:BTC",
        fromTs: START,
        seenTs: START + 700,
      }),
    ])

    vi.advanceTimersByTime(1_000)
    test.open()
    const second = test.socket(KRAKEN, "BTC/USD")
    expect(second).not.toBe(first)
    // A heartbeat alone is not a price: the gap stays open.
    second.say({ channel: "heartbeat" })
    expect(only(test.lines, "resume")).toEqual([])
    second.say(krakenTicker("BTC/USD", 64_000.3, 64_000.4))
    expect(only(test.lines, "resume")).toHaveLength(1)
    expect(only(test.lines, "spot").at(-1)).toMatchObject({ bid: 64_000.3 })
  })

  it("marks a connection that went silent", () => {
    const test = run()
    test
      .socket(BITSTAMP, "btcusd")
      .say(bitstampBook("btcusd", "64000.10", "64000.90"))
    test.lines.length = 0
    vi.advanceTimersByTime(60_000)
    expect(
      only(test.lines, "gap").map(({ cause, scope }) => [cause, scope])
    ).toContainEqual(["lost connection", "bitstamp:BTC"])
  })

  it("says when an exchange stops matching orders, and writes no frozen prices meanwhile", () => {
    const test = run()
    const socket = test.socket(KRAKEN, "BTC/USD")
    socket.say(krakenTicker("BTC/USD", 64_000.1, 64_000.2))
    test.lines.length = 0
    socket.say(krakenStatus("maintenance"))
    socket.say(krakenStatus("maintenance"))
    socket.say(krakenTicker("BTC/USD", 64_000.1, 64_000.2))
    vi.advanceTimersByTime(2_000)
    socket.say({ channel: "heartbeat" })
    expect(test.lines).toEqual([
      {
        t: "halt",
        ts: null,
        seenTs: START,
        venue: "kraken",
        coin: "BTC",
        halted: "maintenance",
      },
    ])
    socket.say(krakenStatus("online"))
    socket.say(krakenTicker("BTC/USD", 64_000.5, 64_000.6))
    expect(test.lines.slice(1)).toEqual([
      expect.objectContaining({ t: "halt", halted: null }),
      expect.objectContaining({ t: "spot", bid: 64_000.5 }),
    ])
  })

  it("says that a halt is over when the connection was lost in between", () => {
    const test = run()
    const first = test.socket(KRAKEN, "BTC/USD")
    first.say(krakenTicker("BTC/USD", 64_000.1, 64_000.2))
    test.lines.length = 0
    first.say(krakenStatus("maintenance"))
    first.emit("close")
    vi.advanceTimersByTime(1_000)
    test.open()
    const second = test.socket(KRAKEN, "BTC/USD")
    second.say(krakenStatus("online"))
    second.say(krakenStatus("online"))
    second.say(krakenTicker("BTC/USD", 64_000.5, 64_000.6))
    expect(test.lines).toEqual([
      expect.objectContaining({ t: "halt", halted: "maintenance" }),
      expect.objectContaining({ t: "gap", cause: "lost connection" }),
      expect.objectContaining({ t: "halt", halted: null }),
      expect.objectContaining({ t: "resume" }),
      expect.objectContaining({ t: "spot", bid: 64_000.5 }),
    ])
  })

  it("says that a halt is over when it ended while recording was paused", () => {
    const test = run()
    const socket = test.socket(KRAKEN, "BTC/USD")
    socket.say(krakenTicker("BTC/USD", 64_000.1, 64_000.2))
    socket.say(krakenStatus("maintenance"))
    test.feed.pause("slow consumer")
    socket.say(krakenStatus("online"))
    test.feed.unpause()
    test.lines.length = 0
    socket.say(krakenTicker("BTC/USD", 64_000.5, 64_000.6))
    expect(test.lines.map(({ t }) => t)).toEqual(["halt", "resume", "spot"])
    expect(only(test.lines, "halt")).toEqual([
      expect.objectContaining({ halted: null }),
    ])
  })

  it("starts the connection again when the exchange refuses the subscription", () => {
    const test = run(["XRP"])
    const first = test.socket(KRAKEN, "XRP/USD")
    first.say({
      method: "subscribe",
      success: false,
      error: "Currency pair not supported",
    })
    expect(first.closed).toBe(true)
    vi.advanceTimersByTime(1_000)
    test.open()
    expect(test.socket(KRAKEN, "XRP/USD")).not.toBe(first)
  })

  it("writes nothing while recording is paused, and marks why", () => {
    const test = run()
    const socket = test.socket(KRAKEN, "BTC/USD")
    socket.say(krakenTicker("BTC/USD", 64_000.1, 64_000.2))
    test.lines.length = 0
    test.feed.pause("slow consumer")
    socket.say(krakenTicker("BTC/USD", 64_000.3, 64_000.4))
    socket.say(krakenStatus("maintenance"))
    // Bitstamp was in a gap already, since the start. The new cause is written down too.
    expect(test.lines).toEqual([
      expect.objectContaining({
        t: "gap",
        cause: "slow consumer",
        scope: "kraken:BTC",
      }),
      expect.objectContaining({
        t: "gap",
        cause: "slow consumer",
        scope: "bitstamp:BTC",
      }),
    ])
    test.feed.unpause()
    // The halt that began meanwhile is said now.
    expect(test.lines.at(-1)).toMatchObject({
      t: "halt",
      halted: "maintenance",
    })
    socket.say(krakenStatus("online"))
    socket.say(krakenTicker("BTC/USD", 64_000.5, 64_000.6))
    expect(test.lines.slice(3).map(({ t }) => t)).toEqual([
      "halt",
      "resume",
      "spot",
    ])
  })

  it("repeats the gaps that are still open at the top of a new file", () => {
    const test = run()
    test.lines.length = 0
    test.feed.startHour()
    expect(only(test.lines, "gap")).toEqual([
      expect.objectContaining({ scope: "kraken:BTC", carried: true }),
      expect.objectContaining({ scope: "bitstamp:BTC", carried: true }),
    ])
  })

  it("closes every connection when it stops", () => {
    const test = run(COINS)
    test.feed.stop()
    expect(test.made.every(({ closed }) => closed)).toBe(true)
    vi.advanceTimersByTime(120_000)
    expect(test.made).toHaveLength(8)
  })

  it("holds no more in memory after many prices than after a few", () => {
    const test = run()
    const socket = test.socket(KRAKEN, "BTC/USD")
    socket.say(krakenTicker("BTC/USD", 64_000, 64_001))
    test
      .socket(BITSTAMP, "btcusd")
      .say(bitstampBook("btcusd", "64000", "64001"))
    const before = test.feed.held
    for (let i = 0; i < 1_000; i++)
      socket.say(krakenTicker("BTC/USD", 64_000 + i, 64_001 + i))
    expect(test.feed.held).toBe(before)
  })
})

describe("exchanges this project may not use", () => {
  const exchange = (id: string, url: string): Exchange => ({
    id,
    label: id,
    url,
    subscribe: [],
    silenceMs: 10_000,
    read: () => null,
  })

  it.each([
    ["gemini", "wss://api.gemini.com/v2/marketdata"],
    ["cryptocom", "wss://stream.crypto.com/exchange/v1/market"],
    ["bullish", "wss://api.exchange.bullish.com/trading-api/v1/market-data"],
    // A forbidden address under an allowed name is refused just the same.
    ["kraken", "wss://api.gemini.com/v2/marketdata"],
    // And an exchange nobody has cleared.
    ["binance", "wss://stream.binance.com"],
  ])("refuses %s at %s before any connection is opened", (id, url) => {
    const sockets = fakeSockets()
    expect(
      () =>
        new SpotFeed({
          coins: ["BTC"],
          write: () => undefined,
          now: () => START,
          WebSocket: sockets.WebSocket,
          exchanges: () => [exchange(id, url)],
        })
    ).toThrow(ForbiddenSourceError)
    expect(sockets.made).toEqual([])
  })
})
