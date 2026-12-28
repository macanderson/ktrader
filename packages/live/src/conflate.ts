/**
 * Merges events between two sends, so a busy market costs a phone the same as a
 * quiet one. Prices, books and health keep only the latest value. Trades and
 * index readings are never dropped: totals and the settlement average need each one.
 */
import type {
  Book,
  FeedHealth,
  LiveEvent,
  MarketSpec,
  Print,
  Quote,
} from "@ktrader/core"
import type { CompleteFrom } from "@ktrader/core/live/trades"

import type { PrintsEvent } from "./tape"

export interface Conflator {
  push(event: LiveEvent): void
  /** Everything since the last call, markets first so later events can refer to them. */
  drain(): LiveEvent[]
}

export function createConflator(): Conflator {
  let first: LiveEvent[] = []
  let last: LiveEvent[] = []
  let index: LiveEvent[] = []
  let markets: MarketSpec[] | null = null
  let health: FeedHealth[] | null = null
  let prints: Print[] = []
  let completeFrom: CompleteFrom = {}
  const quotes = new Map<string, Quote>()
  const books = new Map<string, Book>()

  return {
    push(event) {
      switch (event.type) {
        case "hello":
          first.push(event)
          break
        case "markets":
          markets = event.markets
          break
        case "quotes":
          for (const quote of event.quotes) quotes.set(quote.ticker, quote)
          break
        case "book":
          books.set(event.book.ticker, event.book)
          break
        case "prints": {
          const batch: PrintsEvent = event
          prints.push(...batch.prints)
          completeFrom = { ...completeFrom, ...batch.completeFrom }
          break
        }
        case "index":
          index.push(event)
          break
        case "health":
          health = event.feeds
          break
        case "bye":
          last.push(event)
          break
      }
    },
    drain() {
      const out = first
      if (markets) out.push({ type: "markets", markets })
      out.push(...index)
      if (quotes.size > 0)
        out.push({ type: "quotes", quotes: [...quotes.values()] })
      for (const book of books.values()) out.push({ type: "book", book })
      const hasNews = Object.keys(completeFrom).length > 0
      if (prints.length > 0 || hasNews) {
        const batch: PrintsEvent = { type: "prints", prints }
        if (hasNews) batch.completeFrom = completeFrom
        out.push(batch)
      }
      if (health) out.push({ type: "health", feeds: health })
      out.push(...last)

      first = []
      last = []
      index = []
      markets = null
      health = null
      prints = []
      completeFrom = {}
      quotes.clear()
      books.clear()
      return out
    },
  }
}
