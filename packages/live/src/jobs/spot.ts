/**
 * What the coin costs on an exchange while the minute job listens, to be saved with
 * each prediction. It is a price that may be stored, and not the index that settles
 * the contracts. The hub's estimate hears every quote as before.
 */
import type { SavedSpot } from "@ktrader/core"
import type { VenueQuote } from "@ktrader/feeds/exchanges/exchange"
import type { watchExchanges } from "@ktrader/feeds/exchanges/watch"

/** As old as a quote may be for the index estimate. */
const FRESH_MS = 10_000
/** Always the same exchange while it has a price, so that two minutes can be compared. */
const FIRST = ["kraken", "bitstamp"]

export interface SpotWatch {
  /** In place of the one it was made with. */
  watchExchanges: typeof watchExchanges
  /** Null when no exchange has a fresh price with two sides. */
  read(now: number): SavedSpot | null
}

export function watchSpot(watch: typeof watchExchanges): SpotWatch {
  const quotes = new Map<string, VenueQuote>()
  return {
    watchExchanges: (options) =>
      watch({
        ...options,
        onQuote(quote) {
          quotes.set(quote.venue, quote)
          options.onQuote(quote)
        },
      }),
    read(now) {
      for (const venue of FIRST) {
        const quote = quotes.get(venue)
        if (!quote || now - quote.seenTs > FRESH_MS) continue
        if (!(quote.bid > 0 && quote.ask >= quote.bid)) continue
        return { price: (quote.bid + quote.ask) / 2, venue, ts: quote.seenTs }
      }
      return null
    },
  }
}
