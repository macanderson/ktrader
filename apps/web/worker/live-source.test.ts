import type { FeedHealth, LiveEvent, MarketSpec } from "@ktrader/core"
import { market } from "@ktrader/core/flow/testing"
import { createEngine } from "@ktrader/core/live/engine"
import { fakeSockets } from "@ktrader/feeds/exchanges/fake-socket"
import { BITCOIN_15M, upDownOf } from "@ktrader/kalshi/coins"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { StartData } from "../lib/live/start"
import { fakeEventSources } from "./fake-event-source"
import { createLiveSource } from "./live-source"
import type { Source } from "./source"

const SECOND = 1_000
const MINUTE = 60 * SECOND
/** Five minutes into a window. */
const NOW = Date.UTC(2026, 11, 28, 15, 5)
const window = market()

/** Two days that end a minute ago. */
const closes = Array.from({ length: 2_880 }, (_, i) => ({
  ts: NOW - (2_880 - i) * MINUTE,
  close: i % 2 ? 50_000 : 50_030,
}))
const nightly = { nights: {}, learned: {} }
const start: StartData = { closes, events: [], nightly, learned: {} }

let open: Source | null = null
beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
})
afterEach(() => {
  open?.close()
  vi.useRealTimers()
})

function connect(answer: StartData = start, of = BITCOIN_15M) {
  const { EventSource, made: streams } = fakeEventSources()
  const { WebSocket, made: sockets } = fakeSockets()
  const asked: string[] = []
  const engine = createEngine({
    coin: of.coin.id,
    closes: [],
    learned: {},
    events: [],
    settings: { bankroll: 1_000_000_000, risk: "standard" },
  })
  const source = createLiveSource(engine, {
    origin: "https://ktrader.test",
    of,
    EventSource,
    WebSocket,
    fetch: (url) => {
      asked.push(url)
      return Promise.resolve({ ok: true, json: () => Promise.resolve(answer) })
    },
  })
  open = source
  source.open()
  const read = () => engine.read(source.advance(null)).desk
  /** Lets time pass with a look every quarter of a second, as the session does. */
  async function wait(ms: number) {
    let desk = read()
    for (let passed = 0; passed < ms; passed += 250) {
      await vi.advanceTimersByTimeAsync(250)
      desk = read()
    }
    return desk
  }
  const say = (...events: LiveEvent[]) =>
    events.forEach((event) => streams.at(-1)?.say(event))
  const socket = (host: string) => {
    const found = sockets.findLast(({ url }) => url.includes(host))
    if (!found) throw new Error(`nothing is connected to ${host}`)
    return found
  }
  const prices = (bid: number, ask: number, only?: "kraken" | "bitstamp") => {
    if (only !== "bitstamp")
      socket("kraken").say({
        channel: "ticker",
        data: [{ timestamp: new Date().toISOString(), bid, ask, last: bid }],
      })
    if (only !== "kraken")
      socket("bitstamp").say({
        event: "data",
        data: {
          microtimestamp: String(Date.now() * 1_000),
          bids: [[String(bid), "1"]],
          asks: [[String(ask), "1"]],
        },
      })
  }
  return {
    source,
    engine,
    streams,
    sockets,
    asked,
    read,
    wait,
    say,
    socket,
    prices,
  }
}

const hello = (now = Date.now()): LiveEvent => ({
  type: "hello",
  mode: "poll",
  now,
  lifetimeMs: 290_000,
})
const markets = (...specs: MarketSpec[]): LiveEvent => ({
  type: "markets",
  markets: specs,
})
const official = (value: number, ts = Date.now()): LiveEvent => ({
  type: "index",
  tick: { ts, value, source: "official" },
})
/** The same for another coin, whose readings name it. */
const officialOf = (coin: string, value: number): LiveEvent => ({
  type: "index",
  tick: { ts: Date.now(), value, source: "official" },
  coin,
})
const kalshi: FeedHealth = {
  id: "kalshi",
  label: "Kalshi",
  state: "live",
  lastTs: NOW,
  delayMs: 7,
  note: null,
}
const ids = (feeds: readonly FeedHealth[]) => feeds.map(({ id }) => id)

