import type { MarketSpec } from "@ktrader/core"
import { afterEach, describe, expect, it, vi } from "vitest"

import { Connection } from "./connection"
import type { Channel, Timing } from "./connection"
import { NOON, testClock, windowSpec } from "./testing/markets"
import { MockExchange } from "./testing/mock-exchange"
import type { MockOptions } from "./testing/mock-exchange"
import { asRow, readText } from "./wire"
import type { Frame } from "./wire"

const QUICK: Timing = {
  silenceMs: 10_000,
  answerMs: 60,
  retryMs: 10,
  longestRetryMs: 40,
  refusedMs: 80,
  spacingMs: 5,
  stableMs: 10_000,
  tickMs: 5,
}

const market = (n: number): MarketSpec => windowSpec(NOON + n * 900_000)
const A = market(0).ticker
const B = market(1).ticker
const C = market(2).ticker
const names = new Map([
  [A, "A"],
  [B, "B"],
  [C, "C"],
])
const named = (tickers: string[] = []): string =>
  tickers.map((ticker) => names.get(ticker) ?? ticker).join("+")

const running: { stop: () => unknown }[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const item of running.splice(0).reverse()) await item.stop()
})

/** Notes what one channel hears, in order. */
function listenTo(name: string, extra: Partial<Channel> = {}) {
  const heard: string[] = []
  const frames: Frame[] = []
  const channel: Channel = {
    name,
    byMarket: true,
    onMessage: (frame) => {
      frames.push(frame)
      heard.push(frame.type)
    },
    onOpen: (tickers) => heard.push(`open ${named(tickers)}`),
    onBreak: () => heard.push("break"),
    ...extra,
  }
  return { channel, heard, frames }
}

async function setUp(
  channels: Channel[],
  options: MockOptions = {},
  timing: Partial<Timing> = {}
) {
  const clock = testClock(NOON + 60_000)
  const { now } = clock
  const exchange = await MockExchange.start({ now, ...options })
  for (const n of [0, 1, 2]) exchange.floor.addMarket(market(n))
  const connection = new Connection({
    url: exchange.hosts.socket,
    credentials: exchange.credentials,
    channels,
    now,
    timing: { ...QUICK, ...timing },
  })
  running.push(exchange, connection)
  return { clock, exchange, connection }
}

/** Notes how long the connection waits before each new attempt. Chance is taken out of it. */
function notePauses(): () => unknown[] {
  vi.spyOn(Math, "random").mockReturnValue(1)
  const timeouts = vi.spyOn(globalThis, "setTimeout")
  return () => timeouts.mock.calls.map(([, ms]) => ms)
}

/** The commands so far, as "add_markets B+C". */
const asked = (exchange: MockExchange): string[] =>
  exchange.commands.map(({ cmd, params }) => {
    const { action, market_tickers } = params as {
      action?: string
      market_tickers?: string[]
    }
    return `${action ?? String(cmd)} ${named(market_tickers)}`.trim()
  })

const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const eventually = (check: () => void) =>
  vi.waitFor(check, { interval: 5, timeout: 2_000 })

