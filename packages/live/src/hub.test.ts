import { fromNewYork } from "@ktrader/core"
import { BOOK_LEVELS_SENT, quoteAge } from "@ktrader/core"
import type {
  Book,
  CompleteFrom,
  LiveEvent,
  LiveEventOf,
  MarketSpec,
  Print,
  Quote,
  TradesReadAt,
} from "@ktrader/core"
import { THRESHOLDS } from "@ktrader/core/decide"
import { createEngine } from "@ktrader/core/live/engine"
import type { VenueQuote } from "@ktrader/feeds/exchanges/exchange"
import type { WatchOptions } from "@ktrader/feeds/exchanges/watch"
import { BITCOIN_15M, upDownOf } from "@ktrader/kalshi/coins"
import { KalshiError } from "@ktrader/kalshi/rest"
import type { SocketStatus } from "@ktrader/kalshi/socket"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { OpenFeed, Sink } from "./feed"
import { createHub } from "./hub"
import type { Hub, HubOptions, Listener } from "./hub"
import { shareHub } from "./shared"
import { openStream } from "./stream"
import { fakeKalshi, REFUSAL } from "./testing/fake-kalshi"
import { readStream } from "./testing/read-stream"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
/** A Monday in winter, noon in New York. */
const NOON = Date.UTC(2026, 11, 28, 17)
const THURSDAY = fromNewYork(2026, 12, 31, 0) ?? 0

const FIRST = "KXBTC15M-26DEC281215-15"
const SECOND_WINDOW = "KXBTC15M-26DEC281230-30"
const THIRD = "KXBTC15M-26DEC281245-45"

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

/** What a listener knows after all these events. */
function picture(events: readonly LiveEvent[]) {
  const quotes = new Map<string, Quote>()
  const books = new Map<string, unknown>()
  let markets: MarketSpec[] = []
  let prints: Print[] = []
  let completeFrom: CompleteFrom = {}
  let readAt: TradesReadAt = {}
  let index: unknown[] = []
  for (const event of events) {
    if (event.type === "hello") {
      quotes.clear()
      books.clear()
      ;[markets, prints, completeFrom, readAt, index] = [[], [], {}, {}, []]
    } else if (event.type === "markets") {
      markets = event.markets
      const isListed = ({ ticker }: { ticker: string }) =>
        markets.some((spec) => spec.ticker === ticker)
      for (const map of [quotes, books])
        for (const ticker of map.keys())
          if (!isListed({ ticker })) map.delete(ticker)
      prints = prints.filter(isListed)
      const listed = (byTicker: Readonly<Record<string, number>>) =>
        Object.fromEntries(
          Object.entries(byTicker).filter(([ticker]) => isListed({ ticker }))
        )
      completeFrom = listed(completeFrom)
      readAt = listed(readAt)
    } else if (event.type === "quotes")
      for (const quote of event.quotes) quotes.set(quote.ticker, quote)
    else if (event.type === "book") books.set(event.book.ticker, event.book)
    else if (event.type === "prints") {
      prints.push(...event.prints)
      completeFrom = { ...completeFrom, ...event.completeFrom }
      readAt = { ...readAt, ...event.readAt }
    } else if (event.type === "index") index.push(event.tick)
  }
  return {
    markets,
    quotes: Object.fromEntries(quotes),
    books: Object.fromEntries(books),
    prints: prints.sort((a, b) => a.ts - b.ts),
    completeFrom,
    readAt,
    index,
  }
}

const only = <T extends LiveEvent["type"]>(
  events: readonly LiveEvent[],
  type: T
) => events.filter((event): event is LiveEventOf<T> => event.type === type)
const tickersOf = (event: LiveEventOf<"markets"> | undefined) =>
  event?.markets.map(({ ticker }) => ticker) ?? []
const kalshiHealth = (events: readonly LiveEvent[]) =>
  only(events, "health")
    .at(-1)
    ?.feeds.find(({ id }) => id === "kalshi")

let running: Hub[] = []

function start(
  startTs: number,
  options: Partial<HubOptions> = {},
  kalshi = fakeKalshi()
) {
  vi.setSystemTime(startTs)
  const events: LiveEvent[] = []
  const hub = createHub({ rest: kalshi.rest, openFeed: null, ...options })
  running.push(hub)
  events.push(...hub.snapshot())
  hub.on((event) => events.push(event))
  hub.start()
  return { hub, kalshi, events }
}

beforeEach(() => {
  vi.useFakeTimers()
  running = []
})
afterEach(() => {
  for (const hub of running) hub.stop()
  vi.useRealTimers()
})

/** Minutes pass in these tests, and a busy machine needs its time for that. */
const SLOW = { timeout: 30_000 }

