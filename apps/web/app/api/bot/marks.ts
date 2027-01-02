/**
 * Reads what the market and the coin say about the contracts that a bot holds
 * (`PositionMarks` of `app/bot/marks.ts`). Only reads, and only public sources: Kalshi's
 * markets and order books, and Kraken's prices as the bar at the top has them.
 *
 * A page asks every few seconds while something is open. So Kalshi and Kraken are asked
 * once for all who ask within `SHARED_MS`, a market's description is kept once it names
 * its strike, and the signal log is read again only when what the bot holds has changed.
 */
import type { Book, MarketSpec, Position, SignalEntry } from "@ktrader/core"
import { botsPositions } from "@ktrader/core/bot"
import {
  bothSides,
  edgesOf,
  entrySeen,
  type EntrySeen,
  strikeGap,
} from "@ktrader/core/records/position-marks"
import { STANDARD_FEES } from "@ktrader/core/risk/account"
import { heldWorth } from "@ktrader/core/risk/worth"
import {
  botIdOf,
  can,
  readBotStatus,
  readSignals,
  tenantOf,
  withoutRuns,
} from "@ktrader/db"
import { loadKrakenPrices } from "@ktrader/feeds/kraken-prices"
import { coinOfTicker } from "@ktrader/kalshi/coins"
import { KalshiRest } from "@ktrader/kalshi/rest"
import { closeOf, strikeInTicker } from "@ktrader/kalshi/tickers"
import { isSealedSpec, isSealedTicker } from "@ktrader/live/jobs/seal"

import { logError } from "../../../server/log"
import type { PositionMark, PositionMarks } from "../../bot/marks"
import {
  type Answer,
  type BotTools,
  NOT_ALLOWED,
  readDeleted,
  yes,
} from "./service"

/** What is read of a market's description. */
export type MarkSpec = Pick<
  MarketSpec,
  | "ticker"
  | "kind"
  | "openTs"
  | "closeTs"
  | "floorStrike"
  | "capStrike"
  | "floorInclusive"
  | "decimals"
  | "fees"
>

export interface MarkSources {
  /** What Kalshi says of these markets. One that it does not know is left out. */
  specs: (tickers: readonly string[]) => Promise<MarkSpec[]>
  /** Their order books, one for each ticker. */
  books: (tickers: readonly string[]) => Promise<Book[]>
  /** Dollars by coin, as `coinOfTicker` names them. */
  prices: (coins: readonly string[]) => Promise<ReadonlyMap<string, number>>
}

/** Every open Bot page asks every three seconds, and they share one answer for so long. */
const SHARED_MS = 1_500
/** So many descriptions of markets are kept. A bot holds a handful at a time. */
const MOST_SPECS = 500
/** The newest lines of the signal log that are searched for the buys of what is held: five files. */
export const ENTRY_LINES = 1_000

/** What the sources say of some markets at one moment. A source that failed is null, and `problems` says so. */
interface MarketsNow {
  specs: ReadonlyMap<string, MarkSpec>
  books: ReadonlyMap<string, Book> | null
  prices: ReadonlyMap<string, number> | null
  problems: string[]
}

const KALSHI_DOWN =
  "Kalshi did not answer, so the prices of both sides may be missing or old."
const KRAKEN_DOWN =
  "Kraken did not answer, so the price of the coin right now is missing."
const LOG_DOWN =
  "The signal log could not be read, so the price of the coin at the buy is missing."

/** One that keeps its last answer for `SHARED_MS`, for each set of markets. */
export function createMarketsReader(sources: MarkSources) {
  const kept = new Map<string, MarkSpec>()
  const shared = new Map<string, { ts: number; answer: Promise<MarketsNow> }>()

  const read = async (tickers: readonly string[]): Promise<MarketsNow> => {
    const problems = new Set<string>()
    const failed = (what: string, problem: string) => (error: unknown) => {
      logError(`reading ${what} for the open trades`, error)
      problems.add(problem)
      return null
    }
    const unknown = tickers.filter((ticker) => !kept.has(ticker))
    const coins = [
      ...new Set(tickers.flatMap((ticker) => coinOfTicker(ticker)?.id ?? [])),
    ]
    const [specs, books, prices] = await Promise.all([
      unknown.length === 0
        ? []
        : sources.specs(unknown).catch(failed("the markets", KALSHI_DOWN)),
      sources.books(tickers).catch(failed("the order books", KALSHI_DOWN)),
      coins.length === 0
        ? new Map<string, number>()
        : sources.prices(coins).catch(failed("the coins", KRAKEN_DOWN)),
    ])
    const now = new Map(kept)
    if (kept.size > MOST_SPECS) kept.clear()
    for (const spec of specs ?? []) {
      now.set(spec.ticker, spec)
      // Kalshi writes the price to beat about half a second after a contract opens. Until then it is asked again.
      if (edgesOf(spec) !== null || spec.kind === "other")
        kept.set(spec.ticker, spec)
    }
    return {
      specs: now,
      books: books && new Map(books.map((book) => [book.ticker, book])),
      prices,
      problems: [...problems],
    }
  }

  return async (
    tickers: readonly string[],
    now: number
  ): Promise<MarketsNow> => {
    if (tickers.length === 0)
      return { specs: kept, books: new Map(), prices: new Map(), problems: [] }
    const key = [...tickers].sort().join(" ")
    for (const [old, { ts }] of shared)
      if (now - ts >= SHARED_MS) shared.delete(old)
    const last = shared.get(key) ?? { ts: now, answer: read(tickers) }
    shared.set(key, last)
    return last.answer
  }
}