describe("Connection", () => {
  it("opens each channel with a command of its own", async () => {
    const params = { use_yes_price: true }
    const book = listenTo("orderbook_delta", { params })
    const news = listenTo("market_lifecycle_v2", { byMarket: false })
    const { exchange, connection } = await setUp([book.channel, news.channel])
    connection.want("orderbook_delta", [A])
    connection.start()
    await eventually(() => {
      expect(book.heard).toEqual(["open A", "orderbook_snapshot"])
      expect(news.heard).toEqual(["open "])
    })
    expect(exchange.commands).toEqual([
      {
        id: 1,
        cmd: "subscribe",
        params: {
          channels: ["orderbook_delta"],
          use_yes_price: true,
          market_tickers: [A],
        },
      },
      {
        id: 2,
        cmd: "subscribe",
        params: { channels: ["market_lifecycle_v2"] },
      },
    ])
    expect(connection.has("orderbook_delta", A)).toBe(true)
    expect(connection.has("orderbook_delta", B)).toBe(false)
  })

  it("adds the next market before it drops the last one", async () => {
    const trades = listenTo("trade", { addParams: { extra: 1 } })
    const { exchange, connection } = await setUp([trades.channel])
    connection.want("trade", [A])
    connection.start()
    await eventually(() => expect(trades.heard).toEqual(["open A"]))
    connection.want("trade", [B])
    await eventually(() => {
      expect(asked(exchange)).toEqual([
        "subscribe A",
        "add_markets B",
        "delete_markets A",
      ])
    })
    expect(exchange.commands[1]?.params).toMatchObject({ extra: 1 })
    await eventually(() => expect(connection.has("trade", A)).toBe(false))
    expect(trades.heard).toEqual(["open A", "open B"])

    // Nothing wanted: close the channel. An empty filter would let in every market there is.
    connection.want("trade", [])
    await eventually(() => expect(connection.has("trade")).toBe(false))
    connection.want("trade", [C])
    await eventually(() => expect(connection.has("trade", C)).toBe(true))
    expect(asked(exchange).slice(3)).toEqual(["unsubscribe", "subscribe C"])
  })

  it("adds first also when other markets stay", async () => {
    const trades = listenTo("trade")
    const { exchange, connection } = await setUp([trades.channel])
    connection.want("trade", [A, C])
    connection.start()
    await eventually(() => expect(trades.heard).toEqual(["open A+C"]))
    connection.want("trade", [B, C])
    await eventually(() => {
      expect(asked(exchange).slice(1)).toEqual([
        "add_markets B",
        "delete_markets A",
      ])
    })
  })

  it("keeps the old market when the next one is refused, and tries again later", async () => {
    const trades = listenTo("trade")
    const { exchange, connection } = await setUp(
      [trades.channel],
      {},
      { answerMs: 200 }
    )
    connection.want("trade", [A])
    connection.start()
    await eventually(() => expect(trades.heard).toEqual(["open A"]))
    exchange.refuseCommand("add_markets", 11)
    connection.want("trade", [B])
    await later(100)
    expect(asked(exchange)).toEqual(["subscribe A", "add_markets B"])
    expect(connection.has("trade", A)).toBe(true)
    await eventually(() => expect(connection.has("trade", A)).toBe(false))
    expect(asked(exchange)).toEqual([
      "subscribe A",
      "add_markets B",
      "add_markets B",
      "delete_markets A",
    ])
  })

  it("does not let one unknown market keep a whole ladder out", async () => {
    const trades = listenTo("trade")
    // Long enough that no command is repeated for lack of an answer on a slow computer.
    const timing = { answerMs: 3_000 }
    const { exchange, connection } = await setUp([trades.channel], {}, timing)
    const ladder = Array.from({ length: 100 }, (_, i) => `RUNG-${i}`)
    for (const ticker of ladder)
      exchange.floor.addMarket({ ...market(0), ticker })
    connection.want("trade", [
      ...ladder.slice(0, 60),
      "NO-SUCH-MARKET",
      ...ladder.slice(60),
    ])
    connection.start()
    await eventually(() => {
      expect(ladder.every((rung) => connection.has("trade", rung))).toBe(true)
    })
    expect(connection.has("trade", "NO-SUCH-MARKET")).toBe(false)
    // One by one it would take a hundred.
    expect(exchange.commands.length).toBeLessThan(25)
  })

  it("asks once for books to be sent again, and only for those it still follows", async () => {
    const book = listenTo("orderbook_delta")
    const { clock, exchange, connection } = await setUp(
      [book.channel],
      {},
      { spacingMs: 10_000, answerMs: 60_000, silenceMs: 1e9 }
    )
    connection.want("orderbook_delta", [A, B])
    connection.start()
    await eventually(() => expect(book.heard).toHaveLength(3))
    // All of this has to wait for the pause between two commands.
    connection.refresh("orderbook_delta", [A, B, C])
    connection.want("orderbook_delta", [A, C])
    const after = async (check: () => void) => {
      clock.jump(10_000)
      await eventually(check)
    }
    await after(() => expect(book.heard).toHaveLength(4))
    await after(() => expect(connection.has("orderbook_delta", C)).toBe(true))
    await after(() => expect(connection.has("orderbook_delta", B)).toBe(false))
    clock.jump(10_000)
    await later(50)
    expect(asked(exchange)).toEqual([
      "subscribe A+B",
      "get_snapshot A",
      "add_markets C",
      "delete_markets B",
    ])
  })

  it("does not keep asking to remove a market that Kalshi has dropped by itself", async () => {
    const trades = listenTo("trade")
    const { exchange, connection } = await setUp([trades.channel])
    connection.want("trade", [A, B])
    connection.start()
    await eventually(() => expect(trades.heard).toEqual(["open A+B"]))
    exchange.refuseCommand("delete_markets", 11)
    connection.want("trade", [B])
    await eventually(() => expect(connection.has("trade", A)).toBe(false))
    await later(50)
    expect(asked(exchange)).toEqual(["subscribe A+B", "delete_markets A"])
  })

  it("notices a skipped message at the next one", async () => {
    const book = listenTo("orderbook_delta")
    const { exchange, connection } = await setUp([book.channel])
    connection.want("orderbook_delta", [A])
    connection.start()
    await eventually(() => expect(book.heard).toHaveLength(2))
    exchange.floor.setBook(A, { bid: [[4_000, 100]] })
    exchange.skip("orderbook_delta")
    exchange.floor.setBook(A, { bid: [[4_000, 200]] })
    await later(20)
    expect(book.heard.slice(2)).toEqual(["orderbook_delta"])
    exchange.floor.setBook(A, { bid: [[4_000, 300]] })
    await eventually(() => {
      expect(book.heard.slice(2)).toEqual([
        "orderbook_delta",
        "break",
        "orderbook_delta",
      ])
    })
    connection.refresh("orderbook_delta", [A, B])
    await eventually(() => expect(book.heard.at(-1)).toBe("orderbook_snapshot"))
    // B was never confirmed, so asking for its book would be an error.
    expect(asked(exchange).at(-1)).toBe("get_snapshot A")
  })

  it("counts the answers to its own commands too", async () => {
    const trades = listenTo("trade")
    const { exchange, connection } = await setUp([trades.channel])
    connection.want("trade", [A])
    connection.start()
    await eventually(() => expect(trades.heard).toHaveLength(1))
    exchange.floor.setBook(A, { ask: [[5_000, 1_000]] })
    exchange.floor.trade(A, "yes", 5_000, 100)
    connection.want("trade", [A, B])
    await eventually(() => expect(connection.has("trade", B)).toBe(true))
    exchange.floor.trade(A, "yes", 5_000, 100)
    await eventually(() =>
      expect(trades.heard).toEqual(["open A", "trade", "open B", "trade"])
    )
  })

  it.each([
    ["with a goodbye", true],
    ["without one", false],
  ])("opens a channel again when Kalshi ends it %s", async (_, goodbye) => {
    const book = listenTo("orderbook_delta")
    const news = listenTo("market_lifecycle_v2", { byMarket: false })
    const { exchange, connection } = await setUp([book.channel, news.channel])
    connection.want("orderbook_delta", [A])
    connection.start()
    await eventually(() => expect(book.heard).toHaveLength(2))
    exchange.endChannel("orderbook_delta", goodbye)
    await eventually(() => {
      expect(book.heard).toEqual([
        "open A",
        "orderbook_snapshot",
        "break",
        "open A",
        "orderbook_snapshot",
      ])
    })
    expect(news.heard).toEqual(["open "])
  })

  it("opens a channel again when Kalshi no longer knows it", async () => {
    const trades = listenTo("trade")
    const { exchange, connection } = await setUp([trades.channel])
    connection.want("trade", [A])
    connection.start()
    await eventually(() => expect(trades.heard).toEqual(["open A"]))
    exchange.refuseCommand("add_markets", 7)
    connection.want("trade", [A, B])
    await eventually(() =>
      expect(trades.heard).toEqual(["open A", "break", "open A+B"])
    )
    expect(connection.has("trade", B)).toBe(true)
    expect(asked(exchange)).toEqual([
      "subscribe A",
      "add_markets B",
      "subscribe A+B",
    ])
  })

  it("survives an answer that it cannot read", async () => {
    const news = listenTo("market_lifecycle_v2", { byMarket: false })
    const { exchange, connection } = await setUp([news.channel])
    // JSON has no such number, so this arrives as an error without a code.
    exchange.refuseCommand("subscribe", NaN)
    connection.start()
    await eventually(() => expect(news.heard).toEqual(["break", "open "]))
    exchange.announce({}, "subscribed")
    exchange.announce({ event_type: "created" })
    await eventually(() =>
      expect(news.heard.slice(2)).toEqual(["break", "market_lifecycle_v2"])
    )
    expect(exchange.connections).toBe(1)
  })

  it("repeats a command that Kalshi did not get round to", async () => {
    const trades = listenTo("trade")
    const { exchange, connection } = await setUp([trades.channel])
    connection.want("trade", [A])
    connection.start()
    await eventually(() => expect(trades.heard).toEqual(["open A"]))
    exchange.refuseCommand("add_markets", 18)
    connection.want("trade", [A, B, C])
    await eventually(() => expect(trades.heard).toEqual(["open A", "open B+C"]))
    expect(asked(exchange).slice(1)).toEqual([
      "add_markets B+C",
      "add_markets B+C",
    ])
  })

  it("starts over after a disconnect", async () => {
    const book = listenTo("orderbook_delta")
    const { exchange, connection } = await setUp([book.channel])
    connection.want("orderbook_delta", [A, B])
    connection.start()
    await eventually(() => expect(book.heard).toHaveLength(3))
    exchange.refuse = 503
    exchange.disconnect()
    await eventually(() =>
      expect(connection.problem).toBe("Kalshi refused the connection (503).")
    )
    expect(connection.isOpen).toBe(false)
    expect(connection.has("orderbook_delta", A)).toBe(false)
    exchange.refuse = null
    await eventually(() => expect(book.heard).toHaveLength(7))
    expect(book.heard.slice(3, 5)).toEqual(["break", "open A+B"])
    expect(connection.problem).toBeNull()
  })

  it("hangs up on a connection that has gone silent, but not on a quiet one", async () => {
    const news = listenTo("market_lifecycle_v2", { byMarket: false })
    const { exchange, connection } = await setUp(
      [news.channel],
      { pingMs: 20 },
      { silenceMs: 100 }
    )
    connection.start()
    await eventually(() => expect(news.heard).toEqual(["open "]))
    // Only pings arrive.
    await later(250)
    expect(news.heard).toEqual(["open "])
    exchange.silent = true
    await eventually(() => expect(news.heard).toEqual(["open ", "break"]))
    exchange.silent = false
    await eventually(() => expect(news.heard.at(-1)).toBe("open "))
  })

  it("waits longer after each failure, and starts over once a connection was good", async () => {
    const pauses = notePauses()
    const { clock, exchange, connection } = await setUp(
      [],
      {},
      { retryMs: 10, longestRetryMs: 35, silenceMs: 1e9 }
    )
    exchange.refuse = 503
    connection.start()
    await eventually(() => expect(pauses().length).toBeGreaterThan(3))
    expect(pauses().slice(0, 4)).toEqual([10, 20, 35, 35])

    const nextPause = async (openMs: number) => {
      exchange.refuse = null
      await eventually(() => expect(connection.isOpen).toBe(true))
      clock.jump(openMs)
      const before = pauses().length
      exchange.refuse = 503
      exchange.disconnect()
      await eventually(() => expect(pauses().length).toBeGreaterThan(before))
      return pauses()[before]
    }
    expect(await nextPause(0)).toBe(35)
    expect(await nextPause(QUICK.stableMs)).toBe(10)
  })

  it.each([
    [503, "Kalshi refused the connection (503).", [10, 20]],
    [429, "Kalshi says there are too many connections.", [80, 80]],
    [
      401,
      "Kalshi refused the API key, or this computer's clock is wrong.",
      [10, 80],
    ],
  ])("says why and comes back in time after a %i", async (code, why, then) => {
    const pauses = notePauses()
    const { exchange, connection } = await setUp([])
    exchange.refuse = code
    connection.start()
    await eventually(() => expect(pauses().length).toBeGreaterThan(1))
    expect(pauses().slice(0, 2)).toEqual(then)
    expect(connection.problem).toBe(why)
  })

  it("tries a refused key once more at once, and then only now and then", async () => {
    const news = listenTo("market_lifecycle_v2", { byMarket: false })
    const { exchange, connection } = await setUp([news.channel])
    exchange.refuse = 401
    connection.start()
    await eventually(() =>
      expect(connection.problem).toMatch(/refused the API key/)
    )
    await eventually(() => expect(connection.isRefused).toBe(true))
    exchange.refuse = null
    await later(40)
    expect(connection.isOpen).toBe(false)
    await eventually(() => expect(connection.isOpen).toBe(true))
    expect(connection.isRefused).toBe(false)
  })

  it("signs each attempt afresh", async () => {
    // Half a minute later the first signature would no longer be good.
    const clock = testClock(NOON)
    const exchange = await MockExchange.start({ now: clock.now })
    const connection = new Connection({
      url: exchange.hosts.socket,
      credentials: exchange.credentials,
      channels: [],
      now: clock.now,
      timing: { ...QUICK, silenceMs: 1e9 },
    })
    running.push(exchange, connection)
    connection.start()
    await eventually(() => expect(connection.isOpen).toBe(true))
    clock.jump(3_600_000)
    exchange.refuse = 503
    exchange.disconnect()
    await eventually(() => expect(connection.problem).toMatch(/503/))
    exchange.refuse = null
    await eventually(() => expect(connection.isOpen).toBe(true))
  })

  it("goes on without a channel the key may not read", async () => {
    const index = listenTo("cfbenchmarks_value", { byMarket: false })
    const news = listenTo("market_lifecycle_v2", { byMarket: false })
    const { exchange, connection } = await setUp(
      [index.channel, news.channel],
      { notAllowed: ["cfbenchmarks_value"] }
    )
    connection.start()
    await eventually(() => {
      expect(connection.refusal("cfbenchmarks_value")).toBe("Error 9")
      expect(news.heard).toEqual(["open "])
    })
    await later(100)
    expect(asked(exchange)).toEqual(["subscribe", "subscribe"])
    expect(connection.refusal("market_lifecycle_v2")).toBeNull()
  })

  it("slows down when Kalshi says so", async () => {
    const book = listenTo("orderbook_delta")
    const { exchange, connection } = await setUp(
      [book.channel],
      {},
      { spacingMs: 20 }
    )
    exchange.refuseCommand("subscribe", 27)
    connection.want("orderbook_delta", [A, B])
    const started = performance.now()
    connection.start()
    await eventually(() => expect(book.heard[0]).toBe("open A+B"))
    expect(performance.now() - started).toBeGreaterThanOrEqual(80)
  })

  it("asks again when there is no answer, and gives up on a connection that never answers", async () => {
    const trades = listenTo("trade")
    const timing = { answerMs: 200 }
    const { exchange, connection } = await setUp([trades.channel], {}, timing)
    connection.want("trade", [A])
    exchange.refuseCommand("subscribe", null)
    connection.start()
    await eventually(() => expect(trades.heard).toEqual(["open A"]))
    expect(asked(exchange)).toEqual(["subscribe A", "subscribe A"])

    const dead = listenTo("trade")
    const other = await setUp([dead.channel], {}, timing)
    other.connection.want("trade", [A])
    for (let i = 0; i < 3; i++) other.exchange.refuseCommand("subscribe", null)
    other.connection.start()
    await eventually(() => expect(dead.heard).toEqual(["open A"]))
    // Three went unanswered, and the fourth went over a new connection.
    expect(other.exchange.commands).toHaveLength(4)
    expect(other.exchange.connections).toBe(2)
  })

  it("opens a channel when the answer comes late", async () => {
    const news = listenTo("market_lifecycle_v2", { byMarket: false })
    const { exchange, connection } = await setUp(
      [news.channel],
      { answerDelayMs: 90 },
      { spacingMs: 1_000 }
    )
    connection.start()
    await eventually(() => expect(news.heard).toEqual(["open "]))
    expect(asked(exchange)).toEqual(["subscribe"])
    expect(connection.has("market_lifecycle_v2")).toBe(true)
  })

  it("treats a message it cannot read as a missed one", async () => {
    const news = listenTo("market_lifecycle_v2", {
      byMarket: false,
      onMessage: ({ msg }) => {
        readText(asRow(msg, "news"), "market_ticker")
      },
    })
    const { exchange, connection } = await setUp([news.channel])
    connection.start()
    await eventually(() => expect(news.heard).toEqual(["open "]))
    exchange.announce({ event_type: "created" })
    await eventually(() => expect(news.heard).toEqual(["open ", "break"]))
  })

  it("knows Kalshi's time only from the connection it has", async () => {
    const news = listenTo("market_lifecycle_v2", { byMarket: false })
    const { exchange, connection } = await setUp([news.channel])
    expect(connection.sentTs).toBeNull()
    connection.start()
    await eventually(() => expect(news.heard).toEqual(["open "]))
    expect(connection.sentTs).toBeGreaterThan(NOON)
    exchange.saysWhen = false
    exchange.disconnect()
    await eventually(() => {
      expect(news.heard).toEqual(["open ", "break", "open "])
    })
    expect(connection.sentTs).toBeNull()
  })

  it("knows how late messages are, and does not mind a single one", async () => {
    const news = listenTo("market_lifecycle_v2", { byMarket: false })
    const { exchange, connection } = await setUp([news.channel])
    connection.start()
    await eventually(() => expect(news.heard).toEqual(["open "]))
    const hear = async (count: number) => {
      const before = news.heard.length
      for (let i = 0; i < count; i++)
        exchange.announce({ event_type: "created" })
      await eventually(() => expect(news.heard).toHaveLength(before + count))
    }
    await hear(30)
    exchange.transitMs = 5_000
    await hear(1)
    expect(connection.delayMs).toBeLessThan(2_500)
    await hear(20)
    expect(connection.delayMs).toBeGreaterThanOrEqual(5_000)
    // The next connection is judged by its own messages.
    exchange.transitMs = 0
    exchange.disconnect()
    await eventually(() => expect(news.heard.at(-1)).toBe("open "))
    expect(connection.delayMs).toBeLessThan(2_500)
  })

  it("starts afresh after a stop", async () => {
    const news = listenTo("market_lifecycle_v2", { byMarket: false })
    const { exchange, connection } = await setUp([news.channel])
    exchange.refuse = 401
    connection.start()
    await eventually(() => expect(connection.isRefused).toBe(true))
    connection.stop()
    exchange.refuse = null
    connection.start()
    expect(connection.isRefused).toBe(false)
    expect(connection.problem).toBeNull()
    await eventually(() => expect(news.heard).toEqual(["open "]))

    connection.stop()
    connection.start()
    // It is running already.
    connection.start()
    const heard = ["open ", "break", "open "]
    await eventually(() => expect(news.heard).toEqual(heard))
    await later(100)
    expect(news.heard).toEqual(heard)
    expect(exchange.connections).toBe(2)
  })

  it("stops for good", async () => {
    const news = listenTo("market_lifecycle_v2", { byMarket: false })
    const { exchange, connection } = await setUp([news.channel])
    connection.start()
    await eventually(() => expect(news.heard).toEqual(["open "]))
    connection.stop()
    expect(news.heard).toEqual(["open ", "break"])
    await later(100)
    expect(exchange.commands).toHaveLength(1)
    expect(connection.isOpen).toBe(false)
  })

  it("pays no attention to what was still on its way when it stopped", async () => {
    let isFirst = true
    const trades = listenTo("trade")
    const news = listenTo("market_lifecycle_v2", {
      byMarket: false,
      // The answer for the other channel is already here, right behind this one.
      onOpen: () => {
        if (isFirst) connection.stop()
        isFirst = false
      },
    })
    const { connection } = await setUp([news.channel, trades.channel])
    connection.want("trade", [A])
    connection.start()
    await eventually(() => expect(isFirst).toBe(false))
    await later(20)
    expect(connection.has("trade")).toBe(false)
    connection.start()
    await eventually(() => expect(trades.heard).toEqual(["open A"]))
  })

  it("does not come back when it is stopped while it waits for the next attempt", async () => {
    notePauses()
    const timing = { retryMs: 200, longestRetryMs: 200 }
    const { exchange, connection } = await setUp([], {}, timing)
    exchange.refuse = 503
    connection.start()
    await eventually(() => expect(connection.problem).toMatch(/503/))
    connection.stop()
    exchange.refuse = null
    await later(300)
    expect(exchange.connections).toBe(0)
  })
})
