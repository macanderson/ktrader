/**
 * What the live feed has brought about each market beside its prices: the newest trades with
 * their sizes, whether any is missing, and which event came last. One for each thread, fed by
 * `onMarketEvent` of its connections. Only a rule with a pace of its own sees it (`MarketView.live`).
 *
 * It keeps no queue. An event changes the newest state and is gone, so in a storm of events the
 * next look goes by what is true then, however many there were. The order book is not kept here
 * a second time: the connection has it, and hands out a copy when a rule looks.
 */
import type { Book, LiveMarket, Print } from "@ktrader/core"
import type { MarketEvent } from "@ktrader/core/variables/events"

/** Trades that are kept of each market. */
export const PRINTS_KEPT = 50

/** What happened last on a market. `seenTs` is when it came in. */
export interface Trigger {
  type: "book" | "change" | "print" | "index" | "gap" | "complete"
  seenTs: number
}

interface Known {
  prints: Print[]
  /** False from a gap on, until the trades arrive again. Those before the gap are dropped then. */
  areWhole: boolean
  /** Up to when the trades are known: the last one, or the moment from which they arrive. */
  printsTs: number | null
  last: Trigger | null
}

export interface LiveInputsOptions {
  /** The whole book of a market at this moment: `Desk.book`. */
  book(ticker: string): Book | null
  /** The id of the index that a market settles on, as its readings name it. Null for one without. */
  indexOf(ticker: string): string | null
}

export class LiveInputs {
  private readonly markets = new Map<string, Known>()
  /** The newest reading of each index, by its id. */
  private readonly indexes = new Map<string, Trigger>()

  constructor(private readonly options: LiveInputsOptions) {}

  private of(ticker: string): Known {
    const known = this.markets.get(ticker)
    if (known) return known
    const fresh: Known = {
      ...{ prints: [], areWhole: false },
      ...{ printsTs: null, last: null },
    }
    this.markets.set(ticker, fresh)
    return fresh
  }

  /** Null for every market that is known here. */
  private named(tickers: readonly string[] | null): readonly string[] {
    return tickers ?? [...this.markets.keys()]
  }

  hear(event: MarketEvent): void {
    const { type, seenTs } = event
    switch (type) {
      case "book":
      case "change":
        this.of(event.ticker).last = { type, seenTs }
        return
      case "print": {
        const known = this.of(event.print.ticker)
        known.prints.push(event.print)
        if (known.prints.length > PRINTS_KEPT) known.prints.shift()
        known.printsTs = seenTs
        known.last = { type, seenTs }
        return
      }
      case "index":
        this.indexes.set(event.index, { type, seenTs })
        return
      case "gap":
        for (const ticker of this.named(event.tickers)) {
          const known = this.of(ticker)
          known.last = { type, seenTs }
          if (event.stream === "trades") known.areWhole = false
        }
        return
      case "complete":
        for (const ticker of this.named(event.tickers)) {
          const known = this.of(ticker)
          // What came before the gap is no part of a list without one.
          if (!known.areWhole) known.prints = []
          known.areWhole = true
          known.printsTs = seenTs
          known.last = { type, seenTs }
        }
        return
      // No rule with a pace of its own sees these two, so they are no newer state of a market.
      case "facts":
      case "minute":
        return
      case "end":
        this.markets.delete(event.ticker)
    }
  }

  private indexOf(ticker: string): Trigger | null {
    const id = this.options.indexOf(ticker)
    return (id === null ? null : this.indexes.get(id)) ?? null
  }

  /** What is known of a market now. */
  marketOf(ticker: string, now: number): LiveMarket {
    const known = this.markets.get(ticker)
    const book = this.options.book(ticker)
    const age = (ts: number | null | undefined): number | null =>
      ts == null ? null : Math.max(0, now - ts)
    return {
      book,
      prints: [...(known?.prints ?? [])],
      arePrintsWhole: known?.areWhole ?? false,
      ages: {
        book: age(book?.ts),
        prints: age(known?.printsTs),
        index: age(this.indexOf(ticker)?.seenTs),
      },
    }
  }

  /** The event that a look at this market answers: the newest one about it, or of the index. Null while there was none. */
  triggerOf(ticker: string): Trigger | null {
    const own = this.markets.get(ticker)?.last ?? null
    const index = this.indexOf(ticker)
    return own === null || (index !== null && index.seenTs > own.seenTs)
      ? index
      : own
  }
}

/**
 * The market whose newest state an event is about: it is counted, and wakes a rule with a pace of
 * its own. Null for one about several markets or about none, and for `facts` and `minute`, which
 * no such rule sees.
 */
export const tickerOf = (event: MarketEvent): string | null =>
  event.type === "print"
    ? event.print.ticker
    : event.type === "facts" || event.type === "minute" || !("ticker" in event)
      ? null
      : event.ticker
