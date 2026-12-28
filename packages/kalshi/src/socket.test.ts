import type { Book, BookSide, Price, Qty } from "@ktrader/core"
import { afterEach, describe, expect, it, vi } from "vitest"
import { WebSocketServer } from "ws"
import type { WebSocket } from "ws"

import { KalshiSocket } from "./socket"
import type { Followed, SocketEvent, SocketOptions } from "./socket"
import { NOON, testClock, windowSpec } from "./testing/markets"
import { MockExchange } from "./testing/mock-exchange"
import type { MockOptions } from "./testing/mock-exchange"

const market = (n: number) => windowSpec(NOON + n * 900_000)
/** The contract that is trading, and the next one. */
const A = market(0).ticker
const B = market(1).ticker

/** Quick enough for tests. They move the clock ahead, which must not look like silence. */
const TIMING = {
  silenceMs: 1e9,
  retryMs: 10,
  longestRetryMs: 40,
  spacingMs: 5,
  tickMs: 5,
}

const running: { stop: () => unknown }[] = []
afterEach(async () => {
  for (const item of running.splice(0).reverse()) await item.stop()
})

const eventually = (check: () => void) =>
  vi.waitFor(check, { interval: 5, timeout: 3_000 })
const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function setUp(
  followed: Followed = {},
  options: MockOptions = {},
  extra: Partial<SocketOptions> = {}
) {
  const clock = testClock(NOON + 60_000)
  const exchange = await MockExchange.start({ now: clock.now, ...options })
  for (const n of [0, 1]) exchange.floor.addMarket(market(n))
  exchange.floor.setBook(A, {
    bid: [
      [4_500, 1_000],
      [4_400, 2_000],
    ],
    ask: [
      [4_700, 500],
      [4_800, 700],
    ],
  })
  const events: SocketEvent[] = []
  const socket = new KalshiSocket({
    credentials: exchange.credentials,
    url: exchange.hosts.socket,
    now: clock.now,
    timing: TIMING,
    onEvent: (event) => events.push(event),
    ...extra,
  })
  running.push(exchange, socket)
  socket.follow(followed)
  socket.start()
  const only = <T extends SocketEvent["type"]>(type: T) =>
    events.filter(
      (event): event is Extract<SocketEvent, { type: T }> => event.type === type
    )
  const quotes = (ticker: string) =>
    only("quotes").flatMap((event) =>
      event.quotes.filter((quote) => quote.ticker === ticker)
    )
  return { clock, exchange, socket, events, only, quotes }
}

/** The book as the exchange has it. */
const truth = (exchange: MockExchange, ticker: string) => ({
  bids: exchange.floor.levels(ticker, "bid"),
  asks: exchange.floor.levels(ticker, "ask"),
})
const plain = (book: Book | null) =>
  book && {
    bids: book.bids.map(({ price, qty }) => [price, qty]),
    asks: book.asks.map(({ price, qty }) => [price, qty]),
  }

