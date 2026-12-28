/**
 * The connection to our own server: live events from /api/stream.
 *
 * The browser's own reconnecting is not enough. It gives up for good when the
 * server answers with an error, and it never notices a connection that died
 * without closing. So this opens every connection itself, watches it and
 * replaces it.
 */
import type { FeedHealth, LiveEvent, LiveEventType } from "@ktrader/core"

/** The part of an EventSource used here. The browser's own fits, and so does a test's. */
export interface EventSourceLike {
  addEventListener(
    type: string,
    listener: (event: { data?: unknown }) => void
  ): void
  close(): void
}

export type EventSourceConstructor = new (url: string) => EventSourceLike

export interface StreamOptions {
  url: string
  onEvent(event: LiveEvent): void
  /**
   * Called when a connection breaks or cannot be made. The browser does not
   * say why, so whoever needs to know has to ask the server.
   */
  onBroken?(): void
  /** The browser's own unless given. */
  EventSource?: EventSourceConstructor
}

export interface Stream {
  /** Connects. Does nothing when it is already connected or trying. */
  open(): void
  close(): void
  /** What is wrong with the connection. Null while it works: the events then speak for themselves. */
  trouble(): FeedHealth | null
}

/** Pauses between tries, longer each time. After a connection that worked for a while they start again at the front. */
const WAITS_MS = [1_000, 2_000, 5_000, 15_000]
const LASTED_MS = 10_000
/** The server says something every few seconds. After this long without a word the connection is dead, whatever the browser thinks. */
export const SILENCE_MS = 40_000
/** Long before that, what the server said about its sources is no longer news. */
const QUIET_MS = 15_000
const CHECK_EVERY_MS = 1_000

/** Listed as an object so that a new kind of event cannot be forgotten here. */
const EVENTS: Record<LiveEventType, true> = {
  hello: true,
  markets: true,
  quotes: true,
  book: true,
  prints: true,
  index: true,
  health: true,
  bye: true,
}

export function createStream({
  url,
  onEvent,
  onBroken,
  EventSource = globalThis.EventSource,
}: StreamOptions): Stream {
  let source: EventSourceLike | null = null
  let retry: ReturnType<typeof setTimeout> | undefined
  let watchdog: ReturnType<typeof setInterval> | undefined
  let openedAt = 0
  let heardAt: number | null = null
  /** When the server said hello on this connection. */
  let liveSince: number | null = null
  let failures = 0
  let problem: string | null = null

  function connect(): void {
    openedAt = Date.now()
    const current = new EventSource(url)
    source = current
    // A connection that was given up on can still deliver, so each listener checks first.
    for (const type of Object.keys(EVENTS))
      current.addEventListener(type, ({ data }) => {
        if (source === current) receive(data)
      })
    current.addEventListener("error", () => {
      if (source !== current) return
      lost("The connection to the server broke.")
      onBroken?.()
    })
  }

  function receive(data: unknown): void {
    const event = parse(data)
    if (!event) return lost("The server sent something unreadable.")
    heardAt = Date.now()
    if (event.type === "hello") {
      liveSince = heardAt
      problem = null
    }
    onEvent(event)
    if (event.type !== "bye") return
    // The server ends every connection after a while. That is no failure, so the next one starts at once.
    if (!lasted()) return lost("The server hung up.")
    failures = 0
    drop()
    connect()
  }

  const lasted = (): boolean =>
    liveSince !== null && Date.now() - liveSince >= LASTED_MS

  function drop(): void {
    source?.close()
    source = null
    liveSince = null
  }

  function lost(reason: string): void {
    if (lasted()) failures = 0
    drop()
    const wait = WAITS_MS[Math.min(failures, WAITS_MS.length - 1)]
    failures++
    problem = reason
    clearTimeout(retry)
    retry = setTimeout(connect, wait)
  }

  return {
    open() {
      if (watchdog !== undefined) return
      // The clock on the wall, not a timer: a laptop that slept notices as soon as it wakes.
      watchdog = setInterval(() => {
        const since = Math.max(openedAt, heardAt ?? 0)
        if (source && Date.now() - since > SILENCE_MS)
          lost("The server went silent.")
      }, CHECK_EVERY_MS)
      connect()
    },
    close() {
      clearInterval(watchdog)
      clearTimeout(retry)
      watchdog = undefined
      failures = 0
      problem = null
      drop()
    },
    trouble() {
      const isLive = liveSince !== null
      if (isLive && Date.now() - (heardAt ?? 0) <= QUIET_MS) return null
      return {
        id: "stream",
        label: "Server",
        state: isLive ? "delayed" : failures > 1 ? "down" : "connecting",
        lastTs: heardAt,
        delayMs: null,
        note: isLive
          ? "The server has gone quiet."
          : problem && `${problem} Trying again.`,
      }
    },
  }
}

function parse(data: unknown): LiveEvent | null {
  if (typeof data !== "string") return null
  try {
    return JSON.parse(data) as LiveEvent
  } catch {
    return null
  }
}
