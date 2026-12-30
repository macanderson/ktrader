/** The hub on Kalshi's live feed: the real clients against the mock exchange, in real time. */
import { THRESHOLDS } from "@ktrader/core/decide"
import { confirmedTs } from "@ktrader/core"
import type { LiveEvent, LiveEventOf } from "@ktrader/core"
import { createEngine } from "@ktrader/core/live/engine"
import { wait } from "@ktrader/kalshi/budget"
import { KalshiRest } from "@ktrader/kalshi/rest"
import { NOON, testClock } from "@ktrader/kalshi/testing/markets"
import { MockExchange } from "@ktrader/kalshi/testing/mock-exchange"
import type { MockOptions } from "@ktrader/kalshi/testing/mock-exchange"
import { afterEach, expect, it, vi } from "vitest"

import { systemClock } from "./clock"
import { createHub } from "./hub"
import type { HubRest } from "./hub"
import { kalshiFeed } from "./kalshi-feed"
import { hourSpecs, windowSpec } from "./testing/specs"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const CLOSE = NOON + 15 * MINUTE

const first = windowSpec(NOON, { floorStrike: 60_010 })
const second = windowSpec(CLOSE)
const third = windowSpec(CLOSE + 15 * MINUTE)
const HOUR_END = NOON + 60 * MINUTE
const last = windowSpec(HOUR_END - 15 * MINUTE, { floorStrike: 60_010 })
const hour = hourSpecs({
  closeTs: HOUR_END,
  lowest: 59_000,
  count: 20,
})

/** Real sockets in real time take longer on a busy machine. */
vi.setConfig({ testTimeout: 30_000 })

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

/** `aheadMs` is how far our clock is ahead of the exchange's. */
async function setup(startTs: number, options: MockOptions = {}, aheadMs = 0) {
  const { now: theirNow, jump } = testClock(startTs)
  const now = (): number => theirNow() + aheadMs
  const exchange = await MockExchange.start({ now: theirNow, ...options })
  cleanups.push(() => exchange.stop())
  for (const spec of [first, second, third, last, ...hour]) {
    exchange.floor.addMarket(spec)
    exchange.floor.setBook(spec.ticker, {
      bid: [[4_900, 1_000_000]],
      ask: [[5_100, 1_000_000]],
    })
  }
  const trade = ({ ticker } = first) =>
    exchange.floor.trade(ticker, "yes", 5_100, 100)

  const { hosts, credentials } = exchange
  const client = new KalshiRest({ hosts, now, tries: 1 })
  const rest: HubRest = {
    event: (...call) => client.event(...call),
    books: (...call) => client.books(...call),
    // The list of trades is a little behind the socket.
    async list(...call) {
      const rows = await client.list(...call)
      const listedTs = now() - 200
      return rows.filter(
        ({ created_time }) => Date.parse(String(created_time)) < listedTs
      )
    },
  }
  const timing = { retryMs: 20, longestRetryMs: 100, refusedMs: 300 }
  const feed = { credentials, url: hosts.socket, rest, now, timing }
  const clock = { ...systemClock, now }
  const pollEvery = { books: 200, trades: 200 }
  const openFeed = kalshiFeed(feed)
  const hub = createHub({ rest, clock, openFeed, pollEvery })
  const events: LiveEvent[] = []
  hub.on((event) => events.push(event))
  cleanups.push(() => hub.stop())

  const all = <T extends LiveEvent["type"]>(type: T) =>
    events.filter((event): event is LiveEventOf<T> => event.type === type)
  return {
    exchange,
    hub,
    now,
    jump,
    trade,
    all,
    spec: ({ ticker } = first) =>
      all("markets")
        .at(-1)
        ?.markets.find((market) => market.ticker === ticker),
    /** The trades of a contract since the last new start, in the order in which they came. */
    received: ({ ticker } = first) =>
      events
        .slice(events.findLastIndex(({ type }) => type === "hello") + 1)
        .flatMap((event) => (event.type === "prints" ? event.prints : []))
        .filter((print) => print.ticker === ticker),
    /** The trades of a contract as they really were. */
    traded: ({ ticker } = first) =>
      exchange.floor.prints.filter((print) => print.ticker === ticker),
    completeFrom: ({ ticker } = first) => {
      const history = hub
        .snapshot()
        .find((event) => event.type === "prints") as {
        completeFrom?: Record<string, number>
      }
      return history.completeFrom?.[ticker]
    },
    health: (id: string) =>
      all("health")
        .at(-1)
        ?.feeds.find((feed) => feed.id === id),
  }
}

const eventually = (check: () => void) =>
  vi.waitFor(check, { timeout: 20_000, interval: 20 })
const byId = <T extends { id: string }>(items: readonly T[]) =>
  [...items].sort((a, b) => a.id.localeCompare(b.id))

