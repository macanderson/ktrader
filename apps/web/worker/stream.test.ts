import type { LiveEvent } from "@ktrader/core"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { fakeEventSources } from "./fake-event-source"
import { createStream, SILENCE_MS } from "./stream"

const SECOND = 1_000
const hello: LiveEvent = {
  type: "hello",
  mode: "socket",
  now: 0,
  lifetimeMs: 790_000,
}
const bye: LiveEvent = { type: "bye", reason: "time limit" }
const quotes: LiveEvent = { type: "quotes", quotes: [] }

function setup() {
  const { EventSource, made } = fakeEventSources()
  const heard: LiveEvent[] = []
  const stream = createStream({
    url: "https://app.test/api/stream",
    onEvent: (event) => heard.push(event),
    EventSource,
  })
  const latest = () => {
    const source = made.at(-1)
    if (!source) throw new Error("nothing has connected yet")
    return source
  }
  return { stream, made, heard, latest }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe("the connection to the server", () => {
  it("passes events on and has nothing to complain about once the server said hello", () => {
    const { stream, heard, latest } = setup()
    stream.open()
    expect(stream.trouble()).toMatchObject({ state: "connecting", note: null })
    latest().say(hello)
    latest().say(quotes)
    expect(heard).toEqual([hello, quotes])
    expect(stream.trouble()).toBeNull()
  })

  it("opens one connection however often it is asked to", () => {
    const { stream, made } = setup()
    stream.open()
    stream.open()
    expect(made).toHaveLength(1)
  })

  it("waits 1, 2, 5 and then 15 seconds between failed tries", () => {
    const { stream, made, latest } = setup()
    stream.open()
    const waits: number[] = []
    for (let i = 0; i < 6; i++) {
      latest().emit("error")
      const before = made.length
      let waited = 0
      while (made.length === before) {
        vi.advanceTimersByTime(500)
        waited += 500
      }
      waits.push(waited)
    }
    expect(waits).toEqual([1_000, 2_000, 5_000, 15_000, 15_000, 15_000])
    expect(stream.trouble()).toMatchObject({
      state: "down",
      note: "The connection to the server broke. Trying again.",
    })
  })

  it("waits longer each time when connections take long to fail", () => {
    const { stream, made, latest } = setup()
    stream.open()
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(12 * SECOND)
      latest().emit("error")
      vi.advanceTimersByTime(5 * SECOND)
    }
    // After the third failure the wait is 5 seconds, so the fourth connection has only just started.
    expect(made).toHaveLength(4)
    latest().emit("error")
    vi.advanceTimersByTime(14 * SECOND)
    expect(made).toHaveLength(4)
  })

  it("tries again after one second when the broken connection had worked", () => {
    const { stream, made, latest } = setup()
    stream.open()
    for (let i = 0; i < 4; i++) {
      latest().emit("error")
      vi.advanceTimersByTime(15 * SECOND)
    }
    latest().say(hello)
    vi.advanceTimersByTime(20 * SECOND)
    const before = made.length
    latest().emit("error")
    vi.advanceTimersByTime(SECOND)
    expect(made).toHaveLength(before + 1)
  })

  it("goes straight to the next connection when the server says bye", () => {
    const { stream, made, heard, latest } = setup()
    stream.open()
    latest().say(hello)
    vi.advanceTimersByTime(30 * SECOND)
    latest().say(quotes)
    latest().say(bye)
    expect(made).toHaveLength(2)
    expect(made[0]?.closed).toBe(true)
    expect(heard.at(-1)).toEqual(bye)
    expect(stream.trouble()).toMatchObject({ state: "connecting", note: null })
  })

  it("does not race with a server that says bye right after hello", () => {
    const { stream, made, latest } = setup()
    stream.open()
    for (let i = 0; i < 3; i++) {
      latest().say(hello)
      latest().say(bye)
      vi.advanceTimersByTime(900)
    }
    expect(made.length).toBeLessThanOrEqual(3)
  })

  it("replaces a connection that has gone silent, and not one that still talks", () => {
    const { stream, made, latest } = setup()
    stream.open()
    latest().say(hello)
    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(SILENCE_MS - SECOND)
      latest().say(quotes)
    }
    expect(made).toHaveLength(1)
    vi.advanceTimersByTime(SILENCE_MS + 2 * SECOND)
    expect(made[0]?.closed).toBe(true)
    expect(stream.trouble()?.note).toBe("The server went silent. Trying again.")
    vi.advanceTimersByTime(SECOND)
    expect(made).toHaveLength(2)
  })

  it("replaces a connection that never says anything at all", () => {
    const { stream, made } = setup()
    stream.open()
    vi.advanceTimersByTime(SILENCE_MS + 3 * SECOND)
    expect(made).toHaveLength(2)
  })

  it("notices right after the device wakes up that the connection is old", () => {
    const { stream, made, latest } = setup()
    stream.open()
    latest().say(hello)
    // Asleep for an hour: the clock moves, timers do not.
    vi.setSystemTime(Date.now() + 3_600_000)
    vi.advanceTimersByTime(3 * SECOND)
    expect(made).toHaveLength(2)
  })

  it("ignores whatever a replaced connection still says", () => {
    const { stream, made, heard, latest } = setup()
    stream.open()
    latest().say(hello)
    vi.advanceTimersByTime(20 * SECOND)
    latest().say(bye)
    made[0]?.say(quotes)
    made[0]?.emit("error")
    expect(heard).toEqual([hello, bye])
    vi.advanceTimersByTime(5 * SECOND)
    expect(made).toHaveLength(2)
  })

  it("starts over when it cannot read what it was sent", () => {
    const { stream, made, heard, latest } = setup()
    stream.open()
    latest().say(hello)
    latest().emit("quotes", '{"type":"quo')
    expect(heard).toEqual([hello])
    vi.advanceTimersByTime(SECOND)
    expect(made).toHaveLength(2)
  })

  it("stays closed until it is opened again", () => {
    const { stream, made, latest } = setup()
    stream.open()
    latest().emit("error")
    stream.close()
    vi.advanceTimersByTime(120 * SECOND)
    expect(made).toHaveLength(1)
    stream.open()
    expect(made).toHaveLength(2)
  })
})

