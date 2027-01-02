/** Kalshi's live feed as a source for the hub. It needs an API key. */
import type { MarketSpec } from "@ktrader/core"
import { wait } from "@ktrader/kalshi/budget"
import type { KalshiRest } from "@ktrader/kalshi/rest"
import { KalshiSocket } from "@ktrader/kalshi/socket"
import type { SocketEvent, SocketOptions } from "@ktrader/kalshi/socket"

import type { Feed, OpenFeed, Sink } from "./feed"
import { withBook } from "./follow"
import { readTrades } from "./tape"

/** The last trades of a contract can arrive a moment after it closed. */
const TRADES_TAIL = 5_000
/** In the public list a trade shows up a little later than here. A read right away could just miss some. */
const LISTED_AFTER = 500

export interface KalshiFeedOptions extends Omit<SocketOptions, "onEvent"> {
  /** For the trades from before the feed was there. */
  rest: Pick<KalshiRest, "list">
}

export const kalshiFeed =
  ({ rest, ...options }: KalshiFeedOptions): OpenFeed =>
  (sink) =>
    openFeed(sink, rest, options)

function openFeed(
  sink: Sink,
  rest: Pick<KalshiRest, "list">,
  options: Omit<SocketOptions, "onEvent">
): Feed {
  const stopping = new AbortController()
  let markets: readonly MarketSpec[] = []
  let taped: ReadonlySet<string> = new Set()
  /** Trades that still have to be read, by contract: those after `known` and before `toTs`. */
  const holes = new Map<string, { known: number | null; toTs: number }>()
  const reading = new Set<string>()
  const socket = new KalshiSocket({ ...options, onEvent: receive })
  socket.start()

  function receive(event: SocketEvent): void {
    switch (event.type) {
      case "quotes":
        sink.quotes(event.quotes)
        break
      case "book":
        sink.book(event.book)
        break
      case "prints":
        sink.trades({ prints: event.prints, completeFrom: {} })
        break
      case "gap":
        fillGap(event.ticker, event.toTs)
        break
      case "index":
        sink.index(event.tick)
        break
      case "market":
        sink.change(event.ticker, event.change)
        break
      // New fees hold for a whole event, and only a read tells what they are for each of its contracts.
      case "fees":
      case "missed":
        sink.reread()
        break
    }
  }

  const sayFrom = (ticker: string, ts: number): void =>
    sink.trades({ prints: [], completeFrom: { [ticker]: ts } })

  /** Reads what was traded before `toTs`, while nobody listened. New trades do not wait for it. */
  function fillGap(ticker: string, toTs: number): void {
    const spec = markets.find((market) => market.ticker === ticker)
    if (!spec) return
    if (toTs <= spec.openTs) return sayFrom(ticker, spec.openTs)
    // There are fifty hourly contracts, so theirs start now.
    if (spec.kind !== "updown") return sayFrom(ticker, toTs)
    // Asked now, because the trades that follow know nothing of the hole.
    const { known } = holes.get(ticker) ?? { known: sink.knownUntil(ticker) }
    holes.set(ticker, { known, toTs })
    if (!reading.has(ticker)) void fillHoles(spec)
  }

  /** On a bad line holes come faster than Kalshi answers, so one read at a time fills all that are waiting. */
  async function fillHoles(spec: MarketSpec): Promise<void> {
    const { ticker } = spec
    reading.add(ticker)
    for (let hole = holes.get(ticker); hole; hole = holes.get(ticker)) {
      holes.delete(ticker)
      try {
        await wait(LISTED_AFTER, stopping.signal)
        const { known } = hole
        sink.trades(await readTrades(rest, spec, known, stopping.signal))
      } catch {
        if (stopping.signal.aborted) return
        sayFrom(ticker, hole.toTs)
      }
    }
    reading.delete(ticker)
  }

  return {
    follow(next, now) {
      markets = next
      const { isLive, lastTs } = socket.status()
      // The last trades of a contract only came if the feed was there at its close. Nobody reports that gap later.
      for (const { ticker, closeTs } of next)
        if (taped.has(ticker) && now >= closeTs + TRADES_TAIL)
          if (!isLive || (lastTs ?? 0) < closeTs) fillGap(ticker, closeTs)
      const booked = new Set(withBook(next, now))
      const tickers = (some: readonly MarketSpec[]): string[] =>
        some.map(({ ticker }) => ticker)
      taped = new Set(
        tickers(next.filter(({ closeTs }) => now < closeTs + TRADES_TAIL))
      )
      socket.follow({
        books: tickers([...booked]),
        quotes: tickers(
          next.filter((spec) => now < spec.closeTs && !booked.has(spec))
        ),
        trades: taped,
      })
    },
    status: () => socket.status(),
    book: (ticker) => socket.book(ticker),
    stop() {
      stopping.abort()
      socket.stop()
    },
  }
}
