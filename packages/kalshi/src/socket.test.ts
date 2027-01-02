import { generateKeyPairSync } from "node:crypto"

import { isMisdated, quoteAge } from "@ktrader/core"
import type { Book, BookSide, Price, Qty, Quote } from "@ktrader/core"
import type { MarketEvent } from "@ktrader/core/variables/events"
import { afterEach, describe, expect, it, vi } from "vitest"
import { WebSocketServer } from "ws"
import type { WebSocket } from "ws"

import { createFactsFeed } from "./facts-feed"
import { KalshiSocket } from "./socket"
import type { Followed, SocketEvent, SocketOptions } from "./socket"
import { NOON, testClock, windowSpec } from "./testing/markets"
import { MockExchange } from "./testing/mock-exchange"
import type { MockOptions } from "./testing/mock-exchange"
import { ScriptLine } from "./testing/script-line"
import { StepClock } from "./testing/step-clock"

const market = (n: number) => windowSpec(NOON + n * 900_000)
/** How many feeds of facts were made, by anyone. */
const feedsMade = vi.hoisted(() => ({ count: 0 }))
vi.mock(import("./facts-feed"), async (importOriginal) => {
  const real = await importOriginal()
  return {
    ...real,
    createFactsFeed: (options) => {
      feedsMade.count++
      return real.createFactsFeed(options)
    },
  }
})