describe("the server's stream", () => {
  it("feeds the engine, together with the start data", async () => {
    const { streams, asked, say, wait } = connect()
    expect(streams.map(({ url }) => url)).toEqual([
      "https://ktrader.test/api/stream",
    ])
    say(hello(), markets(window), official(50_050))
    const desk = await wait(SECOND)
    expect(asked).toEqual(["https://ktrader.test/api/start"])
    expect(desk).toMatchObject({
      mode: "poll",
      index: { value: 50_050, source: "official" },
      current: { spec: { ticker: window.ticker } },
    })
    expect(desk.current?.fair?.yes).toBeGreaterThan(0.5)
  })

  it("takes the server's word for what is known about the trades", async () => {
    const { say, wait } = connect()
    const { ticker, openTs } = window
    const quote = (): LiveEvent => ({
      type: "quotes",
      quotes: [
        {
          ticker,
          ts: Date.now(),
          bid: 5_000,
          bidQty: 100,
          ask: 5_100,
          askQty: 100,
          last: null,
        },
      ],
    })
    say(hello(), markets(window), quote())
    // Nobody has said anything about this window's trades yet.
    expect(await wait(SECOND)).toMatchObject({
      current: { flow: null, flowState: "waiting" },
    })
    // The server has read them from the open on, and there was none.
    say({
      type: "prints",
      prints: [],
      completeFrom: { [ticker]: openTs },
      readAt: { [ticker]: Date.now() },
    })
    expect(await wait(SECOND)).toMatchObject({
      current: { flowFrom: null, flowState: "none" },
    })
    // Prices go on, but the server cannot read the trades any more.
    for (let i = 0; i < 20; i++) {
      say(quote())
      await wait(SECOND)
    }
    const { current } = await wait(0)
    expect(current?.quote?.bid).toBe(5_000)
    expect(current).toMatchObject({ flow: null, flowState: "unknown" })
  })

  it("lists the server's sources while it can be heard, and itself when not", async () => {
    const { streams, say, wait } = connect()
    expect(ids((await wait(SECOND)).feeds)).toEqual([
      "stream",
      "kraken",
      "bitstamp",
    ])
    say(hello(), { type: "health", feeds: [kalshi] })
    const { feeds } = await wait(SECOND)
    expect(ids(feeds)).toEqual(["kalshi", "kraken", "bitstamp"])
    expect(feeds[0]).toEqual(kalshi)

    streams.at(-1)?.emit("error")
    const [server] = (await wait(500)).feeds
    // The health line is written once a second.
    expect(server?.id === "kalshi" || server?.id === "stream").toBe(true)
    expect((await wait(500)).feeds[0]).toMatchObject({ id: "stream" })
    say(hello(), { type: "health", feeds: [kalshi] })
    expect(ids((await wait(SECOND)).feeds)[0]).toBe("kalshi")
  })

  it("does not repeat the server's good news once it has gone quiet", async () => {
    const { say, wait } = connect()
    say(hello(), { type: "health", feeds: [kalshi] })
    expect(ids((await wait(15 * SECOND)).feeds)[0]).toBe("kalshi")
    const { feeds } = await wait(2 * SECOND)
    expect(feeds[0]).toMatchObject({
      id: "stream",
      state: "delayed",
      note: "The server has gone quiet.",
    })
    say({ type: "health", feeds: [kalshi] })
    expect(ids((await wait(SECOND)).feeds)[0]).toBe("kalshi")
  })

  it("goes by the server's clock when this device's is wrong", async () => {
    const { say, wait } = connect()
    const ahead = 3 * MINUTE
    say(hello(NOW + ahead), markets(window))
    say(official(50_050, NOW + ahead))
    const quote = { bid: 5_000, bidQty: 100, ask: 5_100, askQty: 100 }
    const { ticker } = window
    say({
      type: "quotes",
      quotes: [{ ...quote, ticker, ts: NOW + ahead, last: null }],
    })
    const desk = await wait(SECOND)
    expect(desk.ts).toBe(NOW + ahead + SECOND)
    // One second old, and not three minutes.
    expect(desk.index?.value).toBe(50_050)
    expect(desk.current?.score.verdict).not.toMatchObject({
      reason: "stale_data",
    })
  })
})