it("starts with everything that was traded before it was there", async () => {
  const test = await setup(NOON + 5 * MINUTE)
  const { exchange, hub, all, trade, now } = test
  for (let i = 0; i < 30; i++) trade()
  hub.start()
  await eventually(() => expect(test.health("kalshi")?.state).toBe("live"))
  await eventually(() => expect(test.completeFrom()).toBe(NOON))
  trade()
  await eventually(() => expect(test.received()).toHaveLength(31))
  expect(byId(test.received())).toEqual(byId(test.traded()))
  // Its trades start before it opens, so none can be missing.
  expect(test.completeFrom(second)).toBe(second.openTs)
  // Hourly contracts start now. Reading back fifty of them would cost too much.
  const [contract] = hour
  expect(test.completeFrom(contract)).toBeGreaterThan(NOON + 5 * MINUTE)
  expect(test.completeFrom(contract)).toBeLessThanOrEqual(now())

  // The window comes with its whole order book, the others with their best prices.
  expect(all("book").map(({ book }) => book.ticker)).toContain(first.ticker)
  const priced = new Set(
    all("quotes").flatMap(({ quotes }) => quotes.map(({ ticker }) => ticker))
  )
  const followed = all("markets").at(-1)?.markets ?? []
  expect(followed.length).toBeGreaterThan(30)
  for (const { ticker } of followed) expect(priced).toContain(ticker)

  exchange.index(60_123)
  await eventually(() =>
    expect(all("index").at(-1)?.tick).toMatchObject({
      value: 60_123,
      source: "official",
    })
  )
})

it("moves on to the next window without losing a trade", async () => {
  const test = await setup(CLOSE - 1_500)
  const { exchange, hub, trade, now } = test
  hub.start()
  const trading = setInterval(() => trade(now() < CLOSE ? first : second), 15)
  cleanups.push(() => clearInterval(trading))
  await eventually(() => expect(test.spec(second)?.status).toBe("open"))
  expect(test.spec(first)?.status).toBe("closed")

  // Kalshi announces the strike, then the result.
  const strike = { floor_strike: 60_050, strike_type: "greater_or_equal" }
  exchange.announce({
    event_type: "metadata_updated",
    market_ticker: second.ticker,
    ...strike,
  })
  exchange.settle(first.ticker, "yes")
  await eventually(() => {
    expect(test.spec(second)?.floorStrike).toBe(60_050)
    expect(test.spec(first)?.result).toBe("yes")
  })
  await eventually(() =>
    expect(test.received(second).length).toBeGreaterThan(20)
  )
  clearInterval(trading)
  await eventually(() => {
    for (const spec of [first, second])
      expect(byId(test.received(spec))).toEqual(byId(test.traded(spec)))
  })
  expect(test.completeFrom(second)).toBe(second.openTs)
  expect(test.all("hello").filter(({ mode }) => mode === "poll")).toEqual([])
})

it("makes up for a dropped connection while trading goes on", async () => {
  const test = await setup(NOON + 5 * MINUTE)
  const { exchange, hub, trade, jump } = test
  hub.start()
  await eventually(() => expect(test.completeFrom()).toBe(NOON))
  trade()
  await eventually(() => expect(test.received()).toHaveLength(1))

  exchange.disconnect()
  for (let i = 0; i < 10; i++) trade()
  // Longer than the overlap that hides small mistakes, and too short to start polling.
  jump(5_000)
  const trading = setInterval(() => trade(), 20)
  cleanups.push(() => clearInterval(trading))
  // Announced to nobody.
  exchange.floor.markets.set(first.ticker, { ...first, floorStrike: 60_020 })
  await eventually(() => expect(exchange.connections).toBe(2))
  await eventually(() => {
    expect(test.spec()?.floorStrike).toBe(60_020)
    expect(test.health("kalshi")?.state).toBe("live")
    expect(test.received().length).toBeGreaterThan(40)
  })
  clearInterval(trading)
  await eventually(() =>
    expect(byId(test.received())).toEqual(byId(test.traded()))
  )
  // Nothing is missing, so nobody has to start over.
  expect(test.completeFrom()).toBe(NOON)
  expect(test.all("hello")).toEqual([])
})

it("keeps the prices of a quiet market young enough to trade on, until the line goes dead", async () => {
  const { exchange, hub, now, all } = await setup(NOON + 5 * MINUTE)
  const age = () =>
    now() -
    (all("quotes")
      .flatMap(({ quotes }) => quotes)
      .findLast(({ ticker }) => ticker === first.ticker)?.ts ?? 0)
  hub.start()
  await eventually(() => expect(age()).toBeLessThan(MINUTE))

  // Nobody trades and no order changes.
  let oldest = 0
  for (let i = 0; i < 80; i++) {
    await wait(50)
    oldest = Math.max(oldest, age())
  }
  expect(oldest).toBeLessThan(THRESHOLDS.maxQuoteAgeMs)

  exchange.silent = true
  await wait(THRESHOLDS.maxQuoteAgeMs + 500)
  expect(age()).toBeGreaterThan(THRESHOLDS.maxQuoteAgeMs)
})

