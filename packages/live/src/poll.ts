/**
 * Prices and trades without a key: Kalshi's public endpoints, read every few
 * seconds. Slower than the live feed, but it needs nothing.
 */
import type { Book, MarketSpec } from "@ktrader/core"
import type { KalshiRest } from "@ktrader/kalshi/rest"

import type { Clock } from "./clock"
import { readTrades } from "./tape"
import type { TradeHistory } from "./tape"

const SECOND = 1_000

/**
 * Milliseconds between two reads. Kalshi charges 10 tokens for a whole list of
 * order books and 50 for a thousand trades, so this comes to 25 tokens a second,
 * and 40 while a window is busy. An address may spend 200, but on a shared host
 * others draw from the same allowance.
 */
export const POLL_EVERY = {
  /** No verdict is given on prices that are older than two seconds. */
  books: SECOND,
  trades: 4 * SECOND,
}

/** While Kalshi keeps refusing, the pauses double up to this. */
const LONGEST_PAUSE = 15 * SECOND
/** The last trades of a window can show up a little after it closed. */
const TRADES_TAIL = 15 * SECOND

export interface PollerOptions {
  rest: Pick<KalshiRest, "books" | "list">
  clock: Clock
  every: typeof POLL_EVERY
  /** The contracts to follow, asked again before every read. */
  markets(): readonly MarketSpec[]
  /** Up to when a contract's trades are known. Null: read them from its open. */
  knownUntil(ticker: string): number | null
  onBooks(books: Book[]): void
  onTrades(history: TradeHistory): void
  onProblem(what: keyof typeof POLL_EVERY, error: unknown): void
}

export interface Poller {
  /** Reads everything at once, for when the contracts have changed. */
  readNow(): void
  stop(): void
}

export function startPolling(options: PollerOptions): Poller {
  const { rest, clock, every } = options
  const stopping = new AbortController()
  const { signal } = stopping

  /** A window that has closed is soon forgotten, so its last trades cannot wait long. */
  function longestPause(): number {
    const now = clock.now()
    const isUrgent = options
      .markets()
      .some(
        ({ kind, closeTs }) =>
          kind === "updown" && closeTs <= now && now < closeTs + TRADES_TAIL
      )
    return isUrgent ? every.trades : LONGEST_PAUSE
  }

  /** Reads again and again, and never twice at the same time. */
  function repeat(
    what: keyof typeof POLL_EVERY,
    read: () => Promise<void>
  ): () => void {
    let isReading = false
    let failures = 0
    let cancel = (): void => undefined
    signal.addEventListener("abort", () => cancel(), { once: true })
    const run = async (): Promise<void> => {
      if (isReading) return
      cancel()
      isReading = true
      const startTs = clock.now()
      try {
        await read()
        failures = 0
      } catch (error) {
        failures++
        if (!signal.aborted) options.onProblem(what, error)
      }
      isReading = false
      if (signal.aborted) return
      const pause = Math.min(every[what] * 2 ** failures, longestPause())
      const wait = Math.max(startTs + pause - clock.now(), 0)
      cancel = clock.after(wait, () => void run())
    }
    void run()
    return () => void run()
  }

  async function readBooks(): Promise<void> {
    const now = clock.now()
    const tickers = options
      .markets()
      .filter(({ openTs, closeTs }) => openTs <= now && now < closeTs)
      .map(({ ticker }) => ticker)
    if (tickers.length > 0) options.onBooks(await rest.books(tickers, signal))
  }

  async function readWindowTrades(): Promise<void> {
    const now = clock.now()
    const windows = options
      .markets()
      .filter(({ kind }) => kind === "updown")
      .filter(
        ({ openTs, closeTs }) => openTs <= now && now < closeTs + TRADES_TAIL
      )
    // The one that trades now goes first, in case Kalshi refuses the second request.
    for (const spec of windows.reverse()) {
      const known = options.knownUntil(spec.ticker)
      options.onTrades(await readTrades(rest, spec, known, signal))
    }
  }

  const loops = [repeat("books", readBooks), repeat("trades", readWindowTrades)]
  return {
    readNow() {
      if (!signal.aborted) loops.forEach((readNow) => readNow())
    },
    stop: () => stopping.abort(),
  }
}