describe("without a key", SLOW, () => {
  it("has everything that matters right after the start", async () => {
    const { events, kalshi } = start(NOON + 5 * MINUTE)
    expect(events.map(({ type }) => type).slice(0, 4)).toEqual([
      "hello",
      "quotes",
      "prints",
      "health",
    ])
    await pass(0)
    const { markets, quotes, books, prints, completeFrom } = picture(events)
    expect(markets.slice(0, 2).map(({ ticker }) => ticker)).toEqual([
      FIRST,
      SECOND_WINDOW,
    ])
    // The strike says where the price is, so the ladders are centered at once.
    const strikes = markets.flatMap(({ kind, floorStrike }) =>
      kind === "above" ? [floorStrike] : []
    )
    expect(strikes[0]).toBeLessThan(50_010 - 10 * 100)
    expect(strikes.at(-1)).toBeGreaterThan(50_010 + 10 * 100)
    expect(Object.keys(quotes).sort()).toEqual(
      markets.map(({ ticker }) => ticker).sort()
    )
    expect(Object.keys(books)).toEqual([FIRST])
    expect(prints).toEqual(kalshi.tradesBetween(FIRST, NOON, Date.now()))
    expect(completeFrom[FIRST]).toBe(NOON)
    // The trades of hourly contracts are not read, so none of theirs may count as known.
    for (const { ticker, kind, closeTs } of markets)
      if (kind !== "updown") expect(completeFrom[ticker]).toBe(closeTs)
  })

  it("says that prices are read every few seconds, and why", async () => {
    const { events } = start(NOON + 5 * MINUTE, {
      whyPolling: "There is no API key, so prices are read every few seconds.",
    })
    await pass(SECOND)
    expect(kalshiHealth(events)).toMatchObject({
      state: "delayed",
      lastTs: NOON + 5 * MINUTE + SECOND,
      note: "There is no API key, so prices are read every few seconds.",
    })
    const health = only(events, "health").length
    await pass(20 * SECOND)
    expect(only(events, "health").length).toBe(health + 4)
  })

  it("reads prices often enough for the engine to rely on them", async () => {
    const { events } = start(NOON + 5 * MINUTE)
    await pass(0)
    for (let i = 0; i < 40; i++) {
      await pass(250)
      const { markets, quotes } = picture(events)
      const ages = markets
        .filter(({ status }) => status === "open")
        .map(({ ticker }) => Date.now() - (quotes[ticker]?.ts ?? 0))
      expect(ages.length).toBeGreaterThan(40)
      // Half a second is left for the way from Kalshi to the page.
      expect(Math.max(...ages)).toBeLessThan(THRESHOLDS.maxQuoteAgeMs - 500)
    }
  })

  it("goes on with prices when only trades are refused, and says what is missing", async () => {
    const { events, kalshi } = start(NOON + 5 * MINUTE, {
      whyPolling: "There is no API key.",
    })
    await pass(SECOND)
    kalshi.refused.add("trades")
    await pass(10 * SECOND)
    // A refusal now and then is nothing to worry about.
    expect(kalshiHealth(events)?.note).toBe("There is no API key.")
    await pass(10 * SECOND)
    expect(kalshiHealth(events)).toMatchObject({
      state: "delayed",
      note: `There is no API key. Trades are missing. ${REFUSAL}`,
    })
    expect(picture(events).quotes[FIRST]?.ts).toBe(Date.now())
    kalshi.refused.clear()
    await pass(16 * SECOND)
    expect(kalshiHealth(events)?.note).toBe("There is no API key.")
    const { prints, completeFrom } = picture(events)
    const last = prints.at(-1)?.ts ?? 0
    expect(last).toBeGreaterThan(Date.now() - 5 * SECOND)
    expect(prints).toEqual(kalshi.tradesBetween(FIRST, NOON, last + 1))
    expect(completeFrom[FIRST]).toBe(NOON)
  })

  it("goes from one window to the next without losing a trade", async () => {
    const { events, kalshi } = start(NOON + 14 * MINUTE)
    await pass(MINUTE - 1)
    expect(tickersOf(only(events, "markets").at(-1)).slice(0, 2)).toEqual([
      FIRST,
      SECOND_WINDOW,
    ])
    await pass(101)
    const [closed, opened, next] = picture(events).markets
    expect(closed).toMatchObject({ ticker: FIRST, status: "closed" })
    expect(opened).toMatchObject({
      ticker: SECOND_WINDOW,
      status: "open",
      floorStrike: null,
    })
    expect(next).toMatchObject({ ticker: THIRD, status: "unopened" })

    await pass(5 * SECOND)
    expect(picture(events).markets.slice(0, 3)).toMatchObject([
      { ticker: FIRST, result: "yes", settledAt: 50_010 },
      { ticker: SECOND_WINDOW, floorStrike: 50_000 },
      { ticker: THIRD, status: "unopened" },
    ])
    await pass(10 * SECOND)
    expect(picture(events).markets[0]?.ticker).toBe(SECOND_WINDOW)

    // One gone, one running: every trade came exactly once.
    const prints = only(events, "prints").flatMap((event) => event.prints)
    const of = (ticker: string) =>
      prints.filter((print) => print.ticker === ticker)
    expect(of(FIRST)).toEqual(
      kalshi.tradesBetween(FIRST, NOON, NOON + 15 * MINUTE)
    )
    const last = of(SECOND_WINDOW).at(-1)?.ts ?? 0
    expect(last).toBeGreaterThan(Date.now() - 5 * SECOND)
    expect(of(SECOND_WINDOW)).toEqual(
      kalshi.tradesBetween(SECOND_WINDOW, NOON, last + 1)
    )
  })

  it("gets the last trades of a window even when Kalshi refuses them around its close", async () => {
    const { events, kalshi } = start(NOON + 14 * MINUTE)
    await pass(30 * SECOND)
    kalshi.refused.add("trades")
    await pass(33 * SECOND)
    kalshi.refused.clear()
    await pass(9 * SECOND)
    // Its result is in, and in a moment it is gone.
    const { markets, prints } = picture(events)
    expect(markets[0]).toMatchObject({ ticker: FIRST, result: "yes" })
    expect(prints.filter(({ ticker }) => ticker === FIRST)).toEqual(
      kalshi.tradesBetween(FIRST, NOON, NOON + 15 * MINUTE)
    )
  })

  it("goes from one hour to the next", async () => {
    const { events } = start(NOON + 49 * MINUTE + 30 * SECOND)
    await pass(MINUTE)
    vi.setSystemTime(NOON + HOUR - 30 * SECOND)
    await pass(3 * MINUTE)

    const lists = only(events, "markets")
    const names = [...new Set(lists.flatMap(tickersOf))]
    const hour = (name: string) =>
      names.filter((ticker) => ticker.startsWith(name))
    expect(hour("KXBTCD-26DEC2813").length).toBeGreaterThan(20)
    expect(hour("KXBTC-26DEC2814").length).toBeGreaterThan(20)
    // Nothing flickers: a contract that is gone does not come back.
    for (const name of names) {
      const there = lists.map((list) => tickersOf(list).includes(name))
      const changes = there.filter((is, i) => i > 0 && is !== there[i - 1])
      expect(changes.length).toBeLessThanOrEqual(2)
    }
    // The old hour stayed until its results and the average behind them were in.
    const isOld = ({ eventTicker }: MarketSpec) =>
      eventTicker === "KXBTCD-26DEC2813"
    const last = lists.findLast(({ markets }) => markets.some(isOld))
    expect(last?.markets.find(isOld)).toMatchObject({ settledAt: 50_010 })
    expect(lists.at(-1)?.markets.some(isOld)).toBe(false)
  })

  it("stays inside the request budget, even when busy windows change", async () => {
    const busy = fakeKalshi({ tradesPerSecond: 200 })
    start(NOON + 14 * MINUTE + 15 * SECOND, {}, busy)
    await pass(100 * SECOND)
    // Leaves out the start, which reads back as far as it can, once.
    const spentIn = (from: number): number =>
      busy.requests
        .filter(({ ts }) => ts >= from && ts < from + MINUTE)
        .reduce((sum, { tokens }) => sum + tokens, 0)
    for (let second = 5; second <= 40; second++) {
      const from = NOON + 14 * MINUTE + (15 + second) * SECOND
      expect(spentIn(from) / 60).toBeGreaterThan(30)
      expect(spentIn(from) / 60).toBeLessThan(50)
    }
  })

  it("notices a pause and its end", async () => {
    const { events, kalshi } = start(NOON + 5 * MINUTE)
    const status = () =>
      picture(events).markets.find(({ ticker }) => ticker === FIRST)?.status
    await pass(SECOND)
    kalshi.paused.add(FIRST)
    await pass(16 * SECOND)
    expect(status()).toBe("paused")
    kalshi.paused.delete(FIRST)
    await pass(16 * SECOND)
    expect(status()).toBe("open")
  })

  it("explains the weekly maintenance and waits for the first window after it", async () => {
    const { events, kalshi } = start(THURSDAY + 3 * HOUR - 10 * SECOND)
    await pass(4 * MINUTE)
    // Nothing trades, so there is next to nothing to ask.
    const [before, asked] = [events.length, kalshi.requests.length]
    await pass(MINUTE)
    expect(kalshi.requests.length - asked).toBeLessThanOrEqual(1)
    expect(only(events.slice(before), "quotes")).toHaveLength(0)
    expect(picture(events).markets).toMatchObject([
      { eventTicker: "KXBTC15M-26DEC310515", status: "unopened" },
    ])
    expect(kalshiHealth(events)?.note).toBe(
      "Kalshi is closed for its weekly maintenance. The next contract opens at 5:00 AM New York time."
    )

    // The rest of the night in one jump, as if the server had been asleep.
    vi.setSystemTime(THURSDAY + 5 * HOUR - 10 * SECOND)
    await pass(20 * SECOND)
    expect(picture(events).markets.slice(0, 2)).toMatchObject([
      { eventTicker: "KXBTC15M-26DEC310515", status: "open" },
      { eventTicker: "KXBTC15M-26DEC310530", status: "unopened" },
    ])
    expect(picture(events).markets.map(({ kind }) => kind)).toContain("above")
    expect(kalshiHealth(events)?.note).not.toContain("maintenance")
  })

  it("says so when Kalshi cannot be reached, and recovers", async () => {
    const { events, kalshi } = start(NOON + 5 * MINUTE)
    await pass(SECOND)
    kalshi.failure = new KalshiError(
      "The connection to Kalshi failed.",
      null,
      ""
    )
    await pass(10 * SECOND)
    expect(kalshiHealth(events)?.state).toBe("delayed")
    await pass(10 * SECOND)
    expect(kalshiHealth(events)).toMatchObject({
      state: "down",
      note: "The connection to Kalshi failed.",
    })
    kalshi.failure = null
    await pass(5 * SECOND)
    expect(kalshiHealth(events)?.state).toBe("delayed")
    // The trades of those twenty seconds are read afterwards.
    await pass(15 * SECOND)
    const { prints } = picture(events)
    const last = prints.at(-1)?.ts ?? 0
    expect(last).toBeGreaterThan(Date.now() - 5 * SECOND)
    expect(prints).toEqual(kalshi.tradesBetween(FIRST, NOON, last + 1))
  })

  it("says after every read of the trades that it has looked, news or not", async () => {
    const { events, kalshi } = start(NOON + 5 * MINUTE, {}, quietKalshi())
    await pass(SECOND)
    expect(picture(events).prints).toEqual([])
    expect(picture(events).readAt).toEqual({ [FIRST]: NOON + 5 * MINUTE })
    const reads = (): number =>
      kalshi.requests.filter(({ kind }) => kind === "trades").length
    const [told, asked] = [only(events, "prints").length, reads()]
    await pass(20 * SECOND)
    expect(reads() - asked).toBe(5)
    // Nobody traded, and every read is worth a word all the same.
    expect(only(events, "prints").length - told).toBe(5)
    expect(picture(events).readAt).toEqual({ [FIRST]: Date.now() - SECOND })
    expect(picture(events).prints).toEqual([])
  })

  it("lets the page tell a window without trades from trades that cannot be read", async () => {
    const { events, kalshi } = start(NOON + 5 * MINUTE, {}, quietKalshi())
    const engine = createEngine({
      closes: [],
      learned: {},
      events: [],
      settings: { bankroll: 0, risk: "standard" },
    })
    let pushed = 0
    const flowState = () => {
      for (const event of events.slice(pushed)) engine.push(event)
      pushed = events.length
      return engine.read(Date.now()).desk.current?.flowState
    }
    await pass(SECOND)
    expect(flowState()).toBe("none")
    kalshi.refused.add("trades")
    await pass(12 * SECOND)
    expect(flowState()).toBe("none")
    await pass(8 * SECOND)
    // Prices still come. Only the trades have not been read for a while.
    expect(picture(events).quotes[FIRST]?.ts).toBe(Date.now())
    expect(flowState()).toBe("unknown")
    kalshi.refused.clear()
    await pass(16 * SECOND)
    expect(flowState()).toBe("none")
  })

  it("catches up a late listener with exactly what the first one knows", async () => {
    const { hub, events } = start(NOON + 13 * MINUTE)
    for (let i = 0; i < 30; i++) {
      await pass(5_300)
      expect(picture(hub.snapshot())).toEqual(picture(events))
    }
  })

  it("leaves nothing running when it stops", async () => {
    const { hub, events, kalshi } = start(NOON + 5 * MINUTE)
    await pass(10 * SECOND)
    hub.stop()
    const [heard, asked] = [events.length, kalshi.requests.length]
    expect(vi.getTimerCount()).toBe(0)
    await pass(MINUTE)
    expect(events).toHaveLength(heard)
    expect(kalshi.requests).toHaveLength(asked)
  })
})