describe("order books", () => {
  it("stay the same as Kalshi's through thousands of changes", async () => {
    const { exchange, socket } = await setUp({ books: [A] })
    await eventually(() => expect(socket.book(A)).not.toBeNull())
    let seed = 7
    const random = (below: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
      return seed % below
    }
    const levels: Record<BookSide, Map<Price, Qty>> = {
      bid: new Map(),
      ask: new Map(),
    }
    for (let i = 0; i < 3_000; i++) {
      const side = random(2) === 0 ? "bid" : "ask"
      const price = (side === "bid" ? 1 + random(45) : 50 + random(45)) * 100
      levels[side].set(price, random(4) === 0 ? 0 : 1 + random(9_999))
      exchange.floor.setBook(A, {
        bid: [...levels.bid],
        ask: [...levels.ask],
      })
    }
    await eventually(() =>
      expect(plain(socket.book(A))).toEqual(truth(exchange, A))
    )
    expect(exchange.commands.map(({ cmd }) => cmd)).not.toContain(
      "update_subscription"
    )
  })

  it("quote every change of the best prices at once, and nothing for changes below", async () => {
    // A clock that stands still, because prices are repeated once a second.
    const now = () => NOON + 60_000
    const { exchange, quotes, only, socket } = await setUp(
      { books: [A] },
      { now },
      { now }
    )
    await eventually(() => expect(only("book")).toHaveLength(1))
    const before = quotes(A).length - 1
    expect(quotes(A)[0]).toMatchObject({
      ticker: A,
      bid: 4_500,
      bidQty: 1_000,
      ask: 4_700,
      askQty: 500,
      last: null,
    })
    exchange.floor.setBook(A, {
      bid: [
        [4_500, 1_000],
        [4_400, 9_999],
      ],
      ask: [[4_600, 100]],
    })
    await eventually(() =>
      expect(quotes(A).at(-1)).toMatchObject({ ask: 4_600, askQty: 100 })
    )
    const asks = quotes(A)
      .slice(before)
      .map(({ ask }) => ask)
    // The offers at 47 and 48 cents went away first, and nobody was selling for a moment.
    expect(asks).toEqual([4_700, 4_800, null, 4_600])
    await eventually(() =>
      expect(plain(only("book").at(-1)?.book ?? null)).toEqual(
        truth(exchange, A)
      )
    )
    expect(socket.status()).toMatchObject({ isLive: true, problem: null })
  })

  it("are withheld from a skipped message until Kalshi has sent them again", async () => {
    const { exchange, socket, clock, quotes } = await setUp({ books: [A] })
    await eventually(() => expect(socket.book(A)).not.toBeNull())
    // The new snapshot takes its time.
    exchange.refuseCommand("get_snapshot", null)
    exchange.skip("orderbook_delta")
    exchange.floor.setBook(A, { bid: [[4_500, 1]], ask: [[4_700, 500]] })
    await eventually(() => expect(socket.book(A)).toBeNull())
    const before = quotes(A).length
    clock.jump(1_900)
    await later(150)
    expect(quotes(A)).toHaveLength(before)
    clock.jump(1_900)
    await eventually(() =>
      expect(socket.status()).toMatchObject({
        isLive: false,
        problem: "An order book is incomplete and is being read again.",
      })
    )
    clock.jump(1_900)
    await eventually(() =>
      expect(plain(socket.book(A))).toEqual(truth(exchange, A))
    )
    expect(socket.status().isLive).toBe(true)
  })

  it("are read again when a change does not fit, even if the numbering shows nothing", async () => {
    const { exchange, socket } = await setUp({ books: [A] })
    await eventually(() => expect(socket.book(A)).not.toBeNull())
    exchange.skip("orderbook_delta", false)
    exchange.floor.setBook(A, { bid: [[4_500, 5_000]] })
    // More goes away than we ever knew to be there.
    exchange.floor.setBook(A, {})
    await eventually(() =>
      expect(exchange.commands.at(-1)?.params).toMatchObject({
        action: "get_snapshot",
      })
    )
    await eventually(() =>
      expect(plain(socket.book(A))).toEqual({ bids: [], asks: [] })
    )
  })

  it("are not quoted while they are crossed, which cannot be true", async () => {
    const { exchange, socket, quotes, clock } = await setUp({ books: [A] })
    await eventually(() => expect(quotes(A)).toHaveLength(1))
    exchange.floor.setBook(A, { bid: [[4_800, 100]], ask: [[4_700, 100]] })
    await eventually(() => expect(socket.book(A)).toBeNull())
    clock.jump(1_100)
    await later(150)
    expect(
      quotes(A).every(({ bid, ask }) => (bid ?? 0) < (ask ?? 10_000))
    ).toBe(true)
    exchange.floor.setBook(A, { bid: [[4_600, 100]], ask: [[4_700, 100]] })
    await eventually(() =>
      expect(quotes(A).at(-1)).toMatchObject({ bid: 4_600, ask: 4_700 })
    )
  })
})

