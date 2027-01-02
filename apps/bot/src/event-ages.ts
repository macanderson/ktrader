/**
 * How old each `MarketEvent` is when a thread of the bot has it, one record an hour and thread:
 * `packages/core/src/records/event-ages.ts`. Nothing is decided by it.
 * Not wired yet: it is joined next in `start.ts`, which feeds `hear` and `advance`.
 *
 * `seenTs` is the bot's clock, which is Kalshi's as the quickest message set it (`clock.ts`), so
 * the shortest way over the network is in no age. Never compare these with another clock's.
 */
import { createAgeCounter } from "@ktrader/core/records/event-ages"
import type { AgeCounter, AgeRecord } from "@ktrader/core/records/event-ages"
import type { MarketEvent } from "@ktrader/core/variables/events"
import { closeOf } from "@ktrader/kalshi/tickers"

export class EventAges {
  private readonly counter: AgeCounter
  /** The followed markets and their series. */
  private readonly series = new Map<string, string>()

  /**
   * @param watcher No two that run at the same time may have the same one.
   * @param indexSilenceMs A longer stretch without a reading of an index is a gap.
   */
  constructor(
    watcher: string,
    indexSilenceMs: number,
    tell: (record: AgeRecord) => void
  ) {
    this.counter = createAgeCounter(watcher, indexSilenceMs, tell)
  }

  private seriesOf(ticker: string, seenTs: number): string {
    let series = this.series.get(ticker)
    if (series === undefined) {
      series = ticker.split("-", 1)[0] ?? ticker
      this.series.set(ticker, series)
      // A closed market is not followed: a word about it can come after its `end`.
      this.counter.follow(series, ticker, seenTs, closeOf(ticker))
    }
    return series
  }

  hear(event: MarketEvent): void {
    const { counter } = this
    const { seenTs } = event
    switch (event.type) {
      case "change": {
        const series = this.seriesOf(event.ticker, seenTs)
        counter.hear(series, "book", event.ts, seenTs)
        return
      }
      case "print": {
        const { ticker, ts } = event.print
        // Block trades too: a late one makes the block variables wrong, although `seconds.ts`
        // leaves it out of its own `arrivals`.
        counter.hear(this.seriesOf(ticker, seenTs), "trades", ts, seenTs)
        return
      }
      case "index":
        counter.hear(event.index, "index", event.ts, seenTs)
        return
      case "book":
        // Its time is only when it was sent: no age is counted of it.
        counter.restore(
          this.seriesOf(event.ticker, seenTs),
          "book",
          event.ticker
        )
        return
      case "gap":
        // No age is counted of facts, so nothing of them can be lost here.
        if (event.stream === "facts") return
        for (const ticker of event.tickers ?? [...this.series.keys()])
          counter.lose(
            this.seriesOf(ticker, seenTs),
            event.stream,
            ticker,
            seenTs
          )
        return
      case "complete":
        for (const ticker of event.tickers ?? [...this.series.keys()])
          counter.restore(this.seriesOf(ticker, seenTs), "trades", ticker)
        return
      case "end": {
        const series = this.series.get(event.ticker)
        if (series === undefined) return
        this.series.delete(event.ticker)
        counter.end(series, event.ticker)
        return
      }
      case "facts":
      case "minute":
        return
    }
  }

  /** For a timer: gives out the hours that are over, when no event comes that would. */
  advance(now: number): void {
    this.counter.advance(now)
  }

  /** When the thread stops: gives out what is open. */
  stop(now: number): void {
    this.counter.stop(now)
    this.series.clear()
  }
}