it("knows the age of a price and of the index when our clock is 5 seconds ahead or behind", async () => {
  const run = async (aheadMs: number): Promise<void> => {
    const { exchange, hub, now, all, health } = await setup(
      NOON + 5 * MINUTE,
      {},
      aheadMs
    )
    // What the bot goes by.
    const engine = createEngine({
      closes: [],
      learned: {},
      events: [],
      settings: { bankroll: 0, risk: "standard" },
    })
    hub.on((event) => engine.push(event))
    const age = (): number =>
      engine.view(first.ticker, now())?.quoteAgeMs ?? Infinity
    const indexAge = (): number => {
      const tick = all("index").at(-1)?.tick
      return tick ? now() - confirmedTs(tick) : Infinity
    }
    /** The index speaks once a second. */
    let value = 50_000
    const speak = setInterval(() => exchange.index(++value), SECOND)
    cleanups.push(() => clearInterval(speak))
    hub.start()
    await eventually(() => {
      expect(age()).toBeLessThan(THRESHOLDS.maxQuoteAgeMs)
      expect(indexAge()).toBeLessThan(THRESHOLDS.maxIndexAgeMs)
      expect(health("index")?.state).toBe("live")
      expect(health("kalshi")?.state).toBe("live")
    })

    // Nobody trades and no order changes, for longer than the hub waits before it gives a feed up.
    let oldest = 0
    let youngest = Infinity
    let oldestIndex = 0
    let youngestIndex = Infinity
    for (let i = 0; i < 240; i++) {
      await wait(50)
      oldest = Math.max(oldest, age())
      youngest = Math.min(youngest, age())
      oldestIndex = Math.max(oldestIndex, indexAge())
      youngestIndex = Math.min(youngestIndex, indexAge())
    }
    expect(oldestIndex).toBeLessThan(THRESHOLDS.maxIndexAgeMs)
    expect(youngestIndex).toBeGreaterThanOrEqual(0)
    // The newest value counts, not one that is 5 seconds old.
    expect(engine.view(first.ticker, now())?.past.index(0)).toBe(
      all("index").at(-1)?.tick.value
    )
    expect(health("index")?.state).toBe("live")
    expect(oldest).toBeLessThan(THRESHOLDS.maxQuoteAgeMs)
    expect(youngest).toBeGreaterThanOrEqual(0)
    expect(all("hello")).toEqual([])
    const gapMs = health("kalshi")?.clockGapMs ?? 0
    expect(Math.abs(gapMs + aheadMs)).toBeLessThan(500)

    exchange.silent = true
    await wait(THRESHOLDS.maxQuoteAgeMs + 100)
    expect(age()).toBeGreaterThan(THRESHOLDS.maxQuoteAgeMs)
    expect(indexAge()).toBeGreaterThan(THRESHOLDS.maxIndexAgeMs)
  }
  await Promise.all([run(5_000), run(-5_000)])
})

it("goes on with the right prices at once when Kalshi's dates came from the future until the line broke", async () => {
  const { exchange, hub, now, all } = await setup(NOON + 5 * MINUTE)
  // What the bot goes by.
  const engine = createEngine({
    closes: [],
    learned: {},
    events: [],
    settings: { bankroll: 0, risk: "standard" },
  })
  hub.on((event) => engine.push(event))
  const bid = () => engine.view(first.ticker, now())?.bid
  const setBid = (price: number): void => {
    exchange.floor.setBook(first.ticker, {
      bid: [[price, 1_000_000]],
      ask: [[5_100, 1_000_000]],
    })
  }
  // As when one server of Kalshi has a wrong clock, and the next line goes to another one.
  exchange.transitMs = -5 * MINUTE
  hub.start()
  await eventually(() => expect(bid()).toBe(4_900))
  exchange.transitMs = 0
  exchange.disconnect()
  setBid(4_800)
  await eventually(() => expect(bid()).toBe(4_800))
  const last = all("quotes").at(-1)?.quotes.at(-1)
  expect(last?.ts).toBeLessThanOrEqual(now())
})

const FAULTS = {
  "is lost": (exchange: MockExchange) => {
    exchange.refuse = 503
    exchange.disconnect()
  },
  // Nobody is told, and for a while it only looks quiet.
  "goes dead": (exchange: MockExchange) => {
    exchange.silent = true
  },
}

