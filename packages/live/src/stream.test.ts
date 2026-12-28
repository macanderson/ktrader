import type { LiveEvent, LiveEventOf, Print } from "@ktrader/core"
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

function open(lifetimeMs = 600_000) {
  const hub = fakeHub()
  const browser = new AbortController()
  const stream = openStream({
    join: hub.join,
    lifetimeMs,
    signal: browser.signal,
  })
  return { hub, browser, stream }
}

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
})
