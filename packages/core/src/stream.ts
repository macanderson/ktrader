/**
 * The live stream: what the server sends to the browser and what the bot
 * consumes in-process. Both read the same events, so a chart, a signal and an
 * order can never be looking at different data.
 *
 * Over HTTP each event is one server-sent event: `event:` is the `type`, `data:`
 * is the whole object as JSON on a single line.
 */
import type { Book, IndexTick, MarketSpec, Print, Quote } from "./market"

/** `socket`: Kalshi's live feed, needs an API key. `poll`: public endpoints read every few seconds, needs nothing. */
export type FeedMode = "socket" | "poll"

export type FeedState = "connecting" | "live" | "delayed" | "down"

export interface FeedHealth {
  /** Stable id: "kalshi", "index", "coinbase", ... */
  id: string
  label: string
  state: FeedState
  /** Epoch ms of the last message. */
  lastTs: number | null
  /** Typical delay between the source's own timestamp and ours, in ms. */
  delayMs: number | null
  /** One plain sentence when something is wrong. */
  note: string | null
}

export type LiveEvent =
  /** First event of every connection. Everything received earlier is stale: drop it and wait for snapshots. */
  | { type: "hello"; mode: FeedMode; now: number; lifetimeMs: number }
  /** Every market being followed. Replaces the previous list. */
  | { type: "markets"; markets: MarketSpec[] }
  /** Latest best prices, at most a few times a second per market. */
  | { type: "quotes"; quotes: Quote[] }
  /** Full depth of one market. Replaces the previous book. */
  | { type: "book"; book: Book }
  /** New trades, oldest first. A print id never repeats within a connection. */
  | { type: "prints"; prints: Print[] }
  | { type: "index"; tick: IndexTick }
  | { type: "health"; feeds: FeedHealth[] }
  /** Last event before the server closes the connection on purpose. */
  | { type: "bye"; reason: string }

export type LiveEventType = LiveEvent["type"]
export type LiveEventOf<T extends LiveEventType> = Extract<
  LiveEvent,
  { type: T }
>
