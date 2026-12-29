import { BOOK_LEVELS_SENT } from "@ktrader/core"
import type { Book, LiveEvent, LiveEventOf, Print } from "@ktrader/core"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { Listener } from "./hub"
import { openStream } from "./stream"
import { readStream } from "./testing/read-stream"

const hello: LiveEventOf<"hello"> = {
  type: "hello",
  mode: "socket",
  now: 0,
  lifetimeMs: Number.MAX_SAFE_INTEGER,
}
const index = (value: number): LiveEvent => ({
  type: "index",
  tick: { ts: value, value, source: "official" },
})
const quote = (bid: number): LiveEvent => ({
  type: "quotes",
  quotes: [
    { ticker: "A", ts: 1, bid, bidQty: 1, ask: null, askQty: 0, last: null },
  ],
})
/** One event of about `kilobytes` KB. */
const big = (kilobytes: number): LiveEvent => ({
  type: "health",
  feeds: [
    {
      id: "a",
      label: "A",
      state: "live",
      lastTs: null,
      delayMs: null,
      note: "x".repeat(kilobytes * 1_024),
    },
  ],
})

/** A hub with nothing in it: says hello, then whatever the test says. */
function fakeHub() {
  const listeners = new Set<Listener>()
  return {
    listeners,
    join: (listener: Listener) => {
      listeners.add(listener)
      listener(hello)
      return () => void listeners.delete(listener)
    },
    say: (event: LiveEvent) => listeners.forEach((listen) => listen(event)),
  }
}

function open(lifetimeMs = 600_000, bookLevels?: number) {
  const hub = fakeHub()
  const browser = new AbortController()
  const stream = openStream({
    join: hub.join,
    lifetimeMs,
    signal: browser.signal,
    bookLevels,
  })
  return { hub, browser, stream }
}

