/**
 * One browser's connection. The hub's events are merged and sent four times a
 * second, so a busy market costs a phone the same as a quiet one. Books are cut
 * to their best prices on the way. The hub itself keeps all of them, for the
 * bot and the scheduled jobs.
 */
import { BOOK_LEVELS_SENT } from "@ktrader/core"
import type { LiveEvent } from "@ktrader/core"

import { systemClock } from "./clock"
import type { Clock } from "./clock"
import { createConflator } from "./conflate"
import type { Listener } from "./hub"
import { encodeEvent, heartbeat, STREAM_PREAMBLE } from "./sse"

const SEND_EVERY = 250
const HEARTBEAT_EVERY = 15_000
/** What may wait for a slow reader before we stop adding to it. */
const QUEUE_BYTES = 256 * 1024
/** Everything is written in pieces, or one long event would hide that a slow reader is still reading. */
const PIECE_BYTES = 32 * 1024
/** Whoever reads nothing for this long has gone, even when the connection still looks open. */
const STALLED_AFTER = 15_000
/** Whoever has not caught up after this long never will: more arrives than gets through. */
const TOO_SLOW_AFTER = 60_000

/**
 * A browser sets its own clock by the times that it receives, so it gets one kind
 * of time only. `provenTs` is by this server's clock and would mean nothing there.
 */
function byKalshisClock<T extends { provenTs?: number }>(dated: T): T {
  const sent = { ...dated }
  delete sent.provenTs
  return sent
}

export interface StreamOptions {
  /** Tells the listener how things stand, then everything that happens. Returns the way out. */
  join: (listener: Listener) => () => void
  /** After this long the stream says goodbye and ends. The browser then connects again. */
  lifetimeMs: number
  /** Aborted when the browser goes away. */
  signal: AbortSignal
  /**
   * The most prices of each side of a book to send. A browser's share unless
   * given: a page shows the best few, and a full book four times a second is
   * most of what a connection costs.
   */
  bookLevels?: number
  clock?: Clock
}

export function openStream({
  join,
  lifetimeMs,
  signal,
  bookLevels = BOOK_LEVELS_SENT,
  clock = systemClock,
}: StreamOptions): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  let pending = createConflator({ bookLevels })
  const endsAt = clock.now() + lifetimeMs
  const cleanup: (() => void)[] = []
  /** While more waits than should: since when, how much, and when that last became less. */
  let behind: { since: number; room: number; readTs: number } | null = null

  /** Safe to call twice: a browser that leaves both aborts the request and cancels the stream. */
  function stop(): void {
    for (const undo of cleanup.splice(0)) undo()
  }

  function start(controller: ReadableStreamDefaultController<Uint8Array>) {
    function write(text: string): void {
      const bytes = encoder.encode(text)
      for (let at = 0; at < bytes.length; at += PIECE_BYTES)
        controller.enqueue(bytes.subarray(at, at + PIECE_BYTES))
    }

    function send(): void {
      const now = clock.now()
      const room = controller.desiredSize ?? 0
      if (room > 0) {
        behind = null
        for (const event of pending.drain()) write(encodeEvent(event))
        return
      }
      behind ??= { since: now, room, readTs: now }
      if (room > behind.room) behind.readTs = now
      behind.room = room
      const isReading = now - behind.readTs < STALLED_AFTER
      if (isReading && now - behind.since < TOO_SLOW_AFTER) return
      stop()
      // Unlike closing, this also drops what is still waiting to be read.
      controller.error(new Error("The browser stopped reading the stream."))
    }

    function receive(event: LiveEvent): void {
      if (event.type === "quotes") {
        const quotes = event.quotes.map(byKalshisClock)
        return pending.push({ ...event, quotes })
      }
      if (event.type === "index")
        return pending.push({ ...event, tick: byKalshisClock(event.tick) })
      if (event.type !== "hello") return pending.push(event)
      // A new start: whatever was still waiting is out of date.
      pending = createConflator({ bookLevels })
      // Only this connection knows when it will end.
      const lifetimeMs = Math.max(endsAt - clock.now(), 0)
      pending.push({ ...event, lifetimeMs })
    }

    if (signal.aborted) return controller.close()
    write(STREAM_PREAMBLE)
    cleanup.push(
      join(receive),
      clock.every(SEND_EVERY, send),
      clock.every(HEARTBEAT_EVERY, () => write(heartbeat(clock.now()))),
      clock.after(lifetimeMs, () => {
        stop()
        pending.push({ type: "bye", reason: "lifetime" })
        for (const event of pending.drain()) write(encodeEvent(event))
        controller.close()
      })
    )
    const leave = (): void => {
      stop()
      controller.close()
    }
    signal.addEventListener("abort", leave, { once: true })
    cleanup.push(() => signal.removeEventListener("abort", leave))
    send()
  }

  return new ReadableStream<Uint8Array>(
    { start, cancel: stop },
    new ByteLengthQueuingStrategy({ highWaterMark: QUEUE_BYTES })
  )
}