/** A Kalshi where nobody trades. */
const quietKalshi = () => fakeKalshi({ tradesPerSecond: 0 })

/** Kalshi's live feed, as the test wants it. */
interface FakeFeed {
  status: SocketStatus
  followed: string[]
  isStopped: boolean
  sink: Sink | null
  open: OpenFeed
}

function fakeFeed(): FakeFeed {
  const feed: FakeFeed = {
    status: {
      isLive: true,
      isRefused: false,
      lastTs: null,
      delayMs: null,
      clockGapMs: null,
      problem: null,
      index: { canArrive: true, lastTs: null, delayMs: null, problem: null },
    },
    followed: [],
    isStopped: false,
    sink: null,
    open: (sink) => {
      feed.sink = sink
      return {
        follow(markets) {
          feed.followed = markets.map(({ ticker }) => ticker)
        },
        status: () => feed.status,
        stop() {
          feed.isStopped = true
        },
      }
    },
  }
  return feed
}

describe("with a key", () => {
  it("listens to the live feed and does not poll", async () => {
    const feed = fakeFeed()
    const { events, kalshi, hub } = start(NOON + 5 * MINUTE, {
      openFeed: feed.open,
    })
    await pass(30 * SECOND)
    expect(events[0]).toMatchObject({ type: "hello", mode: "socket" })
    expect(only(events, "hello")).toHaveLength(1)
    expect(new Set(kalshi.requests.map(({ kind }) => kind))).toEqual(
      new Set(["event"])
    )
    expect(feed.followed).toEqual(tickersOf(only(events, "markets").at(-1)))
    expect(kalshiHealth(events)).toMatchObject({ state: "live", note: null })
    hub.stop()
    expect(feed.isStopped).toBe(true)
  })

  it("hands out the book of this moment, and none where the feed knows none exactly", () => {
    const feed = fakeFeed()
    const book: Book = { ticker: FIRST, ts: NOON, bids: [], asks: [] }
    const { hub } = start(NOON + 5 * MINUTE, {
      openFeed: (sink) => ({
        ...feed.open(sink),
        book: (ticker) => (ticker === FIRST ? book : null),
      }),
    })
    expect(hub.book?.(FIRST)).toBe(book)
    expect(hub.book?.(THIRD)).toBeNull()
    expect(start(NOON + 5 * MINUTE).hub.book?.(FIRST)).toBeNull()
  })

  it("passes on what is announced at once", async () => {
    const feed = fakeFeed()
    const { events } = start(NOON + 5 * MINUTE, { openFeed: feed.open })
    await pass(SECOND)
    const before = only(events, "markets").length
    feed.sink?.change("KXHIGHNY-26DEC28-B53.5", { status: "paused" })
    expect(only(events, "markets")).toHaveLength(before)
    feed.sink?.change(FIRST, { status: "paused" })
    expect(picture(events).markets[0]?.status).toBe("paused")
  })

  it("looks again at everything when announcements were missed", async () => {
    const feed = fakeFeed()
    const { events, kalshi } = start(NOON + 5 * MINUTE, { openFeed: feed.open })
    await pass(2 * SECOND)
    kalshi.paused.add(FIRST)
    await pass(30 * SECOND)
    expect(picture(events).markets[0]?.status).toBe("open")
    feed.sink?.reread()
    await pass(SECOND)
    expect(picture(events).markets[0]?.status).toBe("paused")
  })

  it("reads the public endpoints when the key is refused, and says why", async () => {
    const feed = fakeFeed()
    Object.assign(feed.status, {
      isLive: false,
      isRefused: true,
      problem: "Kalshi refused the API key.",
    })
    const { events, kalshi } = start(NOON + 5 * MINUTE, { openFeed: feed.open })
    await pass(2 * SECOND)
    expect(only(events, "hello").at(-1)?.mode).toBe("poll")
    expect(kalshi.requests.some(({ kind }) => kind === "trades")).toBe(true)
    expect(picture(events).prints.length).toBeGreaterThan(0)
    expect(kalshiHealth(events)).toMatchObject({
      state: "delayed",
      note: "Kalshi refused the API key. Until it works, prices are read every few seconds.",
    })
  })

  it("waits a moment before it falls back, and returns as soon as it can", async () => {
    const feed = fakeFeed()
    const { events, kalshi, hub } = start(NOON + 5 * MINUTE, {
      openFeed: feed.open,
    })
    await pass(5 * SECOND)
    Object.assign(feed.status, {
      isLive: false,
      problem: "The connection to Kalshi was lost.",
    })
    await pass(9 * SECOND)
    expect(only(events, "hello")).toHaveLength(1)
    expect(kalshiHealth(events)).toMatchObject({
      state: "connecting",
      note: "The connection to Kalshi was lost.",
    })
    // The live feed hears of every trade, so there is no read to speak of.
    expect(picture(events).readAt).toEqual({})
    await pass(3 * SECOND)
    expect(only(events, "hello").at(-1)?.mode).toBe("poll")
    expect(picture(events)).toEqual(picture(hub.snapshot()))
    expect(Object.values(picture(events).completeFrom)).toContain(NOON + HOUR)
    // It fell back two seconds ago and read the trades at once.
    expect(picture(events).readAt).toEqual({ [FIRST]: Date.now() - 2 * SECOND })

    Object.assign(feed.status, { isLive: true, problem: null })
    await pass(SECOND)
    expect(only(events, "hello").at(-1)?.mode).toBe("socket")
    expect(only(events, "hello")).toHaveLength(3)
    expect(picture(events).readAt).toEqual({})
    expect(picture(hub.snapshot()).readAt).toEqual({})
    // What was polled is not thrown away.
    expect(picture(events).prints.length).toBeGreaterThan(0)
    expect(picture(events).completeFrom).toEqual({ [FIRST]: NOON })
    const asked = kalshi.requests.length
    await pass(30 * SECOND)
    expect(kalshi.requests).toHaveLength(asked)
  })

  it("reads a window from its open even when one of its trades came first", async () => {
    const feed = fakeFeed()
    const { kalshi } = start(NOON + 5 * MINUTE, { openFeed: feed.open })
    await pass(SECOND)
    const [early] = kalshi.tradesBetween(FIRST, Date.now(), Date.now() + SECOND)
    const prints = early ? [early] : []
    feed.sink?.trades({ prints, completeFrom: {} })
    expect(feed.sink?.knownUntil(FIRST)).toBeNull()
    feed.sink?.trades({ prints: [], completeFrom: { [FIRST]: NOON } })
    expect(feed.sink?.knownUntil(FIRST)).toBe(early?.ts)
  })

  it("passes on that a price still stands", async () => {
    const feed = fakeFeed()
    const { events } = start(NOON + 5 * MINUTE, { openFeed: feed.open })
    await pass(SECOND)
    const quote = {
      ticker: FIRST,
      bid: 4_000,
      bidQty: 1,
      ask: null,
      askQty: 0,
      last: null,
    }
    for (let i = 0; i < 3; i++) {
      const ts = Date.now()
      feed.sink?.quotes([{ ...quote, ts }])
      expect(picture(events).quotes[FIRST]).toEqual({ ...quote, ts })
      await pass(SECOND)
    }
  })

  it("forgets every price when the clock is set back, and takes the next one", async () => {
    const feed = fakeFeed()
    const { events } = start(NOON + 5 * MINUTE, { openFeed: feed.open })
    await pass(SECOND)
    const quote = {
      ticker: FIRST,
      bid: 4_000,
      bidQty: 1,
      ask: null,
      askQty: 0,
      last: null,
    }
    feed.sink?.quotes([{ ...quote, ts: Date.now() }])
    feed.sink?.book({ ticker: FIRST, ts: Date.now(), bids: [], asks: [] })
    // The line is down, so nobody can say these prices again.
    feed.status = { ...feed.status, isLive: false }
    vi.setSystemTime(Date.now() - 5 * SECOND)
    await pass(SECOND)
    expect(picture(events).quotes).toEqual({})
    expect(picture(events).books).toEqual({})

    const ts = Date.now()
    feed.sink?.quotes([{ ...quote, ts }])
    expect(picture(events).quotes[FIRST]).toEqual({ ...quote, ts })
  })

  it("starts over when a price shows that the last ones had a date from the future", async () => {
    const feed = fakeFeed()
    const { events } = start(NOON + 5 * MINUTE, { openFeed: feed.open })
    await pass(SECOND)
    const quote = { bidQty: 1, ask: null, askQty: 0, last: null }
    const say = (bid: number, aheadMs = 0): void => {
      const provenTs = Date.now()
      const ts = provenTs + aheadMs
      for (const ticker of [FIRST, SECOND_WINDOW])
        feed.sink?.quotes([{ ...quote, ticker, ts, provenTs, bid }])
      feed.sink?.book({ ticker: FIRST, ts, bids: [], asks: [] })
    }
    say(4_000, 9 * MINUTE)
    const greetings = only(events, "hello").length
    for (const bid of [4_100, 4_200]) {
      await pass(SECOND)
      say(bid)
      const ts = Date.now()
      const { quotes, books, markets } = picture(events)
      expect(quotes[FIRST]).toMatchObject({ ts, bid })
      expect(quotes[SECOND_WINDOW]).toMatchObject({ ts, bid })
      expect(books[FIRST]).toMatchObject({ ts })
      expect(markets.length).toBeGreaterThan(0)
      // Whoever listens forgets the wrong dates too. A browser knows only one time of each price.
      expect(only(events, "hello")).toHaveLength(greetings + 1)
    }
  })

  it("ignores prices that are older than what it has", async () => {
    const feed = fakeFeed()
    const { events } = start(NOON + 5 * MINUTE, { openFeed: feed.open })
    await pass(SECOND)
    const ts = Date.now()
    const quote = { ticker: FIRST, bidQty: 1, ask: null, askQty: 0, last: null }
    const book = { ticker: FIRST, bids: [], asks: [] }
    feed.sink?.quotes([{ ...quote, ts, bid: 4_000 }])
    feed.sink?.quotes([{ ...quote, ts: ts - 1, bid: 3_000 }])
    feed.sink?.book({ ...book, ts })
    feed.sink?.book({ ...book, ts: ts - 1 })
    expect(picture(events).quotes[FIRST]).toMatchObject({ ts, bid: 4_000 })
    expect(only(events, "book")).toHaveLength(1)
  })

  it("ignores prices from after the close, which nobody can trade at", async () => {
    const close = NOON + 15 * MINUTE
    const feed = fakeFeed()
    const { events } = start(close - SECOND, { openFeed: feed.open })
    await pass(2 * SECOND)
    const quote = { ticker: FIRST, bidQty: 0, askQty: 0, last: null }
    feed.sink?.quotes([{ ...quote, ts: close, bid: null, ask: null }])
    feed.sink?.book({ ticker: FIRST, ts: close, bids: [], asks: [] })
    expect(picture(events).markets[0]?.ticker).toBe(FIRST)
    expect(picture(events).quotes[FIRST]?.ts).toBeLessThan(close)
    expect(only(events, "book")).toEqual([])

    // The list of contracts comes with prices, too. This hub only starts now.
    const late = start(close + SECOND)
    await pass(0)
    expect(picture(late.events).markets[0]?.ticker).toBe(FIRST)
    expect(Object.keys(picture(late.events).quotes)).not.toContain(FIRST)
  })

  it("centers the ladders on the official index", async () => {
    const feed = fakeFeed()
    const { events } = start(NOON + 5 * MINUTE, { openFeed: feed.open })
    await pass(SECOND)
    const lowest = () =>
      picture(events).markets.find(({ kind }) => kind === "above")?.floorStrike
    const before = lowest() ?? 0
    feed.sink?.index({ ts: Date.now(), value: 51_000, source: "official" })
    await pass(SECOND)
    expect(lowest()).toBe(before + 1_000)
  })
})

