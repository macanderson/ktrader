import { generateKeyPairSync } from "node:crypto"

import type { MarketSpec } from "@ktrader/core"
import { afterEach, describe, expect, it, vi } from "vitest"

import { Connection } from "./connection"
import type { Channel, Timing } from "./connection"
import { NOON, testClock, windowSpec } from "./testing/markets"
import { MockExchange } from "./testing/mock-exchange"
import type { MockOptions } from "./testing/mock-exchange"
import { ScriptLine } from "./testing/script-line"
import { StepClock } from "./testing/step-clock"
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
/** Never used to sign anything: a scripted line needs no signature. */
const KEY = generateKeyPairSync("ed25519").privateKey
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

  it("reads a message by itself, or inside `onArrival` when somebody wants to know when it came", async () => {
    const clock = testClock(NOON + 60_000)
    const { now } = clock
    const exchange = await MockExchange.start({ now })
    exchange.floor.addMarket(market(0))
    const book = listenTo("orderbook_delta")
    const order: string[] = []
    book.channel.onMessage = (frame) => order.push(frame.type)
    const connection = new Connection({
      url: exchange.hosts.socket,
      credentials: exchange.credentials,
      channels: [book.channel],
      now,
      timing: QUICK,
      onArrival: (handle) => {
        order.push("arrived")
        handle()
      },
    })
    running.push(exchange, connection)
    connection.want("orderbook_delta", [A])
    connection.start()
    await eventually(() => {
      expect(order).toContain("orderbook_snapshot")
    })
    expect(order[order.indexOf("orderbook_snapshot") - 1]).toBe("arrived")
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

  it.each([-600_000, 600_000])(
    "signs by Kalshi's time on a computer whose clock is %i ms off",
    async (offMs) => {
      const news = listenTo("market_lifecycle_v2", { byMarket: false })
      const clock = testClock(NOON)
      const exchange = await MockExchange.start({ now: clock.now })
      const connection = new Connection({
        url: exchange.hosts.socket,
        credentials: exchange.credentials,
        channels: [news.channel],
        now: () => clock.now() + offMs,
        timing: { ...QUICK, refusedMs: 1e9 },
      })
      running.push(exchange, connection)
      connection.start()
      // The first signature is turned down, and that answer says what time it is.
      await eventually(() => expect(news.heard).toEqual(["open "]))
      for (let n = 0; n < 3; n++) exchange.announce({ event_type: "created" })
      await eventually(() => expect(connection.clockGapMs).not.toBeNull())
      expect(connection.clockGapMs).toBeCloseTo(-offMs, -3)
      // From then on it is known from the messages.
      exchange.tellsTime = false
      exchange.disconnect()
      await eventually(() => expect(news.heard).toContain("break"))
      await eventually(() => expect(connection.isOpen).toBe(true))
      expect(exchange.connections).toBe(2)
    }
  )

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

/** Kalshi's side written out message by message, on a clock that only moves when told to. */
describe("Connection, message by message", () => {
  const BOOKS = "orderbook_delta"
  const TIMING = { answerMs: 1_000, spacingMs: 50, tickMs: 50 }

  /** @param isCorrected Whether what the connection measures moves the caller's clock. */
  function script(channels: Channel[], isCorrected = false) {
    const clock = new StepClock(NOON)
    const line = new ScriptLine()
    /** What the caller's clock was moved by. Null until it was. */
    let ahead: number | null = null
    const shown = (): number => clock.now() + (ahead ?? 0)
    const measure = {
      base: clock.now,
      ahead: () => ahead,
      set: (ms: number) => {
        ahead = ms
      },
      pings: { opened: 0, sent: 0, answered: 0, slowestMs: 0 },
    }
    /** What `asOfTs` was at every answer to a ping. */
    const answers: (number | null)[] = []
    const connection = new Connection({
      url: "wss://script.test",
      credentials: { keyId: "script", privateKey: KEY },
      channels,
      now: shown,
      ...(isCorrected && { measure }),
      // The longest pause each time.
      random: () => 1,
      dial: line.dial,
      timers: clock.timers,
      timing: { ...QUICK, ...TIMING },
      onPong: () => answers.push(connection.asOfTs),
    })
    const wait = (ms: number): void => {
      clock.runUntil(clock.now() + ms)
    }
    const subscribed = (sid: number, id = line.lastId, channel = BOOKS) => {
      line.hear({ id, type: "subscribed", msg: { channel, sid } })
    }
    /** A message about a market, as a change to its order book would be. */
    const change = (sid: number, seq: number, ticker: string): void => {
      const msg = { market_ticker: ticker }
      line.hear({ type: "orderbook_delta", sid, seq, msg })
    }
    const ok = (sid: number, seq: number, id = line.lastId): void => {
      line.hear({ id, sid, seq, type: "ok", msg: {} })
    }
    /** A message that says when it left, `transitMs` ago by a clock that is `aheadMs` ahead of ours. */
    const say = (transitMs: number, aheadMs = 0): void => {
      const sentTs = clock.now() - transitMs + aheadMs
      line.hear({ type: "hello", msg: {}, sending_ts_ms: sentTs })
    }
    return {
      clock,
      shown,
      line,
      connection,
      wait,
      subscribed,
      change,
      ok,
      say,
      answers,
      pings: measure.pings,
    }
  }

  it("counts the pings, their answers, and how often it was opened, for whoever measures", () => {
    const { connection, line, wait, pings } = script([], true)
    connection.start()
    // Nobody can be asked yet.
    connection.ping()
    line.open()
    expect(pings).toEqual({ opened: 1, sent: 0, answered: 0, slowestMs: 0 })
    for (const tookMs of [80, 240, 120]) {
      connection.ping()
      // The first one is still on its way.
      connection.ping()
      wait(tookMs)
      line.pong()
    }
    expect(pings).toEqual({ opened: 1, sent: 3, answered: 3, slowestMs: 240 })
    // This one gets no answer in its second, and what comes for it later is too late.
    connection.ping()
    wait(TIMING.answerMs)
    connection.ping()
    line.pong(line.pings.at(-2))
    expect(pings).toMatchObject({ sent: 5, answered: 3 })
    line.drop()
    wait(QUICK.longestRetryMs)
    line.open()
    expect(pings).toEqual({ opened: 2, sent: 5, answered: 3, slowestMs: 240 })
  })

  describe("the answer to a ping", () => {
    /** A line that has just opened. */
    function opened() {
      const test = script([])
      expect(test.connection.asOfTs).toBeNull()
      test.connection.start()
      test.line.open()
      return test
    }

    it("says up to when everything has arrived, by Kalshi's clock", () => {
      const { clock, line, connection, wait, say, answers } = opened()
      const AHEAD = 3_000
      say(40, AHEAD)
      expect(connection.asOfTs).toBe(clock.now() - 40 + AHEAD)
      wait(5_000)
      const askedTs = clock.now()
      connection.ping()
      wait(80)
      expect(connection.asOfTs).toBe(askedTs - 5_000 - 40 + AHEAD)
      line.pong()
      // From when the ping left, not from when the answer came.
      expect(connection.asOfTs).toBe(askedTs - 40 + AHEAD)
      expect(answers).toEqual([askedTs - 40 + AHEAD])
      // It is no message, so what the last message said stays as it is.
      expect(connection.sentTs).toBe(askedTs - 5_000 - 40 + AHEAD)
    })

    it("is not held back by one message that took long", () => {
      const { clock, line, connection, wait, say } = opened()
      say(40)
      wait(100)
      say(4_000)
      wait(1_000)
      const askedTs = clock.now()
      connection.ping()
      line.pong()
      expect(connection.asOfTs).toBe(askedTs - 40)
    })

    it("never makes the time run back", () => {
      const { clock, line, connection, wait, say } = opened()
      say(40)
      wait(1_000)
      connection.ping()
      wait(500)
      say(10)
      const saidTs = clock.now() - 10
      line.pong()
      expect(connection.asOfTs).toBe(saidTs)
      wait(1_000)
      connection.ping()
      line.pong()
      const provenTs = connection.asOfTs
      // A message that left before the ping and was overtaken.
      say(900)
      expect(connection.asOfTs).toBe(provenTs)
    })

    it("goes by our own clock until Kalshi says the time", () => {
      const { clock, line, connection, wait, say } = opened()
      expect(connection.asOfTs).toBe(clock.now())
      wait(2_000)
      const askedTs = clock.now()
      connection.ping()
      wait(50)
      line.pong()
      expect(connection.asOfTs).toBe(askedTs)
      // Kalshi's clock turns out to be behind. From here on it is the only one that counts.
      say(40, -10_000)
      expect(connection.asOfTs).toBe(clock.now() - 40 - 10_000)
    })

    it("counts only when it answers the question that is open", () => {
      const { clock, line, connection, wait, answers } = opened()
      const openedTs = clock.now()
      line.pong("never asked")
      wait(100)
      connection.ping()
      // One at a time.
      connection.ping()
      expect(line.pings).toHaveLength(1)
      line.pong("something else")
      expect(connection.asOfTs).toBe(openedTs)

      // No answer for as long as an answer may take, so it asks again. The old answer is worth nothing then.
      wait(TIMING.answerMs)
      connection.ping()
      expect(line.pings).toHaveLength(2)
      line.pong(line.pings[0])
      expect(connection.asOfTs).toBe(openedTs)
      line.pong()
      expect(connection.asOfTs).toBe(clock.now())
      // The same answer twice.
      wait(100)
      line.pong()
      expect(answers).toHaveLength(1)
    })

    it("does not carry over to the next connection", () => {
      const { clock, line, connection, wait, say } = opened()
      say(40, 60_000)
      connection.ping()
      line.pong()
      connection.ping()
      line.drop()
      // Nobody to ask.
      connection.ping()
      expect(line.pings).toHaveLength(2)
      wait(QUICK.longestRetryMs)
      line.open()
      const openedTs = clock.now()
      expect(connection.asOfTs).toBe(openedTs)
      wait(100)
      line.pong()
      expect(connection.asOfTs).toBe(openedTs)
      connection.ping()
      expect(line.pings).toHaveLength(3)
    })

    it("does not count as a sign that Kalshi still talks to us", () => {
      const { clock, line, connection, wait } = opened()
      const openedTs = clock.now()
      wait(1_000)
      connection.ping()
      line.pong()
      expect(connection.heardTs).toBe(openedTs)
      wait(QUICK.silenceMs)
      expect(connection.isOpen).toBe(false)
    })
  })

  describe("the moment up to which everything has arrived, by our own clock", () => {
    /** Kalshi's clock minus ours. */
    const GAPS = [-5_000, 0, 5_000]

    function opened(isCorrected = false) {
      const test = script([], isCorrected)
      test.connection.start()
      test.line.open()
      return test
    }

    it.each(GAPS)("is right when Kalshi's clock differs by %i ms", (gapMs) => {
      const { clock, line, connection, wait, say } = opened()
      connection.ping()
      const askedTs = clock.now()
      wait(80)
      line.pong()
      // Nobody knows more than that the question had been asked by then.
      expect(connection.provenTs).toBe(askedTs)
      wait(20)
      say(40, gapMs)
      expect(connection.provenTs).toBe(askedTs)
      wait(1_000)
      say(40, gapMs)
      // It left 40 ms ago. The rest is what the way there and back leaves open.
      const age = clock.now() - (connection.provenTs ?? 0)
      expect(age).toBeGreaterThanOrEqual(40)
      expect(age).toBeLessThanOrEqual(102)
      expect(connection.delayMs).toBeLessThanOrEqual(100)
    })

    it.each(
      GAPS.flatMap((gapMs) =>
        [false, true].map((isCorrected) => ({ gapMs, isCorrected }))
      )
    )(
      "is never too late on a line with delays of any length, at $gapMs ms between the clocks, on a corrected clock: $isCorrected",
      ({ gapMs, isCorrected }) => {
        for (let seed = 1; seed <= 100; seed++) {
          let state = seed
          const below = (limit: number): number => {
            state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0
            return Math.floor((state / 4_294_967_296) * limit)
          }
          const { clock, shown, line, connection, wait } = opened(isCorrected)
          let [there, back] = [0, 0]
          /** When the last thing that has arrived left Kalshi. By our clock, which only the test can know. */
          let trulyTs = clock.now()
          let worst = 0
          let asked = 0
          /** Things arrive in the order in which they left, each after a way of its own. */
          const arrive = (deliver: () => void): void => {
            const leftTs = clock.now()
            back = Math.max(back, leftTs + 5 + below(below(4) ? 60 : 900))
            clock.at(back, () => {
              trulyTs = leftTs
              deliver()
            })
          }
          for (let step = 0; step < 400; step++) {
            wait(50)
            if (step % 20 === 0) connection.ping()
            const text = line.pings[asked]
            if (text !== undefined) {
              asked++
              there = Math.max(there, clock.now() + 5 + below(60))
              clock.at(there, () => {
                arrive(() => {
                  line.pong(text)
                })
              })
            }
            if (below(6) === 0) {
              const sending_ts_ms = clock.now() + gapMs
              arrive(() => {
                line.hear({ type: "hello", msg: {}, sending_ts_ms })
              })
            }
            // How old it is counts, and that is the same by every clock.
            const age = shown() - (connection.provenTs ?? 0)
            const least = clock.now() - trulyTs
            expect(age, `seed ${seed}`).toBeGreaterThanOrEqual(least)
            // Once a question was answered, not much is given away either.
            if (step > 60) worst = Math.max(worst, age - least)
          }
          expect(worst, `seed ${seed}`).toBeLessThan(1_000)
          if (isCorrected)
            expect(
              Math.abs(shown() - clock.now() - gapMs),
              `seed ${seed}`
            ).toBeLessThan(100)
        }
      }
    )

    it("says how far the clocks differ at least, once that is clear", () => {
      for (const gapMs of GAPS) {
        const { line, connection, wait, say } = opened()
        // It took a while to ask anything, so this could also be a long way.
        wait(9_000)
        expect(connection.clockGapMs).toBeNull()
        connection.ping()
        line.pong()
        wait(60)
        say(40, gapMs)
        say(40, gapMs)
        // Two messages can have a wrong date.
        expect(connection.clockGapMs).toBeNull()
        say(40, gapMs)
        const least = connection.clockGapMs ?? NaN
        expect(Math.abs(least)).toBeLessThanOrEqual(Math.abs(gapMs))
        expect(Math.abs(least - gapMs)).toBeLessThanOrEqual(60)
      }
    })

    it.each([-600_000, -5_000, 0, 5_000, 600_000])(
      "corrects the clock of its caller when Kalshi's is %i ms ahead, and dates everything by it",
      (gapMs) => {
        const { clock, shown, line, connection, wait, say } = opened(true)
        connection.ping()
        wait(80)
        line.pong()
        wait(20)
        // One message can have a wrong date. The caller's clock waits until three say the same.
        say(40, gapMs)
        say(40, gapMs)
        expect(shown()).toBe(clock.now())
        say(40, gapMs)
        expect(Math.abs(shown() - clock.now() - gapMs)).toBeLessThanOrEqual(100)
        // Nothing is left to correct, so the next measurement does not take it back.
        expect(connection.clockGapMs).toBeCloseTo(0)
        expect(connection.heardTs).toBe(shown())
        const before = shown()
        wait(1_000)
        say(40, gapMs)
        expect(Math.abs(shown() - before - 1_000)).toBeLessThanOrEqual(1)
        const leftTs = clock.now() - 40 + gapMs
        const proven = [connection.provenTs, connection.dated(leftTs)]
        for (const ts of proven) {
          const age = shown() - (ts ?? 0)
          expect(age).toBeGreaterThanOrEqual(40)
          expect(age).toBeLessThanOrEqual(143)
        }
        expect(connection.asOfTs).toBe(leftTs)
      }
    )

    it("corrects the clock of its caller already when Kalshi turns the line down and says the time", () => {
      const { clock, shown, line, connection, wait } = script([], true)
      connection.start()
      line.drop(401, clock.now() - 600_000)
      expect(shown()).toBe(clock.now() - 600_000)
      // To the second, so a small difference says nothing.
      wait(50)
      expect(line.dialed).toBe(2)
      line.drop(401, clock.now() - 603_000)
      expect(shown()).toBe(clock.now() - 600_000)
    })

    it("does not take the time from an outage once it is known, only from a refused key", () => {
      const { clock, shown, line, connection, wait, say } = opened(true)
      connection.ping()
      line.pong()
      wait(10)
      for (let n = 0; n < 3; n++) say(5)
      expect(shown()).toBe(clock.now())
      const oldTs = clock.now() - 120_000
      line.drop(503, oldTs)
      for (let n = 0; n < 20; n++) {
        const { dialed } = line
        while (line.dialed === dialed) wait(100)
        line.drop(n % 2 === 0 ? 502 : 429, oldTs)
        expect(shown()).toBe(clock.now())
      }
      wait(10_000)
      line.drop(401, clock.now() - 120_000)
      expect(shown()).toBe(clock.now() - 120_000)
    })

    it("tells when its caller's clock goes back, because what that had dated has no date any more", () => {
      const { line, connection, wait, say } = opened(true)
      const ask = (gapMs: number): void => {
        connection.ping()
        line.pong()
        wait(10)
        for (let n = 0; n < 3; n++) say(5, gapMs)
      }
      ask(5_000)
      expect(connection.setBacks).toBe(0)
      // Kalshi's clock was set back, or this computer's ahead.
      line.drop()
      wait(100)
      line.open()
      ask(1_000)
      wait(50)
      expect(connection.setBacks).toBe(1)
    })

    describe("on a line that says the time once a second", () => {
      const HOUR = 3_600_000

      function talking() {
        const test = opened(true)
        const { clock, shown, line, connection, wait, say } = test
        /** A second with a ping, its answer 60 ms later, and at its end a message that left 30 ms before. */
        const second = (aheadMs = 0): void => {
          connection.ping()
          wait(60)
          line.pong()
          wait(890)
          connection.ping()
          wait(40)
          line.pong()
          wait(10)
          say(30, aheadMs)
        }
        return {
          ...test,
          second,
          offMs: () => shown() - clock.now(),
          ageMs: () => shown() - (connection.provenTs ?? 0),
          /** How far the time that Kalshi is said to have is from the right one. */
          asOfOffMs: () => (connection.asOfTs ?? 0) - clock.now(),
        }
      }

      it.each(
        [HOUR, -HOUR, 60_000, -5_000].flatMap((wrongMs) =>
          [0, 1, 2, 60].map((before) => ({ wrongMs, before }))
        )
      )(
        "does not believe one that is $wrongMs ms off, after $before that were right",
        ({ wrongMs, before }) => {
          const { second, offMs, ageMs, asOfOffMs } = talking()
          for (let n = 0; n < before; n++) second()
          second(wrongMs)
          expect(offMs()).toBe(0)
          for (let n = 0; n < 5; n++) {
            second()
            expect(offMs()).toBe(0)
          }
          // Whatever is dated from now on is dated right.
          expect(ageMs()).toBeLessThanOrEqual(120)
          expect(Math.abs(asOfOffMs())).toBeLessThanOrEqual(120)
        }
      )

      it.each([HOUR, -HOUR])(
        "believes Kalshi when its clock is moved by %i ms for good, after a new line at the latest",
        (movedMs) => {
          const { line, wait, second, offMs, ageMs } = talking()
          for (let n = 0; n < 60; n++) second()
          let seconds = 0
          while (Math.abs(offMs() - movedMs) > 100) {
            expect(++seconds).toBeLessThan(60)
            const { dialed } = line
            second(movedMs)
            // Nothing is dated younger than it is on the way there.
            expect(ageMs()).toBeGreaterThanOrEqual(30)
            if (line.dialed === dialed) continue
            line.open()
            wait(50)
          }
          // Ahead: the third message. Back: every message seems to be an hour old, which may as well be true, so another line has to say it.
          expect(line.dialed).toBe(movedMs > 0 ? 1 : 2)
          expect(ageMs()).toBeLessThanOrEqual(120)
        }
      )

      it("knows how late messages are that wait at Kalshi, and ends the line only when all of them do", () => {
        const { line, connection, wait, say, second, offMs } = talking()
        for (let n = 0; n < 5; n++) second()
        /** Seconds in which every message has waited for four, while the answers to the pings go past them. */
        const waiting = (seconds: number): void => {
          for (let n = 0; n < seconds; n++) {
            connection.ping()
            wait(60)
            line.pong()
            wait(940)
            say(4_000)
          }
        }
        waiting(25)
        // Only Kalshi's pings and answers come now. What was said of the delay grows old.
        const { delayMs, delayTs, heardTs } = connection
        line.ping()
        wait(1_000)
        line.ping()
        expect(connection.heardTs).toBeGreaterThan(heardTs ?? Infinity)
        expect(connection).toMatchObject({ delayMs, delayTs })
        second()
        expect(connection.delayTs).toBeGreaterThan(delayTs ?? Infinity)
        for (let n = 0; n < 5; n++) {
          waiting(25)
          expect(connection.delayMs).toBeGreaterThan(3_500)
          expect(offMs()).toBe(0)
          second()
        }
        expect(line.dialed).toBe(1)
        waiting(32)
        expect(connection.isOpen).toBe(false)
      })
    })

    describe("on a line that begins while messages wait at Kalshi", () => {
      const WAITS = 5_000

      /** The caller knows Kalshi's time, which is ours, and believes nothing else. */
      function waiting() {
        const clock = new StepClock(NOON)
        const line = new ScriptLine()
        const said: number[] = []
        const connection = new Connection({
          url: "wss://script.test",
          credentials: { keyId: "script", privateKey: KEY },
          channels: [],
          now: clock.now,
          measure: {
            base: clock.now,
            ahead: () => 0,
            set: (ms) => said.push(ms),
          },
          random: () => 1,
          dial: line.dial,
          timers: clock.timers,
          timing: { ...QUICK, ...TIMING },
        })
        connection.start()
        line.open()
        const wait = (ms: number): void => {
          clock.runUntil(clock.now() + ms)
        }
        /** Two pings with their answers, and at the end of the second a message that has waited for so long. */
        const second = (waitedMs: number): void => {
          for (const [untilNext, untilAnswer] of [
            [890, 60],
            [10, 40],
          ] as const) {
            connection.ping()
            wait(untilAnswer)
            line.pong()
            wait(untilNext)
          }
          const sending_ts_ms = clock.now() - 30 - waitedMs
          line.hear({ type: "hello", msg: {}, sending_ts_ms })
        }
        const ageMs = (): number => clock.now() - (connection.provenTs ?? 0)
        return { clock, line, connection, said, wait, second, ageMs }
      }

      it("dates them by what is known, and not by how the clocks seem to differ", () => {
        const { clock, connection, said, second, ageMs } = waiting()
        for (let n = 0; n < 8; n++) {
          second(WAITS)
          expect(ageMs()).toBeGreaterThanOrEqual(WAITS + 30)
          expect(ageMs()).toBeLessThanOrEqual(WAITS + 150)
          const leftTs = clock.now() - 30 - WAITS
          expect(connection.dated(leftTs)).toBeLessThanOrEqual(leftTs)
          expect(connection.delayMs).toBe(WAITS + 30)
        }
        // It looks as if Kalshi's clock were behind. The caller knows better, so for it nothing is off.
        expect(Math.max(...said)).toBeLessThan(-WAITS + 200)
        expect(connection.clockGapMs).toBe(0)
      })

      it("does not let an answer that went past them vouch for what still waits", () => {
        const { line, connection, wait, second, ageMs } = waiting()
        for (let n = 0; n < 3; n++) second(WAITS)
        for (let n = 0; n < 4; n++) {
          wait(1_000)
          connection.ping()
          wait(60)
          line.pong()
          expect(ageMs()).toBe(WAITS + 90)
        }
      })

      it("is right again with the first messages that did not wait, and stays on that line", () => {
        const { line, second, ageMs } = waiting()
        for (let n = 0; n < 20; n++) second(WAITS)
        for (let n = 0; n < 3; n++) second(0)
        expect(ageMs()).toBeLessThanOrEqual(120)
        for (let n = 0; n < 60; n++) second(0)
        expect(line.dialed).toBe(1)
      })

      it("is given up like any other on which all of them are late, because the next one may be better", () => {
        const { line, second } = waiting()
        for (let n = 0; n < 32; n++) second(WAITS)
        expect(line.dialed).toBe(2)
      })
    })

    it("does not say that the clocks agree when nobody can tell", () => {
      const { connection, wait, say } = opened()
      wait(9_000)
      // A long way here, or a clock that is behind.
      say(4_000)
      expect(connection.clockGapMs).toBeNull()
    })

    it("is not known from when our clock is set back until the next answer", () => {
      let setBackMs = 0
      const clock = new StepClock(NOON)
      const line = new ScriptLine()
      const connection = new Connection({
        url: "wss://script.test",
        credentials: { keyId: "script", privateKey: KEY },
        channels: [],
        now: () => clock.now() - setBackMs,
        dial: line.dial,
        timers: clock.timers,
        timing: { ...QUICK, ...TIMING },
      })
      const say = (): void => {
        line.hear({ type: "hello", msg: {}, sending_ts_ms: clock.now() })
      }
      connection.start()
      line.open()
      say()
      expect(connection.provenTs).toBe(NOON)
      connection.ping()
      setBackMs = 3_000
      clock.runUntil(NOON + 100)
      expect(connection.provenTs).toBeNull()
      // This question left by the old time.
      line.pong()
      say()
      expect(connection.provenTs).toBeNull()
      connection.ping()
      line.pong()
      expect(connection.provenTs).toBe(NOON + 100 - 3_000)
      for (let n = 0; n < 3; n++) say()
      expect(connection.clockGapMs).toBe(3_000)

      // Set forward again: too old for a moment, never too young.
      setBackMs = 0
      clock.runUntil(NOON + 200)
      say()
      expect(connection.provenTs).toBeLessThanOrEqual(NOON + 200)
      connection.ping()
      line.pong()
      for (let n = 0; n < 3; n++) say()
      expect(connection.provenTs).toBe(NOON + 200)
      expect(connection.clockGapMs).toBe(0)
    })

    /** A line with one channel, on a computer whose clock can be set. */
    function settable() {
      const setting = { backMs: 0 }
      const clock = new StepClock(NOON)
      const line = new ScriptLine()
      const connection = new Connection({
        url: "wss://script.test",
        credentials: { keyId: "script", privateKey: KEY },
        channels: [listenTo(BOOKS).channel],
        now: () => clock.now() - setting.backMs,
        dial: line.dial,
        timers: clock.timers,
        timing: { ...QUICK, ...TIMING },
      })
      return { setting, clock, line, connection }
    }

    it("is not proven by the answer to a command from before the clock was set back", () => {
      const { setting, clock, line, connection } = settable()
      connection.want(BOOKS, [A])
      connection.start()
      line.open()
      const msg = { channel: BOOKS, sid: 1 }
      line.hear({ id: line.lastId, type: "subscribed", msg })
      expect(connection.provenTs).toBe(NOON)

      // The next command does not wait until the old time comes round again.
      setting.backMs = 60_000
      connection.want(BOOKS, [A, B])
      clock.runUntil(NOON + 200)
      expect(line.asked(names)).toEqual(["subscribe A", "add_markets B"])

      setting.backMs = 120_000
      line.hear({ id: line.lastId, sid: 1, seq: 1, type: "ok", msg: {} })
      expect(connection.has(BOOKS, B)).toBe(true)
      expect(connection.provenTs).toBeNull()
    })

    it("does not take our own time for Kalshi's when the clock was set ahead", () => {
      const { setting, clock, line, connection } = settable()
      connection.start()
      line.open()
      line.hear({ type: "hello", msg: {}, sending_ts_ms: NOON })
      setting.backMs = -5_000
      clock.runUntil(NOON + 100)
      connection.ping()
      line.pong()
      expect(connection.asOfTs).toBe(NOON)
      expect(connection.provenTs).toBe(NOON + 100 + 5_000)
    })
  })

  /** Notes which market each message was about. */
  function listenToMarkets() {
    const book = listenTo(BOOKS)
    const about = (): string[] =>
      book.frames.map(({ msg }) =>
        named([readText(asRow(msg, "msg"), "market_ticker")])
      )
    return { ...book, about }
  }

  it("takes a late answer for the command it answers, not for the one that waits", () => {
    const book = listenToMarkets()
    const { line, connection, wait, subscribed, change, ok } = script([
      book.channel,
    ])
    connection.want(BOOKS, [A])
    connection.start()
    line.open()
    // Kalshi takes its time, and meanwhile another market is wanted.
    wait(500)
    connection.want(BOOKS, [B])
    wait(700)
    expect(line.asked(names)).toEqual(["subscribe A", "subscribe B"])

    subscribed(1, 1)
    expect(book.heard).toEqual(["open A"])
    expect(connection.has(BOOKS, A)).toBe(true)
    expect(connection.has(BOOKS, B)).toBe(false)
    // Kalshi does not send B yet, so what it says about B cannot be complete.
    change(1, 1, B)
    expect(book.about()).toEqual([])

    // The second command joins the channel that is open by now.
    ok(1, 2)
    expect(book.heard).toEqual(["open A", "open B"])
    change(1, 3, B)
    expect(book.about()).toEqual(["B"])
    wait(1_000)
    expect(line.asked(names).slice(2)).toEqual(["delete_markets A"])
  })

  it("closes a second subscription that Kalshi opened for one channel", () => {
    const book = listenToMarkets()
    const { line, connection, wait, subscribed, change } = script([
      book.channel,
    ])
    connection.want(BOOKS, [A])
    connection.start()
    line.open()
    wait(2_100)
    expect(line.asked(names)).toEqual(["subscribe A", "subscribe A"])
    // Both commands are carried out after all, each with a subscription of its own.
    subscribed(1, 1)
    subscribed(2, 2)
    change(1, 1, A)
    change(2, 1, A)
    change(1, 2, A)
    change(2, 2, A)
    // Each change once, from the subscription that came first.
    expect(book.heard).toEqual(["open A", "orderbook_delta", "orderbook_delta"])

    wait(100)
    expect(line.sent.at(-1)).toMatchObject({
      cmd: "unsubscribe",
      params: { sids: [2] },
    })
    line.hear({ id: line.lastId, sid: 2, seq: 3, type: "unsubscribed" })
    change(1, 3, A)
    wait(2_000)
    // The one that is left goes on, and nothing is asked twice.
    expect(book.heard).toEqual([
      "open A",
      "orderbook_delta",
      "orderbook_delta",
      "orderbook_delta",
    ])
    expect(line.sent).toHaveLength(3)
    expect(connection.has(BOOKS, A)).toBe(true)
  })

  it("does not pass on a message twice, nor one that later ones overtook", () => {
    const book = listenToMarkets()
    const { line, connection, subscribed, change } = script([book.channel])
    connection.want(BOOKS, [A, B])
    connection.start()
    line.open()
    subscribed(1)
    change(1, 1, A)
    change(1, 2, B)
    change(1, 2, B)
    change(1, 3, A)
    change(1, 1, A)
    expect(book.heard).toEqual([
      "open A+B",
      "orderbook_delta",
      "orderbook_delta",
      "orderbook_delta",
    ])
    expect(book.about()).toEqual(["A", "B", "A"])

    // One was held back: the hole shows at once, and when it comes after all it is too old to use.
    change(1, 5, A)
    change(1, 4, B)
    change(1, 6, B)
    expect(book.heard.slice(4)).toEqual([
      "break",
      "orderbook_delta",
      "orderbook_delta",
    ])
    expect(book.about().slice(3)).toEqual(["A", "B"])
  })

  it("starts over when Kalshi has a subscription whose number never arrived", () => {
    const book = listenToMarkets()
    const { line, connection, wait } = script([book.channel])
    connection.want(BOOKS, [A])
    connection.start()
    line.open()
    // The first answer is lost for good, and to the second Kalshi says "already subscribed".
    wait(2_100)
    expect(line.asked(names)).toEqual(["subscribe A", "subscribe A"])
    const msg = { code: 6, msg: "Already subscribed" }
    line.hear({ id: line.lastId, type: "error", msg })
    expect(connection.isOpen).toBe(false)
    wait(1_000)
    expect(line.dialed).toBe(2)
  })

  it("does not build on a market that is on its way out", () => {
    const book = listenToMarkets()
    const { line, connection, wait, subscribed, change, ok } = script([
      book.channel,
    ])
    connection.want(BOOKS, [A, B])
    connection.start()
    line.open()
    subscribed(1)
    change(1, 1, A)
    // Dropped and wanted again at once: the caller has forgotten A, and Kalshi stops sending it for a moment.
    connection.want(BOOKS, [B])
    connection.want(BOOKS, [A, B])
    change(1, 2, A)
    change(1, 3, B)
    expect(book.about()).toEqual(["A", "B"])

    // Its book is not asked for either: Kalshi would send one that goes out of date without a word.
    connection.refresh(BOOKS, [A, B])
    wait(100)
    expect(line.asked(names).slice(1)).toEqual(["get_snapshot B"])
    line.hear({
      id: line.lastId,
      type: "orderbook_snapshot",
      sid: 1,
      seq: 4,
      msg: { market_ticker: B },
    })
    wait(100)
    expect(line.asked(names).slice(2)).toEqual(["delete_markets A"])
    ok(1, 5)
    wait(100)
    expect(line.asked(names).slice(3)).toEqual(["add_markets A"])
    // Only Kalshi's answer says that A is complete from here on.
    change(1, 6, A)
    expect(book.about()).toEqual(["A", "B", "B"])
    ok(1, 7)
    change(1, 8, A)
    expect(book.about()).toEqual(["A", "B", "B", "A"])
    expect(book.heard.filter((what) => what === "break")).toEqual([])
  })
})