describe("following", () => {
  it.each([
    ["sends its book by itself", true],
    ["has to be asked for the book", false],
  ])(
    "moves on to the next contract without a hole when Kalshi %s",
    async (_, booksOnAdd) => {
      const { exchange, socket, clock } = await setUp(
        { books: [A], trades: [A] },
        { booksOnAdd }
      )
      exchange.floor.setBook(B, { bid: [[5_000, 100]], ask: [[5_100, 100]] })
      await eventually(() => expect(socket.book(A)).not.toBeNull())
      socket.follow({ books: [A, B], trades: [A, B] })
      if (!booksOnAdd) {
        // Kalshi says nothing the first time we ask.
        exchange.refuseCommand("get_snapshot", null)
        clock.jump(1_100)
        await later(150)
        clock.jump(3_500)
        await later(150)
        // The next contract opens in a quarter of an hour, so this is no trouble yet.
        expect(socket.book(B)).toBeNull()
        expect(socket.status().isLive).toBe(true)
        clock.jump(3_500)
      }
      await eventually(() =>
        expect(plain(socket.book(B))).toEqual(truth(exchange, B))
      )
      expect(socket.book(A)).not.toBeNull()

      socket.follow({ books: [B], trades: [B] })
      expect(socket.book(A)).toBeNull()
      await eventually(() => {
        const actions = exchange.commands.map(({ params }) => {
          const { action, market_tickers } = params as Record<string, unknown>
          return [action, market_tickers]
        })
        expect(actions).toContainEqual(["delete_markets", [A]])
      })
      exchange.floor.setBook(B, { bid: [[5_050, 100]], ask: [[5_100, 100]] })
      await eventually(() =>
        expect(plain(socket.book(B))).toEqual(truth(exchange, B))
      )
      expect(exchange.connections).toBe(1)
    }
  )

  it("quotes markets without a book from Kalshi's summaries", async () => {
    const { exchange, quotes, only, clock } = await setUp({ quotes: [A] })
    await eventually(() =>
      expect(quotes(A)[0]).toMatchObject({ bid: 4_500, ask: 4_700 })
    )
    exchange.floor.trade(A, "yes", 4_700, 100)
    await eventually(() =>
      expect(quotes(A).at(-1)).toMatchObject({ askQty: 400, last: 4_700 })
    )
    expect(only("book")).toEqual([])
    expect(only("prints")).toEqual([])

    // Nothing changes, so the price is as good as new for as long as anything is heard.
    const told = quotes(A).length
    clock.jump(5_000)
    const heard = clock.now()
    exchange.index(60_000)
    await eventually(() =>
      expect(quotes(A).at(-1)?.ts).toBeGreaterThanOrEqual(heard)
    )
    expect(quotes(A).length).toBeGreaterThan(told)
  })

  it.each([
    ["Kalshi says when it sent something", true],
    ["it does not", false],
  ])(
    "lets prices grow old when nothing is heard any more, %s",
    async (_, saysWhen) => {
      const { exchange, socket, quotes, clock } = await setUp({ books: [A] })
      exchange.saysWhen = saysWhen
      await eventually(() => expect(quotes(A)).toHaveLength(1))
      exchange.silent = true
      const heard = clock.now()
      clock.jump(5_000)
      await eventually(() => expect(quotes(A).length).toBeGreaterThan(1))
      expect(quotes(A).at(-1)?.ts).toBeLessThanOrEqual(heard)
      expect(socket.status().isLive).toBe(true)
      clock.jump(8_000)
      expect(socket.status()).toMatchObject({
        isLive: false,
        problem: "Kalshi has gone quiet.",
      })
    }
  )
})

describe("trades", () => {
  it("arrive once each, oldest first, and set the last price", async () => {
    const { exchange, only, quotes } = await setUp({
      books: [A],
      trades: [A],
    })
    await eventually(() => expect(only("gap")).toHaveLength(1))
    // Whatever happened before is for REST to say.
    expect(only("gap")[0]).toMatchObject({ ticker: A, fromTs: null })
    exchange.floor.trade(A, "yes", 4_800, 700)
    await eventually(() => expect(only("prints")).toHaveLength(2))
    expect(
      only("prints").flatMap(({ prints }) =>
        prints.map(({ price, qty, taker }) => [price, qty, taker])
      )
    ).toEqual([
      [4_700, 500, "yes"],
      [4_800, 200, "yes"],
    ])
    await eventually(() =>
      expect(quotes(A).at(-1)).toMatchObject({ last: 4_800, ask: 4_800 })
    )
  })

  it("that two others agreed on in private do not set the last price", async () => {
    const { exchange, only, quotes } = await setUp({
      books: [A],
      trades: [A],
    })
    await eventually(() => expect(only("gap")).toHaveLength(1))
    exchange.floor.blockTrade(A, "yes", 6_000, 90_000)
    exchange.floor.trade(A, "yes", 4_700, 100)
    await eventually(() => expect(only("prints")).toHaveLength(2))
    expect(only("prints")[0]?.prints).toMatchObject([
      { price: 6_000, block: true },
    ])
    await eventually(() => expect(quotes(A).at(-1)?.last).toBe(4_700))
    expect(quotes(A).map(({ last }) => last)).not.toContain(6_000)
  })

  it("say between which moments some were missed", async () => {
    const { exchange, only, clock } = await setUp({ trades: [A] })
    await eventually(() => expect(only("gap")).toHaveLength(1))
    exchange.floor.trade(A, "yes", 4_700, 100)
    await eventually(() => expect(only("prints")).toHaveLength(1))
    const known = only("prints")[0]?.prints[0]?.ts ?? 0

    clock.jump(60_000)
    exchange.skip("trade")
    exchange.floor.trade(A, "yes", 4_700, 100)
    const missedTs = clock.now()
    clock.jump(60_000)
    exchange.floor.trade(A, "yes", 4_700, 100)
    await eventually(() => expect(only("gap")).toHaveLength(2))
    const gap = only("gap")[1]
    expect(gap?.fromTs).toBeLessThan(known)
    expect(gap?.toTs).toBeGreaterThan(missedTs)
    // The one that showed the hole is not lost.
    expect(only("prints")).toHaveLength(2)
    expect(exchange.connections).toBe(1)
  })
})