describe("with the exchanges", () => {
  it("estimates the index, unless there is an official one", async () => {
    const exchanges: { options: WatchOptions | null; isStopped: boolean } = {
      options: null,
      isStopped: false,
    }
    const watchExchanges = (options: WatchOptions) => {
      exchanges.options = options
      return { health: () => [], stop: () => void (exchanges.isStopped = true) }
    }
    const feed = fakeFeed()
    feed.status = { ...feed.status, clockGapMs: 0 }
    const { hub, events } = start(NOON + 5 * MINUTE, {
      openFeed: feed.open,
      watchExchanges,
    })
    const quote = (venue: string, middle: number): VenueQuote => ({
      venue,
      ts: Date.now(),
      seenTs: Date.now(),
      bid: middle - 1,
      ask: middle + 1,
      last: null,
    })
    for (let i = 0; i < 5; i++) {
      exchanges.options?.onQuote(quote("kraken", 50_000))
      exchanges.options?.onQuote(quote("bitstamp", 50_010))
      await pass(SECOND)
    }
    const ticks = only(events, "index").map(({ tick }) => tick)
    expect(ticks.length).toBeGreaterThanOrEqual(4)
    expect(ticks[0]).toMatchObject({ source: "estimate", value: 50_005 })

    for (let i = 0; i < 5; i++) {
      feed.sink?.index({ ts: Date.now(), value: 50_020, source: "official" })
      exchanges.options?.onQuote(quote("kraken", 50_000))
      await pass(SECOND)
    }
    const later = only(events, "index").slice(ticks.length)
    expect(later.map(({ tick }) => tick.source)).toEqual(
      Array<string>(5).fill("official")
    )
    hub.stop()
    expect(exchanges.isStopped).toBe(true)
  })

  /**
   * Both exchanges say their price every second, and the official index comes once
   * a second too, each reading `lagMs` old when it arrives.
   */
  async function withLateIndex(lagMs: number, seconds: number) {
    let options: WatchOptions | null = null
    const feed = fakeFeed()
    feed.status = { ...feed.status, clockGapMs: 0 }
    const { events } = start(NOON + 5 * MINUTE, {
      openFeed: feed.open,
      watchExchanges: (given) => {
        options = given
        return { health: () => [], stop: () => {} }
      },
    })
    for (let i = 0; i < seconds; i++) {
      const now = Date.now()
      for (const venue of ["kraken", "bitstamp"])
        (options as WatchOptions | null)?.onQuote({
          venue,
          ts: now,
          seenTs: now,
          bid: 50_004,
          ask: 50_006,
          last: null,
        })
      const ts = now - lagMs
      feed.sink?.index({ ts, provenTs: ts, value: 50_020, source: "official" })
      await pass(SECOND)
    }
    return only(events, "index").map(({ tick }) => tick)
  }

  it("estimates the index while the official one arrives too late for odds", async () => {
    const ticks = await withLateIndex(4 * SECOND, 8)
    const official = ticks.filter(({ source }) => source === "official")
    const ours = ticks.filter(({ source }) => source === "estimate")
    expect(official).toHaveLength(8)
    expect(ours.length).toBeGreaterThanOrEqual(7)
    expect(ours.at(-1)).toMatchObject({ venues: 2 })
    // The exchanges' price, moved towards what they were seen to be off the official one.
    expect(ours.at(-1)?.value).toBeGreaterThanOrEqual(50_005)
    expect(ours.at(-1)?.value).toBeLessThanOrEqual(50_020)
    // The newest one is good for odds, which no official reading here ever is.
    expect(quoteAge(ours.at(-1) ?? { ts: 0 }, Date.now())).toBeLessThanOrEqual(
      THRESHOLDS.maxIndexAgeMs
    )
  })

  it("leaves the estimate out while the official one is young enough", async () => {
    const ticks = await withLateIndex(500, 8)
    expect(ticks.map(({ source }) => source)).toEqual(
      Array<string>(8).fill("official")
    )
  })
})