it("asks for the time again when this device's clock was set back", async () => {
  const { streams, say, wait } = connect()
  say(hello(), markets(window))
  // The server's clock goes on, whatever this device's does.
  let behind = 0
  const server = () => Date.now() + behind
  for (let s = 0; s < 10; s++) {
    say(official(50_000 + s, server()))
    await wait(SECOND)
  }
  vi.setSystemTime(Date.now() - 60 * SECOND)
  behind = 60 * SECOND
  await wait(250)
  expect(streams).toHaveLength(2)
  say(hello(server()), markets(window))
  say(official(50_100, server()))
  const desk = await wait(SECOND)
  expect(desk.index?.value).toBe(50_100)
  expect(desk.ts).toBe(server())
  expect(streams).toHaveLength(2)
})

describe("the exchanges", () => {
  it("fill in for the official index, dated by the server's clock", async () => {
    const { say, prices, wait } = connect()
    const behind = -10 * SECOND
    say(hello(NOW + behind), markets(window))
    prices(50_000, 50_010)
    expect((await wait(SECOND)).index).toEqual({
      ts: NOW + behind,
      value: 50_005,
      source: "estimate",
      change1m: null,
      change1h: expect.any(Number) as number,
      sd15m: expect.any(Number) as number,
    })
    // The official index wins as soon as it is there.
    say(official(50_123, Date.now() + behind))
    prices(50_000, 50_010)
    expect((await wait(SECOND)).index?.value).toBe(50_123)
  })

  it("keep the odds going without a break when the official index falls silent", async () => {
    const { source, engine, say, prices } = connect()
    say(hello(), markets(window))
    const sources: string[] = []
    // The official index stops after ten seconds. The exchanges go on.
    for (let quarter = 0; quarter < 80; quarter++) {
      if (quarter % 4 === 0) {
        prices(50_045, 50_055)
        if (quarter <= 40) say(official(50_050))
      }
      const now = source.advance(null)
      const { index } = engine.read(now).desk
      if (quarter > 8) {
        sources.push(index?.source ?? "none")
        const odds = engine.view(window.ticker, now)?.model
        expect(odds, `quarter ${quarter}`).toEqual(expect.any(Number))
      }
      await vi.advanceTimersByTimeAsync(250)
    }
    expect([...new Set(sources)]).toEqual(["official", "estimate"])
  })

  it("wait for the server to say what time it is", async () => {
    // This device is three minutes ahead, and the exchanges are faster than the server.
    const ahead = 3 * MINUTE
    const { say, prices, wait } = connect({
      ...start,
      closes: closes.map(({ ts, close }) => ({ ts: ts - ahead, close })),
    })
    prices(50_000, 50_010)
    expect((await wait(2 * SECOND)).index).toBeNull()

    say(hello(Date.now() - ahead), markets(window))
    prices(50_000, 50_010)
    const before = (await wait(SECOND)).index
    expect(before?.ts).toBe(Date.now() - ahead - SECOND)
    // Readings from the future would stand in the way of the next three minutes.
    for (let s = 0; s < 70; s++) {
      prices(50_000 + 100 * (s % 2), 50_010 + 100 * (s % 2))
      await wait(SECOND)
    }
    const { index } = await wait(SECOND)
    expect(index?.sd15m).not.toBe(before?.sd15m)
  })

  it("say nothing while they contradict each other", async () => {
    const { say, prices, wait } = connect()
    say(hello(), markets(window))
    prices(50_000, 50_010, "kraken")
    prices(51_000, 51_010, "bitstamp")
    const { index, feeds } = await wait(SECOND)
    expect(index).toBeNull()
    expect(feeds.at(-1)).toMatchObject({
      id: "price-check",
      state: "down",
      note: expect.stringContaining("apart") as string,
    })
  })

  it("count only as a hint when there is just one of them", async () => {
    const { say, prices, wait } = connect()
    say(hello(), markets(window))
    prices(50_000, 50_010, "kraken")
    const { index, feeds } = await wait(SECOND)
    expect(index?.value).toBe(50_005)
    expect(feeds.at(-1)?.id).toBe("price-check")
  })

  it("learn where the index was from Bitcoin's own results, and from no other coin's", async () => {
    // The last minute of the window, and a few seconds before it.
    const { closeTs } = window
    vi.setSystemTime(closeTs - 65 * SECOND)
    const { say, prices, wait } = connect()
    say(hello(), markets(window))
    // All through that minute the exchanges show $10 more than the index.
    while (Date.now() <= closeTs) {
      prices(50_005, 50_015)
      await wait(SECOND)
    }
    expect((await wait(0)).index).toMatchObject({
      value: 50_010,
      source: "estimate",
    })

    // The windows of two coins close at the same time, and Ether's result comes first in the list.
    const settled = { status: "settled", result: "yes" } as const
    const ether = market({
      ...settled,
      ticker: "KXETH15M-26DEC281015-15",
      coin: "ETH",
      floorStrike: 3_000,
      settledAt: 3_001.5,
    })
    say(markets(ether, { ...window, ...settled, settledAt: 50_000 }))
    prices(50_005, 50_015)
    // Half of the first difference is believed: $5 of the $10.
    const { index } = await wait(SECOND)
    expect(index?.source).toBe("estimate")
    expect(index?.value).toBeCloseTo(50_005, 1)
  })
})

