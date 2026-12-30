/** Which days the check of the books compares now, and what ktrader booked for them. See `books.ts`. */
import type { RunMode } from "@ktrader/core"
import { endedDays } from "@ktrader/core/records/books-check"
import type {
  BooksCheck,
  BooksDay,
  DayRange,
  MarketBooks,
  PublishedResult,
} from "@ktrader/core/records/books-check"
import { compareProfit, heldMarkets } from "@ktrader/core/records/books-profit"
import type { ProfitCheck } from "@ktrader/core/records/books-profit"
import type { Db, Viewer } from "@ktrader/db"
import { listBookedMarkets } from "@ktrader/db/books-check"
import { notedMarkets } from "@ktrader/db/payouts"
import { listRunBooks } from "@ktrader/db/run-books"
import type { KalshiRest } from "@ktrader/kalshi/rest"
import { closeOf } from "@ktrader/kalshi/tickers"

import type { AccountToRead } from "./books-account"
import type { JobTools } from "./report"

const HOUR = 60 * 60_000
const DAY = 24 * HOUR
/** The minute job looks three hours for a result. */
export const AFTER_MS = 3 * HOUR
/** The repair job finds a lost result a day later. After this a difference stays as it is. */
const LOOK_AGAIN_MS = 3 * DAY
/** How far back the first run begins. */
const DAYS_BACK = 7
/** A market can be bought this long before it closes. */
const OPEN_MARKETS_MS = 45 * DAY

export interface BooksRequest extends JobTools {
  viewer: Viewer
  /** The permanent journal. Null when there is none. */
  openDb: () => Promise<Db | null>
  /** Kalshi without a key, for the results that it published. At the pace of the bulk readers: the job takes its turn with them. */
  rest: Pick<KalshiRest, "markets">
  /** The account at Kalshi, or why it cannot be read. */
  account: AccountToRead | { problem: string }
}

export interface SideDid {
  state:
    | "compared"
    | "up_to_date"
    | "never_traded"
    | "failed"
    /** The time ran out with days left. */
    | "behind"
    /** Another job read Kalshi in bulk all the while. */
    | "busy"
  /** The days that this run compared. */
  days: string[]
  /** Those among them on which something differs. */
  differ: string[]
}

export const NEVER: SideDid = { state: "never_traded", days: [], differ: [] }

export const didWith = (days: readonly BooksDay[]): SideDid => ({
  state: days.length === 0 ? "up_to_date" : "compared",
  days: days.map(({ day }) => day),
  differ: days
    .filter(({ differences }) => differences.length > 0)
    .map(({ day }) => day),
})

const isOpen = ({ differences, waiting }: BooksDay): boolean =>
  differences.length > 0 || waiting > 0

/** The days that have to be compared now, oldest first. */
export function daysDue(
  saved: BooksCheck | null,
  startedTs: number,
  now: number
): DayRange[] {
  const known = new Map((saved?.days ?? []).map((one) => [one.day, one]))
  const from = Math.max(startedTs, now - DAYS_BACK * DAY)
  return endedDays(from, now - AFTER_MS).filter(({ day, to }) => {
    const before = known.get(day)
    return !before || (isOpen(before) && now - to < LOOK_AGAIN_MS)
  })
}

/** What ktrader has for one bot over a stretch of days, and the comparison of its runs. */
interface Books {
  markets: MarketBooks[]
  /** Markets that a run held to the end and that close before `to`, or nobody knows when. Their results are needed. */
  heldBefore(to: number): string[]
  /** What the profits of the runs say about these days. */
  profits(
    days: readonly DayRange[],
    results: ReadonlyMap<string, PublishedResult>
  ): ProfitCheck[]
}

/** Reads the books from a day before `from` on, where the look at the day before began. */
export async function readBooks(
  { store, viewer }: BooksRequest,
  db: Db,
  mode: RunMode,
  from: number
): Promise<Books> {
  const start = from - DAY
  const booked = await listBookedMarkets(
    db,
    viewer,
    mode,
    start - OPEN_MARKETS_MS,
    await notedMarkets(store)
  )
  const markets = booked.map((one) => ({
    ...one,
    closeTs: one.closeTs ?? closeOf(one.ticker),
  }))
  const closes = new Map(
    markets.flatMap(({ ticker, closeTs }) =>
      closeTs === null ? [] : [[ticker, closeTs] as const]
    )
  )
  const open = markets.flatMap(({ ticker, closeTs }) =>
    closeTs === null || closeTs >= start ? [ticker] : []
  )
  const runs = await listRunBooks(db, viewer, mode, start, open)
  const held = [...new Set(runs.flatMap(heldMarkets))]
  return {
    markets,
    heldBefore: (to) => held.filter((ticker) => (closes.get(ticker) ?? 0) < to),
    profits: (days, results) =>
      runs.flatMap((run) =>
        compareProfit(days, run, { results, closes, afterMs: AFTER_MS })
      ),
  }
}