describe("a slow start", () => {
  it("does not count as live until everything followed is coming in", async () => {
    const { exchange, socket } = await setUp({ books: [A], trades: [A] })
    // The answer to the first command goes missing. The other channels are fine.
    exchange.refuseCommand("subscribe", null)
    await eventually(() => {
      expect(exchange.commands).toHaveLength(4)
      expect(socket.status().lastTs).not.toBeNull()
    })
    expect(socket.status()).toMatchObject({
      isLive: false,
      problem: "Kalshi has not started sending prices yet.",
    })
  })
})

describe("a slow connection", () => {
  it("does not count as live, because the prices are old", async () => {
    const { exchange, socket } = await setUp({ books: [A] })
    await eventually(() => expect(socket.status().isLive).toBe(true))
    exchange.transitMs = 2_000
    for (let i = 1; i <= 30; i++)
      exchange.floor.setBook(A, { bid: [[4_500, i * 100]] })
    await eventually(() => {
      expect(socket.status()).toMatchObject({
        isLive: false,
        problem: "Kalshi's messages arrive 2.0 seconds late.",
      })
    })
  })
})

describe("a lost connection", () => {
  it("is made good as far as the socket can", async () => {
    const { exchange, socket, only, clock } = await setUp({
      books: [A],
      trades: [A],
    })
    await eventually(() => {
      expect(socket.status().isLive).toBe(true)
      expect(only("missed")).toHaveLength(1)
    })
    exchange.floor.trade(A, "yes", 4_700, 100)
    await eventually(() => expect(only("prints")).toHaveLength(1))
    const known = only("prints")[0]?.prints[0]?.ts ?? 0

    exchange.refuse = 503
    exchange.disconnect()
    await eventually(() =>
      expect(socket.status()).toMatchObject({
        isLive: false,
        isRefused: false,
        problem: "Kalshi refused the connection (503).",
      })
    )
    expect(socket.book(A)).toBeNull()
    clock.jump(30_000)
    exchange.floor.trade(A, "yes", 4_700, 100)
    const missedTs = clock.now()
    exchange.refuse = null

    await eventually(() =>
      expect(socket.status()).toMatchObject({ isLive: true, problem: null })
    )
    expect(plain(socket.book(A))).toEqual(truth(exchange, A))
    expect(only("missed")).toHaveLength(2)
    const gap = only("gap").at(-1)
    expect(only("gap")).toHaveLength(2)
    expect(gap?.fromTs).toBeLessThan(known)
    expect(gap?.toTs).toBeGreaterThanOrEqual(missedTs)
  })

  it("says when the key is to blame", async () => {
    const { exchange, socket } = await setUp({ books: [A] })
    await eventually(() => expect(socket.status().isLive).toBe(true))
    exchange.refuse = 401
    exchange.disconnect()
    await eventually(() => expect(socket.status().problem).toMatch(/API key/))
    await eventually(() =>
      expect(socket.status()).toMatchObject({ isLive: false, isRefused: true })
    )
  })
})

describe("the index", () => {
  it("arrives with the time it was read", async () => {
    const { exchange, socket, only, clock } = await setUp()
    await eventually(() => expect(only("missed")).toHaveLength(1))
    const ts = clock.now() - 30
    await eventually(() => {
      if (only("index").length === 0) exchange.index(60_123.45, ts)
      expect(only("index")[0]?.tick).toEqual({
        ts,
        value: 60_123.45,
        source: "official",
      })
    })
    const { index } = socket.status()
    expect(index).toMatchObject({ lastTs: ts, problem: null })
    expect(index.delayMs).toBeGreaterThanOrEqual(30)
    clock.jump(6_000)
    expect(socket.status().index.problem).toBe(
      "The official index has stopped arriving."
    )
  })

  it("is not missed by the rest when the key may not read it", async () => {
    const { socket } = await setUp(
      { books: [A] },
      { notAllowed: ["cfbenchmarks_value"] }
    )
    await eventually(() =>
      expect(socket.status()).toMatchObject({
        isLive: true,
        problem: null,
        index: { problem: "This API key may not read the official index." },
      })
    )
  })
})

