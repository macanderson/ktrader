import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { Exchange, VenueQuote } from "./exchange"
import { fakeSockets } from "./fake-socket"
import { EXCHANGES, exchangesFor, watchExchanges } from "./watch"

const T = Date.UTC(2027, 0, 5, 14, 30)

beforeEach(() => {
  vi.useFakeTimers({ now: T })
  vi.spyOn(Math, "random").mockReturnValue(0)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function start() {
  const { WebSocket, made } = fakeSockets()
  const quotes: VenueQuote[] = []
  const watch = watchExchanges({
    WebSocket,
    onQuote: (quote) => quotes.push(quote),
  })
  const latest = (host: string) => {
    const socket = made.filter((one) => one.url.includes(host)).at(-1)
    if (!socket) throw new Error(`no socket for ${host}`)
    return socket
  }
  const healthOf = (id: string) => {
    const feed = watch.health().find((one) => one.id === id)
    if (!feed) throw new Error(`no health for ${id}`)
    return feed
  }
  return { watch, made, quotes, latest, healthOf }
}

const ticker = (ts: number, bid = 61000, ask = 61001, last = 61000.5) => ({
  channel: "ticker",
  type: "update",
  data: [{ bid, ask, last, timestamp: new Date(ts).toISOString() }],
})
const engine = (system: string) => ({ channel: "status", data: [{ system }] })
const book = (ts: number, bid: string, ask: string) => ({
  event: "data",
  data: {
    microtimestamp: String(ts * 1_000),
    bids: [[bid, "1"]],
    asks: [[ask, "1"]],
  },
})
const trade = (ts: number, price: number) => ({
  event: "trade",
  data: { microtimestamp: String(ts * 1_000), price },
})

describe("exchangesFor", () => {
  const asked = (exchanges: readonly Exchange[]) =>
    exchanges.map(({ id, subscribe }) => [id, subscribe.join(" ")])

  it("names the dollar pair of a coin as each exchange names it", () => {
    const ether = asked(exchangesFor("ETH"))
    expect(ether.map(([id]) => id)).toEqual(["kraken", "bitstamp"])
    expect(ether[0]?.[1]).toContain('"ETH/USD"')
    expect(ether[1]?.[1]).toContain("order_book_ethusd")
    expect(ether[1]?.[1]).toContain("live_trades_ethusd")
    expect(ether.join(" ")).not.toMatch(/BTC|btc/)
  })

  /**
   * What the exchanges' own public lists answered on 30 December 2026.
   * Kraken, `GET /0/public/AssetPairs`: the `wsname` of the pair. For Bitcoin and
   * Dogecoin that field still gives the names of the first version of its socket,
   * XBT/USD and XDG/USD. With `assetVersion=1` the same list calls them BTC/USD and
   * DOGE/USD, and that is how the second version, the one used here, names Bitcoin.
   * Bitstamp, `GET /api/v2/markets/`: the `market_symbol`.
   */
  const LISTED = [
    ["BTC", "BTC/USD", "btcusd"],
    ["ETH", "ETH/USD", "ethusd"],
    ["SOL", "SOL/USD", "solusd"],
    ["XRP", "XRP/USD", "xrpusd"],
    ["DOGE", "DOGE/USD", "dogeusd"],
    ["HYPE", "HYPE/USD", "hypeusd"],
    ["BNB", "BNB/USD", "bnbusd"],
    ["ZEC", "ZEC/USD", "zecusd"],
    ["NEAR", "NEAR/USD", "nearusd"],
  ] as const

  it.each(LISTED)(
    "asks for %s by the names in the exchanges' lists: %s and %s",
    (coin, krakens, bitstamps) => {
      const [first, second] = exchangesFor(coin).map(({ subscribe }) =>
        subscribe.map((message) => JSON.parse(message) as unknown)
      )
      expect(first).toMatchObject([{ params: { symbol: [krakens] } }])
      expect(second).toMatchObject([
        { data: { channel: `order_book_${bitstamps}` } },
        { data: { channel: `live_trades_${bitstamps}` } },
      ])
    }
  )

  it("is the list everyone had before for Bitcoin", () => {
    expect(exchangesFor("BTC")).toBe(EXCHANGES)
  })

  it("is empty for what has no pair with the dollar", () => {
    expect(exchangesFor(null)).toEqual([])
    expect(exchangesFor(null, ["kraken"])).toEqual([])
  })

  it("leaves out an exchange that does not list the coin", () => {
    expect(exchangesFor("SOL", ["kraken"]).map(({ id }) => id)).toEqual([
      "kraken",
    ])
  })
})

describe("watchExchanges", () => {
  it("only connects to the exchanges this project may use", () => {
    expect(start().made.map((socket) => socket.url)).toEqual([
      "wss://ws.kraken.com/v2",
      "wss://ws.bitstamp.net",
    ])
  })

  it("watches the pair of the coin it is told, and no other", () => {
    const { WebSocket, made } = fakeSockets()
    const quotes: VenueQuote[] = []
    const watch = watchExchanges({
      WebSocket,
      onQuote: (quote) => quotes.push(quote),
      exchanges: exchangesFor("XRP"),
    })
    for (const socket of made) socket.emit("open")
    const sent = JSON.stringify(made.flatMap((socket) => socket.sent))
    expect(sent).toContain("XRP/USD")
    expect(sent).toContain("order_book_xrpusd")
    expect(sent).not.toMatch(/BTC|btcusd/)
    expect(watch.health().map(({ id }) => id)).toEqual(["kraken", "bitstamp"])
    watch.stop()
  })

  it("gives the same kind of quote for every exchange", () => {
    const { quotes, latest } = start()
    latest("kraken").say(ticker(T - 40))
    latest("bitstamp").say(book(T - 60, "61002.10", "61002.90"))
    expect(quotes).toEqual([
      {
        venue: "kraken",
        ts: T - 40,
        seenTs: T,
        bid: 61000,
        ask: 61001,
        last: 61000.5,
      },
      {
        venue: "bitstamp",
        ts: T - 60,
        seenTs: T,
        bid: 61002.1,
        ask: 61002.9,
        last: null,
      },
    ])
  })

  it("dates prices and measures their age and the silence by the clock it is given", () => {
    const { WebSocket, made } = fakeSockets()
    const quotes: VenueQuote[] = []
    const AHEAD = 600_000
    let now = T + AHEAD
    const watch = watchExchanges({
      WebSocket,
      onQuote: (quote) => quotes.push(quote),
      exchanges: exchangesFor("BTC", ["kraken"]),
      now: () => now,
    })
    const state = () => watch.health()[0]?.state
    made[0]?.say(ticker(now - 40))
    expect(quotes[0]).toMatchObject({ ts: now - 40, seenTs: now })
    expect(state()).toBe("live")
    // The device's own clock runs on, and that is no silence.
    vi.advanceTimersByTime(120_000)
    expect(state()).toBe("live")
    expect(made).toHaveLength(1)
    now += 11_000
    expect(state()).toBe("delayed")
    now += 120_000
    vi.advanceTimersByTime(1_000)
    expect(state()).toBe("down")
    watch.stop()
  })

  it("adds a trade to the quote without making its prices look newer", () => {
    const { quotes, latest } = start()
    const bitstamp = latest("bitstamp")
    bitstamp.say(trade(T - 100, 60999))
    expect(quotes).toEqual([])
    bitstamp.say(book(T - 60, "61002", "61003"))
    expect(quotes.at(-1)).toMatchObject({ last: 60999 })
    vi.advanceTimersByTime(3_000)
    bitstamp.say(trade(T + 2_900, 61003))
    expect(quotes.at(-1)).toEqual({
      venue: "bitstamp",
      ts: T - 60,
      seenTs: T,
      bid: 61002,
      ask: 61003,
      last: 61003,
    })
  })

  it("moves from connecting to live to delayed", () => {
    const { latest, healthOf } = start()
    expect(healthOf("kraken")).toEqual({
      id: "kraken",
      label: "Kraken",
      state: "connecting",
      lastTs: null,
      delayMs: null,
      note: null,
    })
    latest("kraken").say(ticker(T - 40))
    expect(healthOf("kraken")).toMatchObject({
      state: "live",
      lastTs: T,
      delayMs: 40,
      note: null,
    })
    for (let i = 0; i < 11; i++) {
      vi.advanceTimersByTime(1_000)
      latest("kraken").say({ channel: "heartbeat" })
    }
    expect(healthOf("kraken")).toMatchObject({
      state: "delayed",
      lastTs: T + 11_000,
      note: "No new price for 11 seconds.",
    })
  })

  it("reports the typical delay, not a single slow message", () => {
    const { latest, healthOf } = start()
    for (const delay of [50, 60, 9_000, 70, 40])
      latest("kraken").say(ticker(T - delay))
    expect(healthOf("kraken")).toMatchObject({ state: "live", delayMs: 60 })
    for (let i = 0; i < 50; i++) latest("kraken").say(ticker(T - 3_000))
    expect(healthOf("kraken")).toMatchObject({
      state: "delayed",
      delayMs: 3_000,
    })
  })

  it("notices when this device's clock is slow", () => {
    const { latest, healthOf } = start()
    latest("kraken").say(ticker(T + 2_500))
    expect(healthOf("kraken")).toMatchObject({
      state: "live",
      note: "This device's clock is about 2.5 seconds slow.",
    })
  })

  it("ignores prices while the exchange is not matching orders", () => {
    const { quotes, latest, healthOf } = start()
    const kraken = latest("kraken")
    kraken.say(engine("post_only"))
    kraken.say(ticker(T))
    expect(quotes).toEqual([])
    expect(healthOf("kraken")).toMatchObject({
      state: "down",
      note: "Kraken is not matching orders right now (post only).",
    })
    kraken.say(engine("online"))
    expect(healthOf("kraken").state).toBe("connecting")
    kraken.say(ticker(T))
    expect(quotes).toHaveLength(1)
    expect(healthOf("kraken").state).toBe("live")
  })

  it("forgets the old prices when a connection is lost, and recovers", () => {
    const { quotes, latest, healthOf } = start()
    latest("bitstamp").say(book(T, "61002", "61003"))
    latest("bitstamp").say(trade(T, 61003))
    latest("bitstamp").emit("close")
    expect(healthOf("bitstamp")).toMatchObject({
      state: "down",
      delayMs: null,
      note: "The connection was closed. Trying again.",
    })
    vi.advanceTimersByTime(1_000)
    // A trade alone must not bring back prices from the old connection.
    latest("bitstamp").say(trade(T + 1_000, 61004))
    expect(quotes).toHaveLength(2)
    expect(healthOf("bitstamp").state).toBe("down")
    latest("bitstamp").say(book(T + 1_000, "61005", "61006"))
    expect(quotes.at(-1)).toMatchObject({ bid: 61005, last: 61004 })
    expect(healthOf("bitstamp").state).toBe("live")
  })

  it("knows no last trade after reconnecting, until there is one", () => {
    const { quotes, latest } = start()
    latest("bitstamp").say(trade(T, 61003))
    latest("bitstamp").emit("close")
    vi.advanceTimersByTime(1_000)
    latest("bitstamp").say(book(T + 1_000, "61005", "61006"))
    expect(quotes).toMatchObject([{ bid: 61005, last: null }])
  })

  it("connects again when an exchange refuses the subscription", () => {
    const { made, latest, healthOf } = start()
    latest("kraken").say({ success: false, error: "Try later." })
    expect(healthOf("kraken").note).toBe("Try later. Trying again.")
    vi.advanceTimersByTime(1_000)
    expect(made).toHaveLength(3)
  })

  it("stops every connection", () => {
    const { watch, made } = start()
    watch.stop()
    expect(made.every((socket) => socket.closed)).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })
})