describe("a hub for another coin", SLOW, () => {
  const ETHER = upDownOf("KXETH15M") ?? BITCOIN_15M
  const XRP = upDownOf("KXXRP15M") ?? BITCOIN_15M
  const indexHealth = (events: readonly LiveEvent[]) =>
    only(events, "health")
      .at(-1)
      ?.feeds.find(({ id }) => id === "index")

  it("lists that coin's windows and nothing of Bitcoin's", async () => {
    const kalshi = fakeKalshi({ price: 3_000, below: 1 })
    const { events } = start(NOON + 5 * MINUTE, { of: ETHER }, kalshi)
    await pass(10 * SECOND)
    const { markets, quotes } = picture(events)
    expect(markets.map(({ ticker }) => ticker)).toEqual([
      "KXETH15M-26DEC281215-15",
      "KXETH15M-26DEC281230-30",
    ])
    expect(markets[0]).toMatchObject({
      seriesTicker: "KXETH15M",
      kind: "updown",
      coin: "ETH",
      floorStrike: 2_999,
    })
    expect(Object.keys(quotes)).toEqual([
      "KXETH15M-26DEC281215-15",
      "KXETH15M-26DEC281230-30",
    ])
    // Two events to read instead of Bitcoin's four: no hourly ladder comes with this series.
    expect(kalshi.requests.filter(({ kind }) => kind === "event").length).toBe(
      2
    )
  })

  it("says which series it is about, and names its coin on every reading of the index", async () => {
    const say = (watch: WatchOptions | null, middle: number): void => {
      const now = Date.now()
      for (const venue of ["kraken", "bitstamp"])
        watch?.onQuote({
          venue,
          ts: now,
          seenTs: now,
          bid: middle - 0.5,
          ask: middle + 0.5,
          last: null,
        })
    }
    /** A hub with a live feed and both exchanges, and what it said about the index. */
    const open = (options: Partial<HubOptions>, price: number) => {
      const watched: { options: WatchOptions | null } = { options: null }
      const feed = fakeFeed()
      feed.status = { ...feed.status, clockGapMs: 0 }
      const { hub, events } = start(
        NOON + 5 * MINUTE,
        {
          ...options,
          openFeed: feed.open,
          watchExchanges: (asked) => {
            // Prices of the exchanges stand next to Kalshi's, so one clock dates both.
            expect(asked.now?.()).toBe(Date.now())
            watched.options = asked
            return { health: () => [], stop: () => undefined }
          },
        },
        fakeKalshi({ price, below: 1 })
      )
      return { hub, events, feed, watched }
    }

    const ether = open({ of: ETHER }, 3_000)
    expect(ether.hub.of).toBe(ETHER)
    // The exchanges' estimate first, then the official index.
    say(ether.watched.options, 3_000)
    await pass(2 * SECOND)
    const now = Date.now()
    ether.feed.sink?.index({
      ts: now,
      provenTs: now,
      value: 3_001,
      source: "official",
    })
    const readings = only(ether.events, "index")
    expect(readings.map(({ tick }) => tick.source)).toContain("estimate")
    expect(readings.map(({ tick }) => tick.source)).toContain("official")
    expect(new Set(readings.map(({ coin }) => coin))).toEqual(new Set(["ETH"]))
    // A late listener hears the same.
    const late = only(ether.hub.snapshot(), "index")
    expect(late.length).toBeGreaterThan(0)
    expect(new Set(late.map(({ coin }) => coin))).toEqual(new Set(["ETH"]))

    // Bitcoin's readings name no coin, as they always did.
    const bitcoin = open({}, 50_000)
    expect(bitcoin.hub.of).toBe(BITCOIN_15M)
    say(bitcoin.watched.options, 50_000)
    await pass(2 * SECOND)
    const then = Date.now()
    bitcoin.feed.sink?.index({
      ts: then,
      provenTs: then,
      value: 50_001,
      source: "official",
    })
    const plain = only(bitcoin.events, "index")
    expect(plain.length).toBeGreaterThan(1)
    for (const reading of plain) expect("coin" in reading).toBe(false)
  })

  it("names the coin whose index is missing", async () => {
    const { events } = start(NOON + 5 * MINUTE, { of: ETHER }, quietKalshi())
    await pass(SECOND)
    expect(indexHealth(events)?.note).toBe(
      "Without the official index, Ethereum's price is an estimate from Kraken and Bitstamp."
    )
    const bitcoin = start(NOON + 5 * MINUTE, {}, quietKalshi())
    await pass(SECOND)
    expect(indexHealth(bitcoin.events)?.note).toBe(
      "Without the official index, Bitcoin's price is an estimate from Kraken and Bitstamp."
    )
  })

  it("goes from one window of its coin to the next, and keeps the result", async () => {
    const kalshi = fakeKalshi({ price: 3_000, below: 1 })
    const { events } = start(NOON + 14 * MINUTE, { of: ETHER }, kalshi)
    await pass(MINUTE + 5 * SECOND)
    expect(picture(events).markets).toMatchObject([
      { ticker: "KXETH15M-26DEC281215-15", result: "yes", settledAt: 3_000 },
      { ticker: "KXETH15M-26DEC281230-30", floorStrike: 2_999 },
      { ticker: "KXETH15M-26DEC281245-45", status: "unopened" },
    ])
    await pass(10 * SECOND)
    expect(picture(events).markets[0]?.ticker).toBe("KXETH15M-26DEC281230-30")
  })

  it("watches the coin's own pair on the exchanges, and estimates in the decimals of its index", async () => {
    const watched: { options: WatchOptions | null } = { options: null }
    const feed = fakeFeed()
    feed.status = { ...feed.status, clockGapMs: 0 }
    const { events } = start(
      NOON + 5 * MINUTE,
      {
        of: XRP,
        openFeed: feed.open,
        watchExchanges: (options) => {
          watched.options = options
          return { health: () => [], stop: () => undefined }
        },
      },
      fakeKalshi({ price: 0.7514, below: 0.0004 })
    )
    const asked = (watched.options?.exchanges ?? []).map(
      ({ id, subscribe }) => `${id}: ${subscribe.join(" ")}`
    )
    expect(asked).toHaveLength(2)
    expect(asked[0]).toContain("XRP/USD")
    expect(asked[1]).toContain("order_book_xrpusd")
    expect(asked.join(" ")).not.toMatch(/BTC|btcusd/)

    const say = (venue: string, middle: number): void => {
      const now = Date.now()
      const [bid, ask] = [middle - 0.00005, middle + 0.00005]
      watched.options?.onQuote({
        venue,
        ts: now,
        seenTs: now,
        bid,
        ask,
        last: null,
      })
    }
    say("kraken", 0.75141)
    say("bitstamp", 0.75144)
    await pass(2 * SECOND)
    // Rounded to whole cents this would be 0.75, which is not a price of XRP's index.
    expect(only(events, "index").at(-1)?.tick).toMatchObject({
      source: "estimate",
      value: 0.75143,
    })
  })
})