describe("a stream that carries more than one coin", () => {
  it("never lets another coin's reading reach Bitcoin's odds", async () => {
    /** Bitcoin's index falls silent after a second, and the exchanges fill in for it. */
    const listen = async (others: () => LiveEvent[]) => {
      vi.setSystemTime(NOW)
      const { source, say, prices, wait } = connect()
      say(hello(), markets(window), official(50_050))
      await wait(SECOND)
      for (let second = 0; second < 20; second++) {
        say({ type: "health", feeds: [kalshi] }, ...others())
        prices(50_045, 50_055)
        await wait(SECOND)
      }
      const desk = await wait(0)
      source.close()
      return desk
    }
    const alone = await listen(() => [])
    expect(alone.index).toMatchObject({ value: 50_050, source: "estimate" })
    expect(alone.current?.fair?.yes).toBeGreaterThan(0.5)
    // Ether at its own price, and a coin that happens to cost what Bitcoin does.
    expect(await listen(() => [officialOf("ETH", 3_000)])).toEqual(alone)
    expect(await listen(() => [officialOf("ZEC", 49_000)])).toEqual(alone)
  })

  it("follows the coin that the page is about, and says whose price it estimates", async () => {
    const ether = upDownOf("KXETH15M")
    if (ether === null) throw new Error("nobody follows Ethereum")
    const { sockets, say, prices, wait } = connect(start, ether)
    for (const socket of sockets) socket.emit("open")
    const asked = JSON.stringify(sockets.map(({ sent }) => sent))
    say(hello(), official(50_050))
    prices(3_000, 3_001)
    const { index } = await wait(SECOND)
    expect(index).toMatchObject({ value: 3_000.5, source: "estimate" })
    // Each exchange was asked for the pair of this coin.
    expect(asked).toMatch(/ETH\/USD/)
    expect(asked).toMatch(/ethusd/)
    expect(asked).not.toMatch(/btc/i)
    say(officialOf("ETH", 3_002))
    expect((await wait(SECOND)).index).toMatchObject({
      value: 3_002,
      source: "official",
    })
  })
})