describe("news", () => {
  it("covers Bitcoin markets and nothing else", async () => {
    const { exchange, only } = await setUp()
    await eventually(() => expect(only("missed")).toHaveLength(1))
    const { eventTicker } = market(1)
    exchange.announce({ event_type: "settled", market_ticker: "KXHIGHNY-1" })
    exchange.announce({ event_type: "nonsense", market_ticker: "KXBTCMAX-1" })
    exchange.announce({
      event_type: "metadata_updated",
      market_ticker: B,
      floor_strike: 60_250.5,
      strike_type: "greater_or_equal",
      yes_sub_title: "Target Price: $60,250.50",
    })
    exchange.announce(
      {
        event_ticker: eventTicker,
        fee_type_override: "quadratic",
        fee_multiplier_override: 0.5,
      },
      "event_fee_update"
    )
    exchange.settle(A, "yes")
    await eventually(() => expect(only("market")).toHaveLength(3))
    expect(
      only("market").map(({ ticker, change }) => [ticker, change])
    ).toEqual([
      [B, { floorStrike: 60_250.5, floorInclusive: true }],
      [A, { status: "determined", result: "yes" }],
      [A, { status: "settled" }],
    ])
    expect(only("fees")).toEqual([
      {
        type: "fees",
        eventTicker,
        fees: { kind: "quadratic", multiplier: 0.5 },
      },
    ])
    expect(only("missed")).toHaveLength(1)
  })

  it("asks to read the markets again when some of it was lost or unreadable", async () => {
    const { exchange, only } = await setUp()
    await eventually(() => expect(only("missed")).toHaveLength(1))
    // The first message only says where the numbering starts.
    exchange.announce({ event_type: "settled", market_ticker: "KXHIGHNY-1" })
    exchange.skip("market_lifecycle_v2")
    exchange.announce({ event_type: "deactivated", market_ticker: A })
    exchange.announce({ event_type: "settled", market_ticker: "KXHIGHNY-1" })
    await eventually(() => expect(only("missed")).toHaveLength(2))
    exchange.announce({ event_type: "close_date_updated", market_ticker: A })
    await eventually(() => expect(only("missed")).toHaveLength(3))
  })
})

describe("speed", () => {
  it("keeps up with many times a busy market", async () => {
    const MESSAGES = 20_000
    const { credentials } = await setUp().then(({ exchange }) => exchange)
    const server = new WebSocketServer({ port: 0, host: "127.0.0.1" })
    running.push({ stop: () => server.close() })
    await new Promise((resolve) => server.on("listening", resolve))
    const send = (client: WebSocket, message: object): void => {
      client.send(JSON.stringify({ sending_ts_ms: NOON, sid: 1, ...message }))
    }
    server.on("connection", (client) => {
      client.on("message", (data: Buffer) => {
        if (!data.toString("utf8").includes("orderbook_delta")) return
        const { id } = JSON.parse(data.toString("utf8")) as { id: number }
        const msg = { channel: "orderbook_delta", sid: 1 }
        send(client, { id, type: "subscribed", msg })
        const book = { market_ticker: A }
        send(client, { type: "orderbook_snapshot", seq: 1, msg: book })
        for (let i = 0; i < MESSAGES; i++) {
          const price_dollars = `0.${10 + (i % 80)}00`
          const side = i % 80 < 40 ? "yes" : "no"
          send(client, {
            type: "orderbook_delta",
            seq: i + 2,
            msg: {
              ...book,
              side,
              price_dollars,
              delta_fp: "1.00",
              ts_ms: NOON,
            },
          })
        }
      })
    })
    const { port } = server.address() as { port: number }
    const events: SocketEvent[] = []
    const socket = new KalshiSocket({
      credentials,
      url: `ws://127.0.0.1:${port}`,
      onEvent: (event) => events.push(event),
    })
    running.push(socket)
    socket.follow({ books: [A] })
    const started = performance.now()
    socket.start()
    await eventually(() => {
      const total = [
        ...(socket.book(A)?.bids ?? []),
        ...(socket.book(A)?.asks ?? []),
      ].reduce((sum, { qty }) => sum + qty, 0)
      expect(total).toBe(MESSAGES * 100)
    })
    // A busy market sends a thousand a second.
    expect(performance.now() - started).toBeLessThan(MESSAGES / 5)
  })
})
