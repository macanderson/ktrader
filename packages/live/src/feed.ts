/** What the hub asks of Kalshi's live feed, and what it gives in return. */
import type { Book, IndexTick, MarketSpec, Quote } from "@ktrader/core"
import type { SocketStatus } from "@ktrader/kalshi/socket"

import type { TradeHistory } from "./tape"

/** Where a source puts what it receives. */
export interface Sink {
  quotes(quotes: readonly Quote[]): void
  book(book: Book): void
  trades(history: TradeHistory): void
  /** Up to when a contract's trades are known. Null: read them from its open. */
  knownUntil(ticker: string): number | null
  index(tick: IndexTick): void
  /** Something was announced about a contract, ours or not. */
  change(ticker: string, change: Partial<MarketSpec>): void
  /** Announcements may have been missed, so the contracts have to be read again. */
  reread(): void
}

export interface Feed {
  /** The contracts to receive. Called about once a second. */
  follow(markets: readonly MarketSpec[], now: number): void
  status(): SocketStatus
  /** The whole order book of a contract at this moment. Null while it is not known exactly. Left out by a feed that has none. */
  book?(ticker: string): Book | null
  stop(): void
}

export type OpenFeed = (sink: Sink) => Feed