describe("a connection that breaks", () => {
  function watched() {
    const { EventSource, made } = fakeEventSources()
    const onBroken = vi.fn<() => void>()
    const stream = createStream({
      url: "https://app.test/api/stream",
      onEvent: () => undefined,
      onBroken,
      EventSource,
    })
    return { stream, made, onBroken }
  }

  it("is reported every time, so that somebody can ask the server why", () => {
    const { stream, made, onBroken } = watched()
    stream.open()
    expect(onBroken).not.toHaveBeenCalled()
    made.at(-1)?.emit("error")
    expect(onBroken).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(SECOND)
    expect(made).toHaveLength(2)
    made.at(-1)?.emit("error")
    expect(onBroken).toHaveBeenCalledTimes(2)
  })

  it("is not reported for a connection that was replaced already, or after closing", () => {
    const { stream, made, onBroken } = watched()
    stream.open()
    made.at(-1)?.emit("error")
    vi.advanceTimersByTime(SECOND)
    made[0]?.emit("error")
    expect(onBroken).toHaveBeenCalledTimes(1)
    stream.close()
    made.at(-1)?.emit("error")
    expect(onBroken).toHaveBeenCalledTimes(1)
  })

  it("is not reported when the server only says bye or goes silent", () => {
    const { stream, made, onBroken } = watched()
    stream.open()
    made.at(-1)?.say(hello)
    vi.advanceTimersByTime(20 * SECOND)
    made.at(-1)?.say(bye)
    vi.advanceTimersByTime(SILENCE_MS + 2 * SECOND)
    expect(made.length).toBeGreaterThan(2)
    expect(onBroken).not.toHaveBeenCalled()
  })
})
