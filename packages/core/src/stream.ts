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
  /** Stable id: "kalshi", "index", "kraken", ... */
  id: string
  label: string
  state: FeedState
  /** Epoch ms of the last message. */
  lastTs: number | null
  /** Typical delay between the source's own timestamp and ours, in ms. */
  delayMs: number | null
  /** When the last message came that says how late it is. `delayMs` stays as it was after that. Left out while none has. */
  delayTs?: number
  /**
   * How far the source's clock is ahead of this computer's, at least. Below zero
   * when it is behind, 0 when the two may agree. Left out while nobody can tell.
   */
  clockGapMs?: number
  /** One plain sentence when something is wrong. */
  note: string | null
}

/**
 * How many of the best prices of each side of a book a browser is sent. A book
 * that had more says so in `rest`. The bot and the scheduled jobs get every price.
 */
export const BOOK_LEVELS_SENT = 25

/** By contract: trades from before this moment can be missing. Contracts that are not in it stay as they were. */
export type CompleteFrom = Readonly<Record<string, number>>

/**
 * By contract: when its trades were last read. Only a sender that has to ask
 * for trades says this, and it says it after every answer. When it stops, the
 * trades since then are not known. A sender that hears of every trade at once
 * leaves it out.
 */
export type TradesReadAt = Readonly<Record<string, number>>

export type LiveEvent =
  /** First event of every connection. Everything received earlier is stale: drop it and wait for snapshots. */
  | { type: "hello"; mode: FeedMode; now: number; lifetimeMs: number }
  /** Every market being followed. Replaces the previous list. */
  | { type: "markets"; markets: MarketSpec[] }
  /** Latest best prices, at most a few times a second per market. */
  | { type: "quotes"; quotes: Quote[] }
  /** The depth of one market. Replaces the previous book. A browser gets the best prices only: see `BOOK_LEVELS_SENT`. */
  | { type: "book"; book: Book }
  /** New trades, oldest first. A print id never repeats within a connection. */
  | {
      type: "prints"
      prints: Print[]
      /** Since when no trade is missing. Left out when nothing about that has changed. */
      completeFrom?: CompleteFrom
      readAt?: TradesReadAt
    }
  /**
   * One reading of a coin's index. `coin` is the coin's symbol: "ETH". Left out it
   * is Bitcoin's. An engine takes the readings of its own coin and drops the rest.
   */
  | { type: "index"; tick: IndexTick; coin?: string }
  | { type: "health"; feeds: FeedHealth[] }
  /** Last event before the server closes the connection on purpose. */
  | { type: "bye"; reason: string }

export type LiveEventType = LiveEvent["type"]
export type LiveEventOf<T extends LiveEventType> = Extract<
  LiveEvent,
  { type: T }
>