/** The contract that is trading, and the next one. */
const A = market(0).ticker
const B = market(1).ticker
/** Never used to sign anything: a scripted line needs no signature. */
const KEY = generateKeyPairSync("ed25519").privateKey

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
  it("say which message of Kalshi's they end with", async () => {
    const { exchange, socket } = await setUp({ books: [A] })
    await eventually(() => expect(socket.book(A)?.seq).toBe(1))
    exchange.floor.setBook(A, { bid: [[4_500, 300]] })
    exchange.floor.setBook(A, { bid: [[4_500, 200]] })
    await eventually(() =>
      expect(plain(socket.book(A))).toEqual(truth(exchange, A))
    )
    const first = socket.book(A)?.seq ?? 0
    expect(first).toBeGreaterThan(1)
    exchange.floor.setBook(A, { bid: [[4_500, 100]] })
    await eventually(() => expect(socket.book(A)?.seq).toBe(first + 1))
  })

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
    // A clock that stands still, because prices are repeated with every newer word from Kalshi.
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
    await eventually(() => expect(quotes(A)).not.toEqual([]))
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
      await eventually(() => expect(quotes(A)).not.toEqual([]))
      exchange.silent = true
      const heard = clock.now()
      clock.jump(5_000)
      await later(250)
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
    // A clock that stands still: the way from one socket to the other takes longer on a busy machine.
    const now = () => NOON + 60_000
    const { exchange, socket } = await setUp({ books: [A] }, { now }, { now })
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
    expect(socket.status()).toMatchObject({ delayTs: now(), lastTs: now() })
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
      expect(socket.status()).toMatchObject({
        isLive: false,
        isRefused: true,
        index: { canArrive: false },
      })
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
        provenTs: expect.any(Number) as number,
        value: 60_123.45,
        source: "official",
      })
    })
    // Both clocks are the same here. The proven time is never later, and at most one question older.
    const provenTs = only("index")[0]?.tick.provenTs ?? 0
    expect(provenTs).toBeLessThanOrEqual(ts)
    expect(provenTs).toBeGreaterThan(ts - 1_000)
    const { index } = socket.status()
    expect(index).toMatchObject({
      canArrive: true,
      lastTs: provenTs,
      problem: null,
    })
    expect(index.delayMs).toBeGreaterThanOrEqual(30)
    clock.jump(6_000)
    expect(socket.status().index).toMatchObject({
      canArrive: true,
      problem: "The official index has stopped arriving.",
    })
    // Kalshi pings after 10 quiet seconds, so by now the line is dead.
    clock.jump(7_000)
    expect(socket.status().index.canArrive).toBe(false)
  })

  it("is the index of the coin that was asked for, with all its decimals", async () => {
    const { exchange, only, clock } = await setUp(
      {},
      {},
      { index: "XRPUSD_RTI" }
    )
    await eventually(() => expect(only("missed")).toHaveLength(1))
    const ts = clock.now() - 30
    // Bitcoin's readings go to those who asked for Bitcoin's index.
    exchange.index(60_123.45, ts)
    await eventually(() => {
      if (only("index").length === 0)
        exchange.index(0.75141, ts, "XRPUSD_RTI", 5)
      expect(only("index")[0]?.tick).toMatchObject({ ts, value: 0.75141 })
    })
    expect(only("index").every(({ tick }) => tick.value < 1)).toBe(true)
  })

  it("is not missed by the rest when the key may not read it", async () => {
    const { socket } = await setUp(
      { books: [A] },
      { notAllowed: ["cfbenchmarks_value"] }
    )
    await eventually(() =>
      expect(socket.status()).toMatchObject({
        isLive: true,
        isRefused: false,
        problem: null,
        index: {
          canArrive: false,
          problem: "This API key may not read the official index.",
        },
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

describe("the facts of markets", () => {
  const news = () => {
    const { eventTicker, openTs, closeTs } = market(2)
    const ticker = market(2).ticker
    const listed = {
      event_type: "created",
      market_ticker: ticker,
      open_ts: openTs / 1_000,
      close_ts: closeTs / 1_000,
      price_level_structure: "linear_cent",
      additional_metadata: { event_ticker: eventTicker },
    }
    const strike = {
      event_type: "metadata_updated",
      market_ticker: ticker,
      floor_strike: 60_250.5,
      strike_type: "greater_or_equal",
    }
    return { ticker, listed, strike }
  }

  /** The same news, and what came of it at both doors. */
  async function tell(options: Partial<SocketOptions>) {
    const line = await setUp({}, {}, options)
    await eventually(() => expect(line.only("missed")).toHaveLength(1))
    const { ticker, listed, strike } = news()
    line.exchange.announce(listed)
    line.exchange.announce(strike)
    line.exchange.settle(A, "yes")
    await eventually(() => expect(line.only("market")).toHaveLength(3))
    const told = [...line.only("market"), ...line.only("missed")]
    return { ...line, ticker, told }
  }

  it("go to whoever hears the market events, dated by Kalshi", async () => {
    const heard: MarketEvent[] = []
    const { ticker, clock } = await tell({
      onMarketEvent: (event) => heard.push(event),
      factsFeed: createFactsFeed(),
    })
    const facts = heard.filter((event) => event.type === "facts")
    expect(facts.map((one) => [one.ticker, one.facts.floorStrike])).toEqual([
      [ticker, null],
      [ticker, 60_250.5],
    ])
    for (const { ts, seenTs } of facts) {
      expect(ts).toBeGreaterThanOrEqual(NOON)
      expect(ts).toBeLessThanOrEqual(clock.now())
      expect(seenTs).toBeGreaterThanOrEqual(NOON)
    }
  })

  it("are not there, and no feed is made, unless a feed is handed in", async () => {
    const made = feedsMade.count
    const heard: MarketEvent[] = []
    await tell({ onMarketEvent: (event) => heard.push(event) })
    expect(heard.filter((event) => event.type === "facts")).toEqual([])
    expect(feedsMade.count).toBe(made)
  })

  it("change nothing of what the others hear, also when their feed fails", async () => {
    const without = await tell({})
    const heard: MarketEvent[] = []
    const onMarketEvent = (event: MarketEvent) => heard.push(event)
    const listening = await tell({
      onMarketEvent,
      factsFeed: createFactsFeed(),
    })
    expect(listening.told).toEqual(without.told)
    expect(heard.filter((event) => event.type === "facts")).not.toEqual([])

    heard.length = 0
    const hear = vi.fn(() => {
      throw new TypeError("a fault of the feed")
    })
    const held = { markets: 0, events: 0, results: 0, fees: 0 }
    const faulty = await tell({
      onMarketEvent,
      factsFeed: { held, untimed: 0, hear, lose: hear },
    })
    expect(hear).toHaveBeenCalled()
    expect(faulty.told).toEqual(without.told)
    // The connection did not take it for a message that it could not read.
    expect(faulty.only("missed")).toHaveLength(1)
    expect(faulty.socket.status().isLive).toBe(true)
    expect(heard.filter((event) => event.type === "facts")).toEqual([])
  })

  const factsIn = (heard: MarketEvent[]) =>
    heard.flatMap((event) => (event.type === "facts" ? [event] : []))

  /** A line whose facts go into `heard`, once it is up. */
  async function listen(options: Partial<SocketOptions> = {}) {
    const heard: MarketEvent[] = []
    const line = await setUp(
      {},
      {},
      {
        onMarketEvent: (event) => heard.push(event),
        factsFeed: createFactsFeed(),
        ...options,
      }
    )
    await eventually(() => expect(line.only("missed")).toHaveLength(1))
    return { ...line, heard }
  }

  it("are dated by Kalshi's time, not by our clock", async () => {
    // The exchange of this line starts at NOON + 60s, and our clock 20s after it.
    const ours = testClock(NOON + 80_000)
    const { exchange, heard } = await listen({ now: ours.now })
    exchange.announce(news().listed)
    await eventually(() => expect(factsIn(heard)).toHaveLength(1))
    const [{ ts, seenTs } = { ts: 0, seenTs: 0 }] = factsIn(heard)
    expect(seenTs - ts).toBeGreaterThan(10_000)
  })

  it("follow the fees that an event gets", async () => {
    const { exchange, heard } = await listen()
    const { listed } = news()
    const { eventTicker } = market(2)
    exchange.announce(listed)
    exchange.announce(
      {
        event_ticker: eventTicker,
        fee_type_override: "flat",
        fee_multiplier_override: 2,
      },
      "event_fee_update"
    )
    await eventually(() =>
      expect(factsIn(heard).map(({ facts }) => facts.fees.kind)).toEqual([
        "quadratic",
        "flat",
      ])
    )
  })

  it("are not given of an event whose fees the socket cannot read either", async () => {
    const { exchange, heard, only } = await listen()
    const { listed } = news()
    const { eventTicker } = market(2)
    exchange.announce(
      {
        event_ticker: eventTicker,
        fee_type_override: "unheard_of",
        fee_multiplier_override: 1,
      },
      "event_fee_update"
    )
    // The socket takes it for a message that it cannot read.
    await eventually(() => expect(only("missed")).toHaveLength(2))
    exchange.announce(listed)
    exchange.announce({ event_type: "settled", market_ticker: A })
    await eventually(() => expect(only("market")).toHaveLength(1))
    expect(factsIn(heard)).toEqual([])
  })

  it("are kept when a message cannot be read, for none is missing", async () => {
    const { exchange, heard, only } = await listen()
    const { listed, strike } = news()
    exchange.announce(listed)
    exchange.announce(
      {
        event_ticker: "KXBTC15M-MADEUP",
        fee_type_override: "unheard_of",
        fee_multiplier_override: 1,
      },
      "event_fee_update"
    )
    exchange.announce({ event_type: "close_date_updated", market_ticker: A })
    await eventually(() => expect(only("missed")).toHaveLength(3))
    exchange.announce(strike)
    await eventually(() =>
      expect(factsIn(heard).map(({ facts }) => facts.floorStrike)).toEqual([
        null,
        60_250.5,
      ])
    )
  })

  it("that a feed had before the channel opened are forgotten, of the socket's series alone", async () => {
    const feed = createFactsFeed()
    const { listed } = news()
    const other = { ...listed, market_ticker: "KXETH15M-MADEUP-A" }
    for (const msg of [listed, other])
      feed.hear({ type: "market_lifecycle_v2", msg, sentTs: NOON }, NOON)
    expect(feed.held.markets).toBe(2)
    await listen({ factsFeed: feed })
    expect(feed.held.markets).toBe(1)
  })

  it("are forgotten when news was missed", async () => {
    const feed = createFactsFeed()
    const { exchange, only } = await listen({ factsFeed: feed })
    const { listed } = news()
    exchange.announce(listed)
    await eventually(() => expect(feed.held.markets).toBe(1))
    exchange.skip("market_lifecycle_v2")
    exchange.announce({ event_type: "deactivated", market_ticker: A })
    exchange.announce({ event_type: "settled", market_ticker: "KXHIGHNY-1" })
    await eventually(() => expect(only("missed")).toHaveLength(2))
    expect(feed.held.markets).toBe(0)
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
    // The work is counted in processor time. The clock on the wall also counts the time
    // that other programs on the same machine take, and that says nothing about this code.
    const started = process.cpuUsage()
    socket.start()
    await vi.waitFor(
      () => {
        const total = [
          ...(socket.book(A)?.bids ?? []),
          ...(socket.book(A)?.asks ?? []),
        ].reduce((sum, { qty }) => sum + qty, 0)
        expect(total).toBe(MESSAGES * 100)
      },
      { interval: 5, timeout: 30_000 }
    )
    const { user, system } = process.cpuUsage(started)
    // A busy market sends a thousand a second.
    expect((user + system) / 1_000).toBeLessThan(MESSAGES / 5)
  }, 60_000)
})

/** Kalshi's side written out message by message, on a clock that only moves when told to. */
describe("message by message", () => {
  const BOOKS = "orderbook_delta"
  /** Hourly contracts, which count as open all the time. */
  const H1 = "KXBTCD-27JAN0513-T60000"
  const H2 = "KXBTCD-27JAN0513-T60250"
  /** One whose hour ended a minute ago. */
  const CLOSED = "KXBTCD-27JAN0512-T60000"
  /** Ether's contract that is trading, and the next one. */
  const E1 = "KXETH15M-27JAN051215-15"
  const E2 = "KXETH15M-27JAN051230-30"
  /** The same two of a currency. All of its tickers end in "-30". */
  const J1 = "KXUSDJPY15M-27JAN051215-30"
  const J2 = "KXUSDJPY15M-27JAN051230-30"
  const names = new Map([
    [A, "A"],
    [B, "B"],
    [H1, "H1"],
    [H2, "H2"],
    [CLOSED, "CLOSED"],
    [E1, "E1"],
    [E2, "E2"],
    [J1, "J1"],
    [J2, "J2"],
  ])

  /** `aheadMs` is how far our clock is ahead of Kalshi's, which is `clock`. */
  function script(
    followed: Followed,
    aheadMs = 0,
    extra: Partial<SocketOptions> = {}
  ) {
    const clock = new StepClock(NOON + 60_000)
    let ours = aheadMs
    const line = new ScriptLine()
    const events: SocketEvent[] = []
    const socket = new KalshiSocket({
      credentials: { keyId: "script", privateKey: KEY },
      url: "wss://script.test",
      now: () => clock.now() + ours,
      // The longest pause each time.
      random: () => 1,
      dial: line.dial,
      timers: clock.timers,
      onEvent: (event) => events.push(event),
      ...extra,
    })
    socket.follow(followed)
    socket.start()
    line.open()
    const sids = new Map<string, number>()
    let answered = 0
    /** Kalshi opens every channel that was asked for since the last time. Its number is the command's. */
    const open = (): void => {
      for (const { id, cmd, params } of line.sent.slice(answered)) {
        if (cmd !== "subscribe") continue
        const [channel] = (params as { channels: string[] }).channels
        sids.set(channel ?? "", Number(id))
        line.hear({ id, type: "subscribed", msg: { channel, sid: id } })
      }
      answered = line.sent.length
    }
    open()
    const numbers = new Map<string, number>()
    /** A message on a channel, with the next number of that channel unless told otherwise. */
    const hear = (
      channel: string,
      type: string,
      msg: Record<string, unknown>,
      extra: { seq?: number; id?: number; sending_ts_ms?: number } = {}
    ): void => {
      const seq = extra.seq ?? (numbers.get(channel) ?? 0) + 1
      numbers.set(channel, Math.max(seq, numbers.get(channel) ?? 0))
      const sid = sids.get(channel)
      line.hear({ type, sid, seq, msg, sending_ts_ms: clock.now(), ...extra })
    }
    const snapshot = (
      ticker: string,
      bid: [string, string],
      extra: { seq?: number; id?: number; sending_ts_ms?: number } = {}
    ): void => {
      const book = {
        yes_dollars_fp: [bid],
        no_dollars_fp: [["0.6000", "5.00"]],
      }
      hear(
        BOOKS,
        "orderbook_snapshot",
        { market_ticker: ticker, ...book },
        extra
      )
    }
    /** More or fewer contracts bid at a price. */
    const change = (ticker: string, price: string, delta: string): void => {
      const level = { price_dollars: price, delta_fp: delta, side: "yes" }
      hear(BOOKS, "orderbook_delta", { market_ticker: ticker, ...level })
    }
    const ok = (channel: string): void => {
      hear(channel, "ok", {}, { id: line.lastId })
    }
    const wait = (ms: number): void => {
      clock.runUntil(clock.now() + ms)
    }
    /** One reading of the index, which has nothing to do with any market. */
    const index = (ageMs = 0): void => {
      const time = clock.now() - ageMs
      const data = JSON.stringify({ time, value: "60000.00" })
      hear("cfbenchmarks_value", "cfbenchmarks_value", {
        index_id: "BRTI",
        data,
      })
    }
    const bids = (ticker: string) =>
      socket.book(ticker)?.bids.map(({ price, qty }) => [price, qty]) ?? null
    const only = <T extends SocketEvent["type"]>(type: T) =>
      events.filter(
        (event): event is Extract<SocketEvent, { type: T }> =>
          event.type === type
      )
    const asked = (): string[] => line.asked(names)
    /** The number of a command, as `asked` names it, to answer it. */
    const idOf = (what: string): number =>
      Number(line.sent[asked().lastIndexOf(what)]?.id)
    return {
      clock,
      /** Somebody changes our clock by so much. */
      setClock: (byMs: number) => void (ours += byMs),
      line,
      socket,
      events,
      open,
      hear,
      snapshot,
      change,
      ok,
      wait,
      index,
      bids,
      only,
      asked,
      idOf,
    }
  }

  it("builds no book from what Kalshi sends about a market on its way out", () => {
    const { line, socket, snapshot, change, ok, wait, bids, asked, hear } =
      script({ books: [A, B] })
    snapshot(A, ["0.4500", "10.00"])
    snapshot(B, ["0.4000", "10.00"])
    expect(bids(A)).toEqual([[4_500, 1_000]])
    // The list of markets is read twice within a moment: A is dropped and wanted again.
    socket.follow({ books: [B] })
    socket.follow({ books: [A, B] })
    expect(bids(A)).toBeNull()

    // A message went missing, so all books are asked for again. Not A's: Kalshi is about to stop sending it.
    hear(BOOKS, "orderbook_delta", {}, { seq: 4 })
    wait(500)
    expect(asked().at(-1)).toBe("get_snapshot B")
    // Even if Kalshi sends A's book, it is no ground to build on.
    snapshot(A, ["0.4500", "10.00"])
    snapshot(B, ["0.4000", "10.00"], { id: line.lastId })
    expect(bids(A)).toBeNull()
    expect(bids(B)).toEqual([[4_000, 1_000]])

    wait(500)
    expect(asked().at(-1)).toBe("delete_markets A")
    ok(BOOKS)
    // While A is off the list its book changes, and nobody tells us.
    wait(500)
    expect(asked().at(-1)).toBe("add_markets A")
    ok(BOOKS)
    change(A, "0.4500", "5.00")
    expect(bids(A)).toBeNull()

    // Kalshi did not send the book by itself, so it is asked for.
    wait(3_000)
    expect(asked().at(-1)).toBe("get_snapshot A")
    snapshot(A, ["0.4500", "25.00"], { id: line.lastId })
    change(A, "0.4500", "-5.00")
    expect(bids(A)).toEqual([[4_500, 2_000]])
  })

  it("does not go back to a book that is older than what it has", () => {
    const { snapshot, change, bids, asked } = script({ books: [A] })
    snapshot(A, ["0.4500", "10.00"])
    change(A, "0.4500", "5.00")
    // The first book again, late or for the second time.
    snapshot(A, ["0.4500", "10.00"], { seq: 1 })
    expect(bids(A)).toEqual([[4_500, 1_500]])
    expect(asked().filter((what) => what.startsWith("get_snapshot"))).toEqual(
      []
    )
  })

  it("asks whether a quiet book channel is still there, and opens it again when it is not", () => {
    const { line, snapshot, wait, bids, asked, open } = script({ books: [A] })
    snapshot(A, ["0.4500", "10.00"])
    // Kalshi closed the channel, and its word about that never arrived.
    wait(9_000)
    expect(asked().filter((what) => what.startsWith("get_snapshot"))).toEqual(
      []
    )
    wait(2_000)
    expect(asked().at(-1)).toBe("get_snapshot A")
    const msg = { code: 7, msg: "Unknown subscription ID" }
    line.hear({ id: line.lastId, type: "error", msg })
    expect(bids(A)).toBeNull()

    wait(1_000)
    expect(asked().at(-1)).toBe("subscribe A")
    open()
    snapshot(A, ["0.4500", "30.00"], { seq: 1 })
    expect(bids(A)).toEqual([[4_500, 3_000]])
  })

  it("leaves a quiet book channel alone when it answers", () => {
    const { line, snapshot, change, wait, bids, asked } = script({
      books: [A],
    })
    snapshot(A, ["0.4500", "10.00"])
    wait(11_000)
    expect(asked().at(-1)).toBe("get_snapshot A")
    snapshot(A, ["0.4500", "10.00"], { id: line.lastId })
    change(A, "0.4500", "5.00")
    expect(bids(A)).toEqual([[4_500, 1_500]])
    // Changes are coming in, so there is nothing to ask.
    for (let i = 0; i < 30; i++) {
      wait(1_000)
      change(A, "0.4500", "1.00")
    }
    expect(asked().filter((what) => what === "get_snapshot A")).toHaveLength(1)
  })

  /** Runs the clock and answers pings after a moment, as Kalshi does. Returns how old the price of A got. */
  function pass(
    { line, clock, wait, only }: ReturnType<typeof script>,
    ms: number,
    onStep: () => void = () => undefined
  ): number {
    let oldest = 0
    let answered = line.pings.length
    const until = clock.now() + ms
    while (clock.now() < until) {
      wait(50)
      while (answered < line.pings.length) line.pong(line.pings[answered++])
      onStep()
      const quote = only("quotes").at(-1)?.quotes.at(-1)
      oldest = Math.max(oldest, clock.now() - (quote?.ts ?? 0))
    }
    return oldest
  }

  /** Sends the book of A whenever it is asked for, which is now and then. Nothing else may be. */
  function answerBooks({
    line,
    snapshot,
    asked,
  }: ReturnType<typeof script>): () => void {
    let answered = line.sent.length
    return () => {
      if (line.sent.length === answered) return
      answered = line.sent.length
      expect(asked().at(-1)).toBe("get_snapshot A")
      snapshot(A, ["0.4500", "10.00"], { id: line.lastId })
    }
  }

  describe("prices in a quiet market", () => {
    it("stay young while Kalshi answers, for as long as it lasts", () => {
      const test = script({ books: [A] })
      const { line, snapshot, only, clock } = test
      snapshot(A, ["0.4500", "10.00"])
      const oldest = pass(test, 60_000, answerBooks(test))
      // Two seconds is what the bot allows. The rest is for the way here and for its own look.
      expect(oldest).toBeLessThan(1_500)
      expect(only("quotes").at(-1)?.quotes).toMatchObject([
        { ticker: A, bid: 4_500 },
      ])
      // No more than one question a second.
      expect(line.pings.length).toBeLessThanOrEqual(61)
      // The time is never one that has not come yet.
      for (const { quotes } of only("quotes"))
        for (const { ts } of quotes) expect(ts).toBeLessThan(clock.now())
    })

    it("are as new as Kalshi's last word, whatever it was about", () => {
      const test = script({ books: [A] })
      const { snapshot, clock, index } = test
      snapshot(A, ["0.4500", "10.00"])
      const answer = answerBooks(test)
      let spokeTs = clock.now()
      const oldest = pass(test, 60_000, () => {
        answer()
        // Only the index arrives, at no round moment.
        if (clock.now() - spokeTs < 700) return
        index()
        spokeTs = clock.now()
      })
      // Its word is passed on at the next look, a tenth of a second later.
      expect(oldest).toBeLessThanOrEqual(800)
    })

    it("are said again only when Kalshi has said something newer", () => {
      const { snapshot, wait, index, only } = script({ books: [A] })
      snapshot(A, ["0.4500", "10.00"])
      wait(1_000)
      expect(only("quotes")).toHaveLength(1)
      index()
      wait(200)
      expect(only("quotes")).toHaveLength(2)
    })

    it("grow old from the moment Kalshi stops answering", () => {
      const test = script({ books: [A] })
      const { snapshot, wait, only, clock } = test
      snapshot(A, ["0.4500", "10.00"])
      pass(test, 5_000)
      const heardTs = clock.now()
      wait(5_000)
      expect(only("quotes").at(-1)?.quotes[0]?.ts).toBeLessThanOrEqual(heardTs)
    })

    it("grow old when Kalshi answers and has nothing to say about order books any more", () => {
      const test = script({ books: [A] })
      const { snapshot, asked, only, clock } = test
      snapshot(A, ["0.4500", "10.00"])
      const heardTs = clock.now()
      // The channel is gone, and nobody answers when we ask for the book.
      pass(test, 18_000)
      expect(asked().at(-1)).toBe("get_snapshot A")
      const ts = only("quotes").at(-1)?.quotes[0]?.ts ?? 0
      expect(ts).toBeGreaterThan(heardTs + 11_000)
      expect(ts).toBeLessThan(heardTs + 14_000)
    })

    it.each([
      ["ahead", 5_000],
      ["behind", -5_000],
    ])("have the right age when our clock is 5 seconds %s", (_way, aheadMs) => {
      const test = script({ books: [A] }, aheadMs)
      const { snapshot, wait, only, clock, socket } = test
      const age = (): number => {
        const quote = only("quotes").at(-1)?.quotes.at(-1)
        return quote ? quoteAge(quote, clock.now() + aheadMs) : Infinity
      }
      snapshot(A, ["0.4500", "10.00"])
      const answer = answerBooks(test)
      let oldest = 0
      pass(test, 60_000, () => {
        answer()
        oldest = Math.max(oldest, age())
        expect(age()).toBeGreaterThanOrEqual(0)
      })
      expect(oldest).toBeLessThan(1_500)
      expect(socket.status()).toMatchObject({ isLive: true, problem: null })
      expect(socket.status().clockGapMs).toBeCloseTo(-aheadMs, -2)

      // Kalshi goes silent, and from here on nobody confirms the price.
      const before = age()
      wait(2_001)
      expect(age()).toBe(before + 2_001)
      // Kalshi's own time stays on it, for whatever is compared with other times of Kalshi.
      expect(only("quotes").at(-1)?.quotes[0]?.ts).toBeLessThan(clock.now())
    })

    it("are not asked about while messages say that they are right", () => {
      const test = script({ books: [A] })
      const { line, snapshot, change, wait } = test
      snapshot(A, ["0.4500", "10.00"])
      for (let i = 0; i < 50; i++) {
        wait(200)
        change(A, "0.4500", "1.00")
      }
      expect(line.pings).toEqual([])
    })
  })

  describe("the age of the index", () => {
    const tickOf = ({ only }: ReturnType<typeof script>) => {
      const tick = only("index").at(-1)?.tick
      if (!tick) throw new Error("no reading")
      return tick
    }

    it.each([
      ["ahead", 5_000],
      ["behind", -5_000],
    ])("is right when our clock is 5 seconds %s", (_way, aheadMs) => {
      const test = script({ books: [A] }, aheadMs)
      const { snapshot, index, clock, socket } = test
      const age = () => quoteAge(tickOf(test), clock.now() + aheadMs)
      snapshot(A, ["0.4500", "10.00"])
      const answer = answerBooks(test)
      let next = clock.now()
      pass(test, 60_000, () => {
        answer()
        if (clock.now() >= next) {
          // On its way for a fifth of a second.
          index(200)
          next += 1_000
          // Never younger than it is.
          expect(age()).toBeGreaterThanOrEqual(200)
        }
        expect(age()).toBeLessThan(2_000)
      })
      expect(socket.status().index.problem).toBeNull()
      expect(socket.status().index.delayMs).toBeLessThan(1_000)
      // The index's own time stays on it: the settlement minute is counted by that.
      expect(tickOf(test).ts).toBeLessThan(clock.now())
      expect(tickOf(test).ts).toBeGreaterThan(clock.now() - 1_500)

      // No reading comes any more.
      const before = age()
      pass(test, 6_000, answer)
      expect(age()).toBe(before + 6_000)
      expect(socket.status().index.problem).toBe(
        "The official index has stopped arriving."
      )
    })

    it("counts from the message when a reading claims to be newer than that", () => {
      const test = script({})
      test.index(-3_000)
      expect(tickOf(test).provenTs).toBeLessThanOrEqual(test.clock.now())
    })

    it("is unknown once our clock was set back, until a new reading is proven", () => {
      const test = script({ books: [A] })
      const { index, setClock, clock, only } = test
      index()
      const { ts } = tickOf(test)
      expect(tickOf(test).provenTs).toBeGreaterThan(0)
      setClock(-1_500)
      pass(test, 1_000)
      expect(tickOf(test)).toMatchObject({ ts, provenTs: 0 })
      const told = only("index").length
      pass(test, 2_000)
      expect(only("index")).toHaveLength(told)
      index()
      const age = quoteAge(tickOf(test), clock.now() - 1_500)
      expect(age).toBeGreaterThanOrEqual(0)
      expect(age).toBeLessThan(2_000)
    })
  })

  describe("a date from the future", () => {
    const AHEAD = 10 * 60_000

    const quotesIn = (events: readonly SocketEvent[]): Quote[] =>
      events.flatMap((event) => (event.type === "quotes" ? event.quotes : []))
    const booksIn = (events: readonly SocketEvent[]): Book[] =>
      events.flatMap((event) => (event.type === "book" ? [event.book] : []))

    /** Kalshi's first message with a date has a wrong one, and prices go out with it. */
    function misled() {
      const test = script({ books: [A] })
      const { clock, events, snapshot, wait } = test
      const sending_ts_ms = clock.now() + AHEAD
      snapshot(A, ["0.4500", "10.00"], { sending_ts_ms })
      wait(200)
      const wrong = quotesIn(events).at(-1)
      expect(wrong?.ts).toBe(sending_ts_ms)
      expect(booksIn(events).at(-1)?.ts).toBe(sending_ts_ms)
      const told = events.length
      /** What it says about A from then on. Every date is right, and the first price shows that the last one's was not. */
      const later = () => {
        const [quotes, books] = [quotesIn, booksIn].map((of) =>
          of(events.slice(told))
        ) as [Quote[], Book[]]
        const [first] = quotes
        expect(wrong && first && isMisdated(wrong, first)).toBe(true)
        // Before any book: whoever listens starts over with the price, and a book has no second time.
        const types = events.slice(told).map(({ type }) => type)
        expect(types.indexOf("quotes")).toBeLessThan(types.indexOf("book"))
        for (const { ts } of [...quotes, ...books])
          expect(ts).toBeLessThanOrEqual(clock.now())
        return { quote: quotes.at(-1), book: books.at(-1) }
      }
      return { ...test, later }
    }

    it("is shown to be wrong by the next price", () => {
      const { change, wait, later } = misled()
      change(A, "0.4500", "5.00")
      wait(200)
      const { quote, book } = later()
      expect(quote).toMatchObject({ ticker: A, bid: 4_500, bidQty: 1_500 })
      expect(book?.bids).toMatchObject([{ price: 4_500, qty: 1_500 }])
    })

    it("is shown to be wrong on the next line, when this one ends before another message", () => {
      const { line, snapshot, open, wait, later } = misled()
      line.drop()
      wait(5_000)
      line.open()
      open()
      snapshot(A, ["0.4600", "20.00"], { seq: 1 })
      wait(200)
      expect(later().quote).toMatchObject({ bid: 4_600 })
    })

    it("counts for no price once three messages have agreed on the time", () => {
      const { clock, events, snapshot, change, wait } = script({ books: [A] })
      snapshot(A, ["0.4500", "10.00"])
      change(A, "0.4500", "1.00")
      change(A, "0.4500", "1.00")
      snapshot(A, ["0.4600", "10.00"], { sending_ts_ms: clock.now() + AHEAD })
      wait(200)
      const quote = quotesIn(events).at(-1)
      expect(quote).toMatchObject({ bid: 4_600 })
      expect(quote?.ts).toBeLessThanOrEqual(clock.now())
    })

    it("on a reading of the index gives way to that of its message, so it holds up none after it", () => {
      const { clock, index, wait, only } = script({})
      const from = clock.now()
      index()
      wait(1_300)
      index(-AHEAD)
      wait(700)
      index()
      // The index comes by the whole second.
      expect(only("index").map(({ tick }) => tick.ts - from)).toEqual([
        0, 1_000, 2_000,
      ])
    })

    it("on every reading of the index changes nothing but their times, also when they come right again", () => {
      const { clock, index, wait, only } = script({})
      const from = clock.now()
      for (const ageMs of [-8_000, -8_000, -8_000, 0, 0]) {
        index(ageMs)
        wait(1_000)
      }
      expect(only("index").map(({ tick }) => tick.ts - from)).toEqual([
        0, 1_000, 2_000, 3_000, 4_000,
      ])
    })
  })

  it("passes on each trade and each index reading once", () => {
    const { hear, only, clock } = script({ trades: [A] })
    const trade = {
      trade_id: "one",
      market_ticker: A,
      ts_ms: clock.now(),
      yes_price_dollars: "0.4700",
      count_fp: "1.00",
      taker_outcome_side: "yes",
    }
    hear("trade", "trade", trade)
    hear("trade", "trade", trade, { seq: 1 })
    expect(only("prints")).toHaveLength(1)

    const reading = (time: number) => ({
      index_id: "BRTI",
      data: JSON.stringify({ time, value: "60000.00" }),
    })
    const first = clock.now()
    hear("cfbenchmarks_value", "cfbenchmarks_value", reading(first))
    // The same reading under a new number, as when the channel starts again.
    hear("cfbenchmarks_value", "cfbenchmarks_value", reading(first))
    hear("cfbenchmarks_value", "cfbenchmarks_value", reading(first + 1_000))
    expect(only("index").map(({ tick }) => tick.ts)).toEqual([
      first,
      first + 1_000,
    ])
  })

  /** Follows a market that Kalshi does not know, and says so every time it is asked. */
  const followUnknown = (ticker: string): boolean[] => {
    const { line, socket, wait, asked } = script({ quotes: [H1] })
    socket.follow({ quotes: [H1, ticker] })
    return [500, 5_500].map((ms) => {
      wait(ms)
      expect(asked().at(-1)).toBe(`add_markets ${names.get(ticker) ?? ""}`)
      const msg = { code: 16, msg: "Market not found" }
      line.hear({ id: line.lastId, type: "error", msg })
      return socket.status().isLive
    })
  }

  it("does not count as live while Kalshi has not confirmed a followed market", () => {
    // Live at first, because Kalshi may take a moment.
    expect(followUnknown(H2)).toEqual([true, false])
  })

  it("does not wait for Kalshi's word on a market that has closed", () => {
    // Nothing new can come about it, so nothing is missing.
    expect(followUnknown(CLOSED)).toEqual([true, true])
  })

  it("does not wait for Kalshi's word on another coin's contract before it opens", () => {
    // It opens in a quarter of an hour. Until then Kalshi may not know it.
    expect(followUnknown(E2)).toEqual([true, true])
    expect(followUnknown(E1)).toEqual([true, false])
  })

  it("does not wait for Kalshi's word on a currency's contract before it opens", () => {
    expect(followUnknown(J2)).toEqual([true, true])
    expect(followUnknown(J1)).toEqual([true, false])
  })

  describe("the connection of another coin", () => {
    const ETHER = { index: "ETHUSD_RTI", series: ["KXETH15M"] }

    it("asks for the index of its coin, and takes no other coin's reading for it", () => {
      const { line, hear, only, clock } = script({}, 0, ETHER)
      const asked = line.sent
        .map(({ params }) => params as Record<string, unknown>)
        .find(({ channels }) =>
          (channels as string[] | undefined)?.includes("cfbenchmarks_value")
        )
      expect(asked).toMatchObject({ index_ids: ["ETHUSD_RTI"] })
      const reading = (value: string, id?: string) => ({
        ...(id !== undefined && { index_id: id }),
        data: JSON.stringify({ time: clock.now(), value }),
      })
      const hearIndex = (value: string, id?: string): void => {
        hear("cfbenchmarks_value", "cfbenchmarks_value", reading(value, id))
      }
      hearIndex("60000.00", "BRTI")
      expect(only("index")).toEqual([])
      hearIndex("3000.25", "ETHUSD_RTI")
      expect(only("index").map(({ tick }) => tick.value)).toEqual([3_000.25])
    })

    it("asks for no index of an underlying that has none there", () => {
      const yen = { index: null, series: ["KXUSDJPY15M"] }
      const { line, socket } = script({}, 0, yen)
      expect(JSON.stringify(line.sent)).not.toContain("cfbenchmarks_value")
      expect(socket.status().index.canArrive).toBe(false)
    })

    it("passes on the news of its own series and of no other", () => {
      const { hear, only } = script({}, 0, ETHER)
      const news = (market_ticker: string): void => {
        hear("market_lifecycle_v2", "market_lifecycle_v2", {
          event_type: "metadata_updated",
          market_ticker,
          floor_strike: 3_000.5,
          strike_type: "greater_or_equal",
        })
      }
      news(A)
      news(E1)
      expect(only("market").map(({ ticker }) => ticker)).toEqual([E1])
    })
  })

  it("says what it is waiting for, and is live again once Kalshi confirms it", () => {
    const { socket, wait, ok } = script({ quotes: [H1] })
    socket.follow({ quotes: [H1, H2] })
    wait(4_000)
    expect(socket.status()).toMatchObject({
      isLive: false,
      problem: "Kalshi has not started sending one of the markets yet.",
    })
    // At once, not at the next look a second later.
    ok("ticker")
    expect(socket.status()).toMatchObject({ isLive: true, problem: null })
  })
})