export type MarketsReader = ReturnType<typeof createMarketsReader>

/** One that remembers, for each bot of each tenant, the buys of what it held when it was last asked. */
export function createEntryReader() {
  // Not by the store: every request gets its tenant's sight of it anew (`server/storage.ts`).
  const known = new Map<
    string,
    { held: string; entries: ReadonlyMap<string, EntrySeen | null> }
  >()
  /** @returns Null when the log could not be read. */
  return async (
    tools: Pick<BotTools, "store" | "viewer" | "openDb" | "sample">,
    positions: readonly Position[],
    last: number
  ): Promise<ReadonlyMap<string, EntrySeen | null> | null> => {
    const { store, viewer, sample } = tools
    const bot = [
      ...[sample ?? "", tenantOf(viewer)],
      ...[viewer.side, botIdOf(viewer)],
    ].join(" ")
    const held = positions.map(({ ticker, qty }) => `${ticker} ${qty}`).join()
    const before = known.get(bot)
    if (before?.held === held) return before.entries
    let lines: SignalEntry[]
    try {
      const [read, deleted] = await Promise.all([
        readSignals(store, viewer, Math.max(1, last - ENTRY_LINES + 1)),
        readDeleted(tools),
      ])
      lines = withoutRuns(
        read,
        deleted.map(({ runId }) => runId)
      )
    } catch (error) {
      logError("reading the signal log for the open trades", error)
      return null
    }
    const entries = new Map(
      positions.map(({ ticker, qty }) => [
        ticker,
        entrySeen(lines, { ticker, side: qty > 0 ? "yes" : "no" }),
      ])
    )
    known.set(bot, { held, entries })
    return entries
  }
}

/**
 * Kalshi's markets and order books through one client, beside the coins from wherever they are
 * read. The one place that names these readers: `readPositionMarks` asks the seal before it
 * calls them (`packages/platform-tests/src/sealed-readers.test.ts`).
 */
export const kalshiSources = (
  rest: Pick<KalshiRest, "markets" | "books">,
  prices: MarkSources["prices"]
): MarkSources => ({
  specs: async (tickers) =>
    (await rest.markets({ tickers: [...tickers] })).map(({ spec }) => spec),
  books: (tickers) => rest.books([...tickers]),
  prices,
})

const kalshiAndKraken = createMarketsReader(
  kalshiSources(new KalshiRest(), (coins) => loadKrakenPrices(coins))
)
const fromTheLog = createEntryReader()

/**
 * The marks of everything that the bot holds of its own orders.
 *
 * @param markets Where the markets are read: Kalshi and Kraken, or a stand-in for them.
 */
export async function readPositionMarks(
  tools: BotTools,
  markets: MarketsReader = kalshiAndKraken,
  entriesOf: ReturnType<typeof createEntryReader> = fromTheLog
): Promise<Answer<PositionMarks>> {
  const { store, viewer, caller } = tools
  if (!can(viewer, "practice_bot")) return NOT_ALLOWED
  const now = tools.now()
  const status = await readBotStatus(store, viewer)
  const positions = botsPositions(status).filter(({ qty }) => qty !== 0)
  if (positions.length === 0) return yes({ now, marks: [], problems: [] })
  // An agent gets nothing of a market that is sealed and over (`@ktrader/live/jobs/seal`).
  const open = positions
    .map(({ ticker }) => ticker)
    .filter((ticker) => !isSealedTicker(ticker, now, caller))
  const [{ specs, books, prices, problems }, entries] = await Promise.all([
    markets(open, now),
    entriesOf(tools, positions, status?.signals.seq ?? 0),
  ])
  const marks = positions.map((position): PositionMark => {
    const { ticker, qty } = position
    const told = specs.get(ticker) ?? null
    const spec = told !== null && isSealedSpec(told, now, caller) ? null : told
    const book = (spec !== null && books?.get(ticker)) || null
    const sides = book && bothSides(book)
    const coin = coinOfTicker(ticker)
    const spot = (coin && prices?.get(coin.id)) ?? null
    const strike = (spec && edgesOf(spec)) ?? strikeInTicker(ticker)
    const entry = entries?.get(ticker) ?? null
    const worth = heldWorth(
      position,
      { bid: sides?.yes.bid ?? null, ask: sides?.yes.ask ?? null },
      spec?.fees ?? STANDARD_FEES
    )
    if (worth === null) throw new Error("A position of no contracts is held.")
    return {
      ...{ ticker, qty, sides, worth, coin: coin?.name ?? null, spot, strike },
      gap: strike && strikeGap(spot, strike),
      entry: entry && {
        ...entry,
        gap: strike && strikeGap(entry.spot, strike),
      },
      closeTs: spec?.closeTs ?? closeOf(ticker),
      ...(spec?.decimals !== undefined && { decimals: spec.decimals }),
    }
  })
  return yes({
    now,
    marks,
    problems: entries === null ? [...problems, LOG_DOWN] : problems,
  })
}
