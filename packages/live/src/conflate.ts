/**
 * Merges events between two sends, so a busy market costs a phone the same as a
 * quiet one. Prices, books and health keep only the latest value. Trades and
 * index readings are never dropped: totals and the settlement average need each one.
 */
import type {
  Book,
  CompleteFrom,
  FeedHealth,
  LiveEvent,
  LiveEventOf,
  MarketSpec,
  Print,
  Quote,
  TradesReadAt,
} from "@ktrader/core"
import { shortenBook } from "@ktrader/core/live/book"

export interface Conflator {
  push(event: LiveEvent): void
  /** Everything since the last call, markets first so later events can refer to them. */
  drain(): LiveEvent[]
}

export interface ConflatorOptions {
  /**
   * The most prices of each side of a book to hand out. The rest is added up in
   * the book's `rest`. Without it every price is handed out.
   */
  bookLevels?: number
}

export function createConflator({
  bookLevels,
}: ConflatorOptions = {}): Conflator {
  let first: LiveEvent[] = []
  let last: LiveEvent[] = []
  let index: LiveEvent[] = []
  let markets: MarketSpec[] | null = null
  let health: FeedHealth[] | null = null
  let prints: Print[] = []
  let completeFrom: CompleteFrom = {}
  let readAt: TradesReadAt = {}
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
        case "prints":
          prints.push(...event.prints)
          completeFrom = { ...completeFrom, ...event.completeFrom }
          readAt = { ...readAt, ...event.readAt }
          break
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
      // Cut here and not on arrival: of the books between two sends only the last one is looked at.
      for (const book of books.values())
        out.push({
          type: "book",
          book: bookLevels === undefined ? book : shortenBook(book, bookLevels),
        })
      const hasNews = Object.keys(completeFrom).length > 0
      const hasRead = Object.keys(readAt).length > 0
      if (prints.length > 0 || hasNews || hasRead) {
        const batch: LiveEventOf<"prints"> = { type: "prints", prints }
        if (hasNews) batch.completeFrom = completeFrom
        if (hasRead) batch.readAt = readAt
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
      readAt = {}
      quotes.clear()
      books.clear()
      return out
    },
  }
}