it("puts its own estimates on the time of Kalshi's side when the clocks differ", async () => {
  const feed = fakeFeed()
  const { events } = start(NOON + 5 * MINUTE, {
    openFeed: (sink) => {
      const opened = feed.open(sink)
      const status = () => ({ ...opened.status(), clockGapMs: 5_000 })
      return {
        follow: (...call) => opened.follow(...call),
        status,
        stop: () => {
          opened.stop()
        },
      }
    },
    watchExchanges: (watch) => {
      for (const venue of ["kraken", "bitstamp"])
        watch.onQuote({
          venue,
          ts: Date.now(),
          seenTs: Date.now(),
          bid: 49_999,
          ask: 50_001,
          last: null,
        })
      return { health: () => [], stop: () => undefined }
    },
  })
  await pass(2 * SECOND)
  const ticks = only(events, "index").map(({ tick }) => tick)
  const provenTs = NOON + 5 * MINUTE
  expect(ticks).toMatchObject([
    { source: "estimate", ts: provenTs + 5_000, provenTs },
  ])
})

it("forgets its own estimates when the clock is set back, and waits until the clocks are compared", async () => {
  const feed = fakeFeed()
  const setGap = (clockGapMs: number | null): void => {
    feed.status = { ...feed.status, clockGapMs }
  }
  setGap(0)
  const watched: { options: WatchOptions | null } = { options: null }
  const { hub, events } = start(NOON + 5 * MINUTE, {
    openFeed: feed.open,
    watchExchanges: (options) => {
      watched.options = options
      return { health: () => [], stop: () => undefined }
    },
  })
  const say = (middle: number): void => {
    const now = Date.now()
    const [bid, ask] = [middle - 1, middle + 1]
    const quote = { ts: now, seenTs: now, bid, ask, last: null }
    for (const venue of ["kraken", "bitstamp"])
      watched.options?.onQuote({ venue, ...quote })
  }
  const last = () => only(events, "index").at(-1)?.tick
  say(50_000)
  await pass(2 * SECOND)
  expect(last()).toMatchObject({ source: "estimate", value: 50_000 })

  setGap(null)
  vi.setSystemTime(Date.now() - MINUTE)
  await pass(SECOND)
  expect(last()).toMatchObject({ value: 50_000, provenTs: 0 })
  expect(only(hub.snapshot(), "index")).toEqual([])
  const told = only(events, "index").length
  const provenTs = Date.now()
  say(51_000)
  await pass(2 * SECOND)
  expect(only(events, "index")).toHaveLength(told)

  setGap(MINUTE)
  await pass(2 * SECOND)
  const ts = provenTs + MINUTE
  expect(last()).toMatchObject({ value: 51_000, ts, provenTs })
})