it.each(Object.entries(FAULTS))(
  "reads the last trades of a window when the connection %s before the close",
  async (_what, fail) => {
    const test = await setup(HOUR_END - 1_500)
    const { exchange, hub, trade, jump, now } = test
    const [contract] = hour
    hub.start()
    await eventually(() => {
      expect(test.completeFrom(last)).toBe(last.openTs)
      expect(test.completeFrom(contract)).toBeLessThan(HOUR_END)
    })

    fail(exchange)
    for (let i = 0; i < 10; i++) trade(last)
    trade(contract)
    // Nobody waits for trades of these contracts any more, and it is too soon to start polling.
    jump(HOUR_END + 5_100 - now())
    await eventually(() => expect(test.received(last)).toHaveLength(10))
    expect(test.completeFrom(last)).toBe(last.openTs)
    // Those of the hourly contract are not read, so they have to count as missing.
    expect(test.completeFrom(contract)).toBe(HOUR_END)
    expect(test.all("hello")).toEqual([])
  }
)

it("fills the holes of a bad line with a few reads, not one for each", async () => {
  const test = await setup(NOON + 5 * MINUTE)
  const { exchange, hub, trade } = test
  const reads = () =>
    exchange.requests.filter(({ call }) => call === "GET /markets/trades")
  hub.start()
  await eventually(() => expect(test.completeFrom()).toBe(NOON))
  const before = reads().length
  for (let i = 0; i < 30; i++) {
    exchange.skip("trade")
    trade()
    // This one shows that the one before it is missing.
    trade()
  }
  await eventually(() =>
    expect(byId(test.received())).toEqual(byId(test.traded()))
  )
  // Time enough for the rest of them to be sent, if there were any.
  await wait(1_000)
  expect(reads().length - before).toBeLessThanOrEqual(3)
  expect(test.completeFrom()).toBe(NOON)
})

it("remembers a new hole while it still reads for an older one", async () => {
  const test = await setup(NOON + 5 * MINUTE)
  const { exchange, hub, trade, now } = test
  const call = "GET /markets/trades"
  exchange.trouble(call, { kind: "answer late", ms: 1_000 })
  exchange.trouble(call, { kind: "refused", status: 503, code: "busy" })
  hub.start()
  await eventually(() =>
    expect(exchange.requests.map((request) => request.call)).toContain(call)
  )
  // That answer is on its way, and these are too late to be in it.
  exchange.skip("trade")
  trade()
  const lostTs = now()
  trade()
  await wait(1_500)
  await eventually(() =>
    expect(test.completeFrom()).toBeGreaterThanOrEqual(lostTs)
  )
})

it("admits what it could not make up for", async () => {
  const test = await setup(NOON + 5 * MINUTE)
  const { exchange, hub, trade, now } = test
  hub.start()
  await eventually(() => expect(test.completeFrom()).toBe(NOON))

  exchange.trouble("GET /markets/trades", { kind: "request lost" })
  exchange.disconnect()
  trade()
  const droppedTs = now()
  await eventually(() =>
    expect(test.completeFrom()).toBeGreaterThanOrEqual(droppedTs)
  )
  expect(test.received()).toEqual([])
})

it("reads the public endpoints while the key is refused, and says why", async () => {
  const test = await setup(NOON + 5 * MINUTE)
  const { exchange, hub, trade, all } = test
  exchange.refuse = 401
  hub.start()
  await eventually(() => expect(all("hello").at(-1)?.mode).toBe("poll"))
  trade()
  await eventually(() => expect(test.received()).toHaveLength(1))
  await eventually(() =>
    expect(test.health("kalshi")).toMatchObject({
      state: "delayed",
      note: "Kalshi refused the API key, or this computer's clock is wrong. Until it works, prices are read every few seconds.",
    })
  )

  exchange.refuse = null
  await eventually(() => expect(all("hello").at(-1)?.mode).toBe("socket"))
  trade()
  await eventually(() => expect(test.received()).toHaveLength(2))
  expect(test.received()).toEqual(test.traded())
})

it("passes on a pause at once", async () => {
  const { exchange, hub, spec, health } = await setup(NOON + 5 * MINUTE)
  hub.start()
  await eventually(() => expect(health("kalshi")?.state).toBe("live"))
  const { ticker } = first
  exchange.announce({ event_type: "deactivated", market_ticker: ticker })
  await eventually(() => expect(spec()?.status).toBe("paused"))
  exchange.announce({ event_type: "activated", market_ticker: ticker })
  await eventually(() => expect(spec()?.status).toBe("open"))
})

it("does without the official index when the key may not read it", async () => {
  const { hub, health } = await setup(NOON + 5 * MINUTE, {
    notAllowed: ["cfbenchmarks_value"],
  })
  hub.start()
  await eventually(() => {
    expect(health("kalshi")).toMatchObject({ state: "live", note: null })
    expect(health("index")).toMatchObject({
      state: "down",
      note: "This API key may not read the official index. Without the official index, Bitcoin's price is an estimate from Kraken and Bitstamp.",
    })
  })
})
