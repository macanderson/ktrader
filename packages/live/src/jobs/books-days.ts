/** Which days the check of the books compares now, and what ktrader booked for them. See `books.ts`. */
import type { RunMode } from "@ktrader/core"
import { OLD_BOTS } from "@ktrader/core/bots/list"
import type { BotList } from "@ktrader/core/bots/list"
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
import { readBotList } from "@ktrader/db"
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
/**
 * How far back a run goes for days that an outage left out. Kalshi keeps in its recent lists
 * only what is not older than some weeks (`kalshi/account-record`), and what is gone from
 * them would show as a difference.
 */
const CATCH_UP_DAYS = 30
/** A market can be bought this long before it closes. */
export const OPEN_MARKETS_MS = 45 * DAY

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
  /** While `busy`: a day that has waited for its turn for longer than `OVERDUE_MS`. */
  overdue?: string
}

/** A day that found no turn for this long is a failure, or nobody would hear that nothing is compared. */
export const OVERDUE_MS = DAY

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

/** Every bot with real money, also those that were put away: what they traded is in the account too. A list that is damaged hides nobody whom everybody knows. */
export async function realBots({
  store,
  viewer,
}: Pick<BooksRequest, "store" | "viewer">): Promise<BotList> {
  const { bots } = (await readBotList(store, viewer)) ?? { bots: OLD_BOTS }
  return bots.filter(({ side }) => side === "real")
}

/** The days that have to be compared now, oldest first. After an outage those since the newest saved one, at most `CATCH_UP_DAYS` back. */
export function daysDue(
  saved: BooksCheck | null,
  startedTs: number,
  now: number
): DayRange[] {
  const known = new Map((saved?.days ?? []).map((one) => [one.day, one]))
  // Saved days are in their order (`saveBooksCheck`).
  const newest = saved?.days.at(-1)?.day
  const reach = newest === undefined ? DAYS_BACK : CATCH_UP_DAYS
  const from = Math.max(startedTs, now - reach * DAY)
  return endedDays(from, now - AFTER_MS).filter(({ day, to }) => {
    const before = known.get(day)
    if (before) return isOpen(before) && now - to < LOOK_AGAIN_MS
    // A hole before the newest saved day is filled only as far as a first run goes.
    return newest === undefined || day > newest || to > now - DAYS_BACK * DAY
  })
}

/** What ktrader has for the bots with one kind of money over a stretch of days, and the comparison of their runs. */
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

/** Reads the books from a day before `from` on. Those of a run that had stood still by then begin earlier (`listRunBooks`). */
export async function readBooks(
  { store, viewer }: BooksRequest,
  db: Db,
  mode: RunMode,
  from: number
): Promise<Books> {
  const booked = await listBookedMarkets(
    db,
    viewer,
    mode,
    from - DAY - OPEN_MARKETS_MS,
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
  const runs = await listRunBooks(db, viewer, mode, {
    lookedTs: from + AFTER_MS,
    backMs: DAY + AFTER_MS,
    markets,
  })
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