/** A book as deep as Kalshi's: a price every cent on each side, 3 contracts at each. */
const deepBook = (levels: number): Book => ({
  ticker: "A",
  ts: 1,
  bids: Array.from({ length: levels }, (_, i) => ({
    price: 5_000 - i * 100,
    qty: 300,
  })),
  asks: Array.from({ length: levels }, (_, i) => ({
    price: 5_100 + i * 100,
    qty: 300,
  })),
})

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe("openStream", () => {
  it("says hello at once, with the time this connection has left", async () => {
    const { stream } = open(90_000)
    const { events, comments } = readStream(stream)
    await pass(0)
    expect(events).toEqual([{ ...hello, lifetimeMs: 90_000 }])
    expect(comments).toHaveLength(1)
  })

  it("sends four times a second, merged", async () => {
    const { hub, stream } = open()
    const { events } = readStream(stream)
    for (let i = 0; i < 100; i++) {
      hub.say(quote(i))
      hub.say(index(i))
      await pass(10)
    }
    expect(events.filter(({ type }) => type === "quotes")).toHaveLength(4)
    expect(events.filter(({ type }) => type === "index")).toHaveLength(100)
    expect(events.at(-1)).toEqual(quote(99))
  })

  it("sends prices with Kalshi's time only, because this server's clock means nothing to a browser", async () => {
    const { hub, stream } = open()
    const { events } = readStream(stream)
    const proven = quote(1)
    if (proven.type !== "quotes") throw new Error("not a price")
    const quotes = proven.quotes.map((one) => ({ ...one, provenTs: 7 }))
    hub.say({ ...proven, quotes })
    await pass(250)
    expect(events.at(-1)).toEqual(quote(1))
    // The hub's own prices stay as they are.
    expect(quotes[0]?.provenTs).toBe(7)

    const reading = index(1)
    if (reading.type !== "index") throw new Error("not a reading")
    hub.say({ ...reading, tick: { ...reading.tick, provenTs: 7 } })
    await pass(250)
    expect(events.at(-1)).toEqual(index(1))
  })

  it("sends a comment every 15 seconds", async () => {
    const reader = readStream(open().stream)
    await pass(60_000)
    expect(reader.comments).toHaveLength(1 + 4)
    expect(reader.state).toBe("open")
  })

  it("says goodbye with everything that was still waiting, then ends", async () => {
    const { hub, stream } = open(8_100)
    const reader = readStream(stream)
    await pass(8_050)
    hub.say(index(1))
    await pass(50)
    expect(reader.events.slice(-2)).toEqual([
      index(1),
      { type: "bye", reason: "lifetime" },
    ])
    expect(reader.state).toBe("ended")
    expect(hub.listeners.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it("stops at once when the browser goes away", async () => {
    const { hub, browser, stream } = open()
    const reader = readStream(stream)
    await pass(1_000)
    browser.abort()
    expect(hub.listeners.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    await pass(0)
    expect(reader.state).toBe("ended")
  })

  it("stops when only the body is cancelled", async () => {
    const { hub, browser, stream } = open()
    await readStream(stream).cancel()
    expect(hub.listeners.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    browser.abort()
  })

  it("does not start for a browser that has already gone", async () => {
    const hub = fakeHub()
    const reader = readStream(
      openStream({
        join: hub.join,
        lifetimeMs: 1_000,
        signal: AbortSignal.abort(),
      })
    )
    await pass(0)
    expect(reader.state).toBe("ended")
    expect(vi.getTimerCount()).toBe(0)
  })

  it("holds back while a slow reader catches up, and keeps what counts", async () => {
    const { hub, stream } = open()
    await pass(0)
    for (let second = 0; second < 14; second++) {
      hub.say(big(100))
      hub.say(index(second))
      await pass(1_000)
    }
    // Three times 100 KB fill the queue. The rest was merged into one event.
    const reader = readStream(stream)
    await pass(1_000)
    expect(reader.bytes).toBeLessThan(420 * 1_024)
    expect(reader.events.filter(({ type }) => type === "index")).toHaveLength(
      14
    )
    await pass(60_000)
    expect(reader.state).toBe("open")
  })

  it("breaks off a connection whose reader has stopped reading", async () => {
    const { hub, stream } = open()
    hub.say(big(300))
    await pass(500)
    await pass(14_000)
    expect(hub.listeners.size).toBe(1)
    await pass(1_000)
    expect(hub.listeners.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    const reader = readStream(stream)
    await pass(0)
    // Nothing that was queued is kept for it.
    expect(reader.bytes).toBe(0)
    expect(reader.state).toBe("broken")
  })

  it("is patient with a reader that is slow but goes on reading", async () => {
    const { hub, stream } = open()
    // The first picture of a busy market, read at 32 KB every three seconds.
    hub.say(big(700))
    await pass(250)
    const reader = stream.getReader()
    let bytes = 0
    const reading = setInterval(() => {
      void reader.read().then(
        ({ value }) => (bytes += value?.byteLength ?? 0),
        () => clearInterval(reading)
      )
    }, 3_000)
    await pass(45_000)
    expect(bytes).toBeGreaterThan(400 * 1_024)
    expect(hub.listeners.size).toBe(1)
    // Less than 256 KB is waiting after 48 seconds, which counts as having caught up.
    await pass(30_000)
    expect(hub.listeners.size).toBe(1)

    // This would take it a minute and a half.
    hub.say(big(1_000))
    await pass(59_000)
    expect(hub.listeners.size).toBe(1)
    await pass(2_000)
    expect(hub.listeners.size).toBe(0)
    clearInterval(reading)
  })

  it("starts over when the hub says hello again", async () => {
    const { hub, stream } = open()
    const { events } = readStream(stream)
    await pass(100)
    hub.say(index(1))
    hub.say({ ...hello, mode: "poll" })
    hub.say(index(2))
    await pass(250)
    expect(events.slice(1)).toEqual([
      { ...hello, mode: "poll", lifetimeMs: 600_000 - 100 },
      index(2),
    ])
  })

  it("passes on from when the trades are complete", async () => {
    const { hub, stream } = open()
    const { events } = readStream(stream)
    const prints: Print[] = []
    const partial = { type: "prints", prints, completeFrom: { A: 5 } } as const
    hub.say(partial)
    await pass(250)
    expect(events.at(-1)).toEqual(partial)
  })

  it("passes on when the trades were last read, even when there is no trade", async () => {
    const { hub, stream } = open()
    const { events } = readStream(stream)
    const read: LiveEvent = { type: "prints", prints: [], readAt: { A: 7 } }
    hub.say(read)
    await pass(250)
    expect(events.at(-1)).toEqual(read)
  })

  it("sends a browser the best 25 prices of each side of a book, and what the rest holds", async () => {
    const { hub, stream } = open()
    const { events } = readStream(stream)
    const full = deepBook(49)
    hub.say({ type: "book", book: full })
    await pass(250)
    expect(BOOK_LEVELS_SENT).toBe(25)
    expect(events.at(-1)).toEqual({
      type: "book",
      book: {
        ticker: "A",
        ts: 1,
        bids: full.bids.slice(0, 25),
        asks: full.asks.slice(0, 25),
        rest: {
          bids: { levels: 24, qty: 7_200 },
          asks: { levels: 24, qty: 7_200 },
        },
      },
    })
    // The hub's own book is untouched: the bot and the jobs read all of it.
    expect(full.bids).toHaveLength(49)
    expect(full).not.toHaveProperty("rest")
  })

  it("sends as many prices as the listener asks for", async () => {
    const { hub, stream } = open(600_000, Number.POSITIVE_INFINITY)
    const { events } = readStream(stream)
    const full = deepBook(49)
    hub.say({ type: "book", book: full })
    await pass(250)
    expect(events.at(-1)).toEqual({ type: "book", book: full })
  })

  it("keeps cutting books after the hub has said hello again", async () => {
    const { hub, stream } = open()
    const { events } = readStream(stream)
    hub.say({ ...hello, mode: "poll" })
    hub.say({ type: "book", book: deepBook(49) })
    await pass(250)
    const last = events.at(-1)
    expect(last?.type === "book" && last.book.bids).toHaveLength(25)
  })

  it("makes a busy, deep book cost a browser a fraction of what it did", async () => {
    const cost = async (bookLevels?: number): Promise<number> => {
      const { hub, stream } = open(600_000, bookLevels)
      const reader = readStream(stream)
      await pass(250)
      const before = reader.bytes
      // A minute of a book that changes more often than it is sent.
      for (let i = 0; i < 600; i++) {
        hub.say({ type: "book", book: { ...deepBook(140), ts: i } })
        await pass(100)
      }
      await reader.cancel()
      return reader.bytes - before
    }
    const [whole, cut] = [await cost(Number.POSITIVE_INFINITY), await cost()]
    // 240 books in a minute: about 1.7 MB with every price, about 0.3 MB with the best 25.
    expect(whole).toBeGreaterThan(1_500_000)
    expect(cut).toBeLessThan(400_000)
  })
})
