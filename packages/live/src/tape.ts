/**
 * The latest trades, for listeners that join late, and the promise that comes
 * with them: every trade once, and from which moment on none is missing.
 */
import type { LiveEventOf, MarketSpec, Price, Print } from "@ktrader/core"
import type { CompleteFrom } from "@ktrader/core/live/trades"
import { printFrom } from "@ktrader/kalshi/normalize"
import type { KalshiRest } from "@ktrader/kalshi/rest"
import type { Row } from "@ktrader/kalshi/wire"

/** Kalshi lists trades newest first, a thousand at a time. */
const PAGE = 1_000
const PAGES = 5
/**
 * About a minute of a busy window. A whole one has 60,000 trades, which would be
 * ten megabytes for every browser that connects.
 */
const TRADES_KEPT = PAGES * PAGE
/** Trades from just before the last one known are read again, in case one was published late. */
const OVERLAP = 3_000

/**
 * The contract types have no field for the moment from which on the trades are
 * complete, so it travels as an extra one. Contracts without an entry: no change.
 */
export type PrintsEvent = LiveEventOf<"prints"> & {
  completeFrom?: CompleteFrom
}

export interface TradeHistory {
  /** Oldest first. */
  prints: Print[]
  completeFrom: CompleteFrom
}

/**
 * One contract's trades since the last one known, or since its open, as far back
 * as five requests reach.
 */
export async function readTrades(
  rest: Pick<KalshiRest, "list">,
  { ticker, openTs }: Pick<MarketSpec, "ticker" | "openTs">,
  knownUntil: number | null,
  signal: AbortSignal
): Promise<TradeHistory> {
  const fromTs = knownUntil === null ? openTs : knownUntil - OVERLAP
  const { rows, isCut } = await readPages(rest, ticker, fromTs, signal)
  const prints = rows
    .map(printFrom)
    .filter(({ ts }) => ts >= fromTs)
    .reverse()
    .sort((a, b) => a.ts - b.ts)
  const [oldest] = prints
  // One order can fill at eighty prices in the same instant, and the cut can go through it.
  if (oldest && isCut && oldest.ts > (knownUntil ?? openTs))
    return { prints, completeFrom: { [ticker]: oldest.ts + 1 } }
  const isFirst = knownUntil === null
  return { prints, completeFrom: isFirst ? { [ticker]: openTs } : {} }
}

/** When a later page is refused, the ones before it still count: they are the newest trades, without a hole. */
async function readPages(
  rest: Pick<KalshiRest, "list">,
  ticker: string,
  fromTs: number,
  signal: AbortSignal
): Promise<{ rows: Row[]; isCut: boolean }> {
  const read: Row[] = []
  let pages = 0
  try {
    const rows = await rest.list("/markets/trades", "trades", {
      query: { ticker, limit: PAGE, min_ts: Math.floor(fromTs / 1_000) },
      signal,
      // Only asked while there is more to come.
      enough(page) {
        read.push(...page)
        return ++pages === PAGES
      },
    })
    return { rows, isCut: pages === PAGES }
  } catch (error) {
    if (signal.aborted || read.length === 0) throw error
    return { rows: read, isCut: true }
  }
}

export interface Tape {
  /**
   * Remembers what it has not seen before and returns that, oldest first. Null
   * when nothing is new. What the sender says in `completeFrom` replaces what
   * was said before.
   */
  add(prints: readonly Print[], completeFrom?: CompleteFrom): PrintsEvent | null
  /** What a contract last traded at. Block trades do not count: they are agreed on privately, at a price of their own. */
  lastPrice(ticker: string): Price | null
  /**
   * The time of a contract's newest trade, but only once the ones before it have
   * been read. A single trade can arrive before anyone has looked at the past.
   */
  knownUntil(ticker: string): number | null
  /** Everything a new listener needs to start with. */
  snapshot(): PrintsEvent
  /** Forgets all other contracts. */
  keep(tickers: ReadonlySet<string>): void
}

export function createTape(kept = TRADES_KEPT): Tape {
  let recent: Print[] = []
  const seen = new Set<string>()
  const newest = new Map<string, number>()
  const priced = new Map<string, Print>()
  const complete = new Map<string, number>()
  /** Trades up to here were forgotten, so another copy of one could not be recognized. */
  let forgotten = -Infinity

  function remember(prints: readonly Print[]): Print[] {
    const added = prints
      .filter(({ id, ts }) => {
        if (seen.has(id) || ts <= forgotten) return false
        seen.add(id)
        return true
      })
      .sort((a, b) => a.ts - b.ts)
    const isLate = (added[0]?.ts ?? Infinity) < (recent.at(-1)?.ts ?? 0)
    for (const print of added) {
      const { ticker, ts, block } = print
      recent.push(print)
      newest.set(ticker, Math.max(ts, newest.get(ticker) ?? 0))
      if (!block && ts >= (priced.get(ticker)?.ts ?? 0))
        priced.set(ticker, print)
    }
    if (isLate) recent.sort((a, b) => a.ts - b.ts)

    // Trimming in batches keeps this cheap at hundreds of trades a second.
    if (recent.length > kept * 1.2) {
      const dropped = recent.slice(0, -kept)
      recent = recent.slice(-kept)
      for (const { id } of dropped) seen.delete(id)
      forgotten = dropped.at(-1)?.ts ?? forgotten
    }
    return added
  }

  return {
    add(prints, completeFrom = {}) {
      const added = remember(prints)
      const changes = Object.entries(completeFrom).filter(
        ([ticker, ts]) => ts !== complete.get(ticker)
      )
      for (const [ticker, ts] of changes) complete.set(ticker, ts)
      if (changes.length > 0)
        return {
          type: "prints",
          prints: added,
          completeFrom: Object.fromEntries(changes),
        }
      return added.length > 0 ? { type: "prints", prints: added } : null
    },
    lastPrice: (ticker) => priced.get(ticker)?.price ?? null,
    knownUntil: (ticker) =>
      complete.has(ticker) ? (newest.get(ticker) ?? null) : null,
    snapshot: () => ({
      type: "prints",
      prints: [...recent],
      completeFrom: Object.fromEntries(
        Array.from(complete, ([ticker, ts]) => [
          ticker,
          Math.max(ts, forgotten + 1),
        ])
      ),
    }),
    keep(tickers) {
      recent = recent.filter(({ id, ticker }) => {
        const isKept = tickers.has(ticker)
        if (!isKept) seen.delete(id)
        return isKept
      })
      for (const map of [newest, priced, complete])
        for (const ticker of map.keys())
          if (!tickers.has(ticker)) map.delete(ticker)
    },
  }
}
