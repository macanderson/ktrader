import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { fakeSockets } from "./fake-socket"
import { openSocket, type SocketConstructor } from "./socket"

beforeEach(() => {
  vi.useFakeTimers()
  // No jitter: every wait is its full length.
  vi.spyOn(Math, "random").mockReturnValue(0)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function start(WebSocket?: SocketConstructor) {
  const sockets = fakeSockets()
  const heard: unknown[] = []
  const down: string[] = []
  const live = openSocket({
    url: "wss://example.test",
    subscribe: ['{"subscribe":1}', '{"subscribe":2}'],
    silenceMs: 5_000,
    WebSocket: WebSocket ?? sockets.WebSocket,
    onMessage: (message) => heard.push(message),
    onDown: (reason) => down.push(reason),
  })
  const latest = () => {
    const socket = sockets.made.at(-1)
    if (!socket) throw new Error("no socket yet")
    return socket
  }
  return { live, heard, down, made: sockets.made, latest }
}

describe("openSocket", () => {
  it("accepts the platform's own WebSocket", () => {
    const platform: SocketConstructor = globalThis.WebSocket
    expect(platform).toBeTypeOf("function")
  })

  it("subscribes when the connection opens, not before, and passes on JSON", () => {
    const { latest, heard } = start()
    expect(latest().sent).toEqual([])
    latest().emit("open")
    expect(latest().sent).toEqual([{ subscribe: 1 }, { subscribe: 2 }])
    latest().say({ price: 1 })
    latest().emit("message", { data: "not json" })
    latest().emit("message", { data: new ArrayBuffer(2) })
    expect(heard).toEqual([{ price: 1 }])
  })

  it("waits twice as long after every failure, up to 30 seconds", () => {
    const { made, latest } = start()
    for (const wait of [1, 2, 4, 8, 16, 30, 30]) {
      const count = made.length
      latest().emit("error")
      latest().emit("close")
      vi.advanceTimersByTime(wait * 1_000 - 1)
      expect(made).toHaveLength(count)
      vi.advanceTimersByTime(1)
      expect(made).toHaveLength(count + 1)
    }
  })

  it("starts over with a short wait after a connection that lasted", () => {
    const { made, latest } = start()
    /** Closes a connection after this many seconds of messages. Returns the seconds until the next one. */
    const waitAfter = (seconds: number) => {
      for (let i = 0; i < seconds; i++) {
        latest().say({})
        vi.advanceTimersByTime(1_000)
      }
      const count = made.length
      latest().emit("close")
      const closedAt = Date.now()
      while (made.length === count) vi.advanceTimersByTime(500)
      return (Date.now() - closedAt) / 1_000
    }
    expect([waitAfter(0), waitAfter(5), waitAfter(0)]).toEqual([1, 2, 4])
    expect(waitAfter(30)).toBe(8)
    expect(waitAfter(31)).toBe(1)
    expect(waitAfter(0)).toBe(2)
  })

  it("replaces a connection that went silent and stops listening to it", () => {
    const { made, heard, down, latest } = start()
    const first = latest()
    first.emit("open")
    first.say({ n: 1 })
    vi.advanceTimersByTime(5_000)
    expect(first.closed).toBe(false)
    vi.advanceTimersByTime(1_000)
    expect(first.closed).toBe(true)
    expect(down).toEqual(["The connection went silent."])
    vi.advanceTimersByTime(1_000)
    expect(made).toHaveLength(2)
    first.say({ n: 2 })
    first.emit("close")
    expect(heard).toEqual([{ n: 1 }])
    expect(down).toHaveLength(1)
  })

  it("gives a new connection ten seconds to answer", () => {
    const { down } = start()
    vi.advanceTimersByTime(10_000)
    expect(down).toEqual([])
    vi.advanceTimersByTime(1_000)
    expect(down).toEqual(["No answer."])
  })

  it("keeps trying when a socket cannot even be created", () => {
    let attempts = 0
    const { down } = start(
      class {
        constructor() {
          attempts++
          throw new Error("blocked")
        }
        addEventListener() {}
        send() {}
        close() {}
      }
    )
    expect(down).toEqual(["The connection could not be opened."])
    vi.advanceTimersByTime(3_000)
    expect(attempts).toBe(3)
  })

  it("stays away when it is stopped while waiting to return", () => {
    const { live, made, latest } = start()
    latest().emit("close")
    live.stop()
    vi.advanceTimersByTime(600_000)
    expect(made).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it("restarts on request and never returns after stop", () => {
    const { live, made, down, latest } = start()
    latest().emit("open")
    live.restart("Asked to.")
    expect(down).toEqual(["Asked to."])
    live.restart("Asked again while already waiting.")
    expect(down).toHaveLength(1)
    vi.advanceTimersByTime(1_000)
    expect(made).toHaveLength(2)
    live.stop()
    expect(latest().closed).toBe(true)
    vi.advanceTimersByTime(600_000)
    expect(made).toHaveLength(2)
    expect(vi.getTimerCount()).toBe(0)
  })
})
