/** `LiveEvent`s as server-sent events: `event:` is the type, `data:` the whole object on one line. */
import type { LiveEvent } from "@ktrader/core"

export const STREAM_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  // A frontend passes the stream on through a cache, which "no-cache" alone would let keep it.
  "Cache-Control": "no-store, no-cache, no-transform",
  // Asks proxies not to hold events back.
  "X-Accel-Buffering": "no",
} as const

/**
 * Sent once at the start. Safari shows nothing until about 1 KB has arrived, so
 * the comment line pushes the first real event through. `retry` is how long the
 * browser waits before it reconnects.
 */
export const STREAM_PREAMBLE = `:${" ".repeat(1024)}\nretry: 1000\n\n`

export function encodeEvent(event: LiveEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`
}

/** A comment line. It keeps proxies from closing a quiet stream and tells the browser the server is alive. */
export function heartbeat(now: number): string {
  return `: ${now}\n\n`
}