it("closes every connection, and starts over with fresh data", async () => {
  const { source, streams, sockets, asked, say, wait } = connect()
  say(hello())
  await wait(SECOND)
  source.close()
  expect(streams.every(({ closed }) => closed)).toBe(true)
  expect(sockets.every(({ closed }) => closed)).toBe(true)
  await vi.advanceTimersByTimeAsync(60 * MINUTE)
  expect([streams.length, sockets.length, asked.length]).toEqual([1, 2, 1])

  source.open()
  await wait(SECOND)
  expect([streams.length, sockets.length, asked.length]).toEqual([2, 4, 2])
})

describe("a session that has ended", () => {
  /** A server whose stream breaks, and that answers the question why with this status. */
  function broken(session: number | Error, startStatus = 200) {
    const { EventSource, made: streams } = fakeEventSources()
    const { WebSocket } = fakeSockets()
    const onSignedOut = vi.fn<() => void>()
    const asked: string[] = []
    const engine = createEngine({
      closes: [],
      learned: {},
      events: [],
      settings: { bankroll: 1_000_000_000, risk: "standard" },
    })
    const source = createLiveSource(engine, {
      origin: "https://ktrader.test",
      onSignedOut,
      EventSource,
      WebSocket,
      fetch: (url) => {
        asked.push(url)
        if (!url.endsWith("/api/session"))
          return Promise.resolve({
            ok: startStatus === 200,
            status: startStatus,
            json: () => Promise.resolve(start),
          })
        if (session instanceof Error) return Promise.reject(session)
        return Promise.resolve({
          ok: session === 200,
          status: session,
          json: () => Promise.resolve({}),
        })
      },
    })
    open = source
    source.open()
    const sessionAsked = () =>
      asked.filter((url) => url === "https://ktrader.test/api/session").length
    return { streams, onSignedOut, sessionAsked }
  }

  it("is found out by asking the server why the stream broke", async () => {
    const { streams, onSignedOut, sessionAsked } = broken(401)
    expect(sessionAsked()).toBe(0)
    streams.at(-1)?.emit("error")
    await vi.advanceTimersByTimeAsync(0)
    expect(sessionAsked()).toBe(1)
    expect(onSignedOut).toHaveBeenCalledTimes(1)
  })

  it("is not assumed while the session stands, or the server is in trouble", async () => {
    for (const status of [200, 500, 503, 403]) {
      const { streams, onSignedOut, sessionAsked } = broken(status)
      streams.at(-1)?.emit("error")
      await vi.advanceTimersByTimeAsync(0)
      expect(sessionAsked()).toBe(1)
      expect(onSignedOut, String(status)).not.toHaveBeenCalled()
      open?.close()
    }
  })

  it("is not assumed when the server cannot be reached, and the stream keeps trying", async () => {
    const { streams, onSignedOut, sessionAsked } = broken(
      new TypeError("Failed to fetch")
    )
    streams.at(-1)?.emit("error")
    await vi.advanceTimersByTimeAsync(SECOND)
    expect(onSignedOut).not.toHaveBeenCalled()
    expect(streams).toHaveLength(2)
    streams.at(-1)?.emit("error")
    await vi.advanceTimersByTimeAsync(0)
    expect(sessionAsked()).toBe(2)
  })

  it("is not asked about while the stream works", async () => {
    const { streams, onSignedOut, sessionAsked } = broken(401)
    streams.at(-1)?.say(hello())
    await vi.advanceTimersByTimeAsync(30 * SECOND)
    expect(sessionAsked()).toBe(0)
    expect(onSignedOut).not.toHaveBeenCalled()
  })

  it("is also heard from the start data", async () => {
    const { onSignedOut } = broken(200, 401)
    for (let passed = 0; passed < 2 * SECOND; passed += 250) {
      open?.advance(null)
      await vi.advanceTimersByTimeAsync(250)
    }
    expect(onSignedOut).toHaveBeenCalled()
  })
})
