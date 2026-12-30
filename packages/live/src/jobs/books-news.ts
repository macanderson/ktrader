/**
 * What the check of the books has to tell the owner. A difference is no fault of the job
 * that found it, and nothing says when it is over. So it is news with an id of its own, one
 * for each bot and day: a second difference is told while the first one stands, and one that
 * nobody explained is never called over.
 */
import type { BotSide } from "@ktrader/core"
import { isCashOff } from "@ktrader/core/records/books-check"
import type {
  BooksCheck,
  BooksDay,
  DifferenceKind,
} from "@ktrader/core/records/books-check"
import type { DocumentStore, Viewer } from "@ktrader/db"
import { readBooksCheck } from "@ktrader/db/books-check"

import type { OwnerNews } from "../owner-news"

export const BOOKS_SIDES = ["real", "paper"] as const satisfies BotSide[]
export const BOOKS_NAMES: Record<BotSide, string> = {
  real: "the bot with real money",
  paper: "the paper bot",
}

const DAY = 24 * 60 * 60_000
/** For how long the health check names a difference after the last look at it. The server sends it once and remembers that. */
const TOLD_MS = 4 * DAY

const DIFFERS: Record<DifferenceKind, string> = {
  contracts: "the contracts that filled",
  value: "what the contracts traded for",
  fee: "the fees",
  payout: "what the markets paid",
  result: "the results in the trade record",
  profit: "the profit that the bot booked",
}

const LOOK =
  'The Bot page has both sides, under "Checked against Kalshi". No bot stops because of it.'

/** Names days and no amounts: the answer of `/api/jobs/health` leaves the app. */
export function booksNews(
  checks: Readonly<Record<BotSide, BooksCheck | null>>,
  now: number
): OwnerNews[] {
  const isRecent = (ts: number): boolean => now - ts < TOLD_MS
  return BOOKS_SIDES.flatMap((side) => {
    const { days = [], cash = null } = checks[side] ?? {}
    const news = days
      .filter(
        ({ comparedTs, differences }) =>
          differences.length > 0 && isRecent(comparedTs)
      )
      .map((day) => newsOfDay(side, day))
    if (!cash || !isCashOff(cash) || !isRecent(cash.ts)) return news
    const since = cash.offSince ?? cash.ts
    return [
      ...news,
      {
        id: `books-${side}-cash-${since.toString()}`,
        ts: since,
        title: `the cash of ${BOOKS_NAMES[side]} differs from Kalshi's`,
        text: `The cash of ${BOOKS_NAMES[side]} is another one than that of the account at Kalshi, also while the bot holds nothing. ${LOOK}`,
      },
    ]
  })
}

function newsOfDay(
  side: BotSide,
  { day, comparedTs, differences }: BooksDay
): OwnerNews {
  const name = BOOKS_NAMES[side]
  const what = [...new Set(differences.map(({ kind }) => DIFFERS[kind]))]
  return {
    id: `books-${side}-${day}`,
    ts: comparedTs,
    title: `the books of ${name} differ from Kalshi's`,
    text: `What ktrader booked for ${name} on ${day} differs from what Kalshi says: ${what.join(", ")}. The day is compared again every hour for three days, so what only came late goes away by itself. Nothing else corrects the books. ${LOOK}`,
  }
}

/** What the check found for both bots. */
export async function readBooksChecks(
  store: DocumentStore,
  viewer: Viewer
): Promise<Record<BotSide, BooksCheck | null>> {
  const [real, paper] = await Promise.all(
    BOOKS_SIDES.map((side) => readBooksCheck(store, { ...viewer, side }))
  )
  return { real: real ?? null, paper: paper ?? null }
}