it("takes its own estimates back when they were put on Kalshi's clock by a wrong date", async () => {
  const feed = fakeFeed()
  const setGap = (clockGapMs: number): void => {
    feed.status = { ...feed.status, clockGapMs }
  }
  const watched: { options: WatchOptions | null } = { options: null }
  const { hub, events } = start(NOON + 5 * MINUTE, {
    openFeed: feed.open,
    watchExchanges: (options) => {
      watched.options = options
      return { health: () => [], stop: () => undefined }
    },
  })
  const say = (middle: number): void => {
    const now = Date.now()
    const [bid, ask] = [middle - 1, middle + 1]
    const quote = { ts: now, seenTs: now, bid, ask, last: null }
    for (const venue of ["kraken", "bitstamp"])
      watched.options?.onQuote({ venue, ...quote })
  }
  setGap(9 * MINUTE)
  say(50_000)
  await pass(2 * SECOND)
  const wrong = only(events, "index").at(-1)?.tick
  expect(wrong?.ts).toBe((wrong?.provenTs ?? 0) + 9 * MINUTE)

  setGap(0)
  const told = only(events, "index").length
  say(51_000)
  await pass(2 * SECOND)
  const [takenBack, next] = only(events, "index")
    .slice(told)
    .map(({ tick }) => tick)
  // This tells whoever keeps readings to forget the estimates.
  expect(takenBack).toEqual({ ...wrong, provenTs: 0 })
  expect(next).toMatchObject({ source: "estimate", value: 51_000 })
  expect(next?.ts).toBeLessThanOrEqual(Date.now())
  const kept = only(hub.snapshot(), "index").map(({ tick }) => tick.value)
  expect(new Set(kept)).toEqual(new Set([51_000]))
})

it("takes back how old the last reading is, and tells newcomers so", () => {
  const feed = fakeFeed()
  const { hub, events } = start(NOON + 5 * MINUTE, { openFeed: feed.open })
  const tick = { ts: 1, value: 50_000, source: "official" } as const
  feed.sink?.index({ ...tick, provenTs: 7 })
  feed.sink?.index({ ...tick, provenTs: 7 })
  feed.sink?.index({ ...tick, provenTs: 0 })
  feed.sink?.index({ ...tick, provenTs: 0 })
  const told = only(events, "index").map((event) => event.tick.provenTs)
  expect(told).toEqual([7, 0])
  expect(only(hub.snapshot(), "index")).toEqual([
    { type: "index", tick: { ...tick, provenTs: 0 } },
  ])
})

it("gives a listener in the process every price of a book, and a browser the best ones", async () => {
  vi.setSystemTime(NOON + 5 * MINUTE)
  const feed = fakeFeed()
  const { rest } = fakeKalshi()
  const shared = shareHub(() => createHub({ rest, openFeed: feed.open }))
  const heard: LiveEvent[] = []
  const leave = shared.join((event) => heard.push(event))
  const { signal } = new AbortController()
  const join = (listener: Listener) => shared.join(listener)
  const browser = readStream(
    openStream({ join, lifetimeMs: 10 * MINUTE, signal })
  )
  await pass(SECOND)

  // Kalshi's books go to the edge: 49 prices below a bid of 49¢, 49 above an ask of 51¢.
  const side = (from: number, step: number) =>
    Array.from({ length: 49 }, (_, i) => ({
      price: from + i * step,
      qty: (i + 1) * 100,
    }))
  const full: Book = {
    ticker: FIRST,
    ts: Date.now(),
    bids: side(4_900, -100),
    asks: side(5_100, 100),
  }
  feed.sink?.book(full)
  await pass(SECOND)

  // The bot, the scheduled jobs and a recorder read the hub like this one.
  expect(only(heard, "book").at(-1)?.book).toBe(full)
  const late: LiveEvent[] = []
  shared.join((event) => late.push(event))()
  expect(only(late, "book").at(-1)?.book).toBe(full)

  const sent = only(browser.events, "book").at(-1)?.book
  expect(sent?.bids).toEqual(full.bids.slice(0, BOOK_LEVELS_SENT))
  expect(sent?.asks).toEqual(full.asks.slice(0, BOOK_LEVELS_SENT))
  // 26 + 27 + ... + 49 contracts wait at the 24 prices a browser is not sent.
  const rest24 = { levels: 24, qty: 90_000 }
  expect(sent?.rest).toEqual({ bids: rest24, asks: rest24 })
  expect(full).not.toHaveProperty("rest")

  leave()
  await browser.cancel()
  await pass(10 * SECOND)
  expect(vi.getTimerCount()).toBe(0)
})

it("serves two browsers from one hub", async () => {
  vi.setSystemTime(NOON + 14 * MINUTE)
  const kalshi = fakeKalshi()
  const shared = shareHub(() =>
    createHub({ rest: kalshi.rest, openFeed: null })
  )
  const browser = () => {
    const { signal } = new AbortController()
    const join = (listener: Listener) => shared.join(listener)
    return readStream(openStream({ join, lifetimeMs: 10 * MINUTE, signal }))
  }
  const first = browser()
  await pass(30 * SECOND)
  const alone = kalshi.requests.length
  const second = browser()
  await pass(300)
  expect(picture(second.events)).toEqual(picture(first.events))
  await pass(MINUTE)
  expect(picture(second.events)).toEqual(picture(first.events))
  // Twice the time, one more browser, and no more requests than for one.
  expect(kalshi.requests.length).toBeLessThan(alone * 3.5)
  await first.cancel()
  await second.cancel()
  await pass(10 * SECOND)
  expect(vi.getTimerCount()).toBe(0)
})
