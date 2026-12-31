/**
 * What the check of the books has to tell the owner. A difference is no fault of the job
 * that found it, and nothing says when it is over. So it is news with an id of its own, one
 * for each day with real money or on paper, and one for the cash of each bot: a second
 * difference is told while the first one stands, and one that nobody explained is never
 * called over.
 */
import type { BotSide } from "@ktrader/core"
import { isCashOff } from "@ktrader/core/records/books-check"
import { isOldBot } from "@ktrader/core/bots/list"
import type { ListedBot } from "@ktrader/core/bots/list"
import type {
  BooksDay,
  CashCheck,
  DifferenceKind,
} from "@ktrader/core/records/books-check"
import type { DocumentStore, Viewer } from "@ktrader/db"
import { ownerOfBot } from "@ktrader/db"
import { readBooksCheck } from "@ktrader/db/books-check"

import type { OwnerNews } from "../owner-news"
import { realBots } from "./books-days"

export const BOOKS_SIDES = ["real", "paper"] as const satisfies BotSide[]
/** Which books, after "the books". Any number of bots may have written them. */
export const BOOKS_KINDS: Record<BotSide, string> = {
  real: "with real money",
  paper: "on paper",
}

/** What the check found, for all bots. */
export interface BooksFound {
  days: Readonly<Record<BotSide, readonly BooksDay[]>>
  /** The cash of every bot with real money that was compared. */
  cash: readonly { bot: Pick<ListedBot, "id" | "name">; check: CashCheck }[]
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
  profit: "the profit that a bot booked",
}

const LOOK =
  'The Bot page has both sides, under "Checked against Kalshi". No bot stops because of it.'

/** Names days and no amounts: the answer of `/api/jobs/health` leaves the app. */
export function booksNews(
  { days, cash }: BooksFound,
  now: number
): OwnerNews[] {
  const isRecent = (ts: number): boolean => now - ts < TOLD_MS
  return [
    ...BOOKS_SIDES.flatMap((side) =>
      days[side]
        .filter(
          ({ comparedTs, differences }) =>
            differences.length > 0 && isRecent(comparedTs)
        )
        .map((day) => newsOfDay(side, day))
    ),
    ...cash
      .filter(({ check }) => isCashOff(check) && isRecent(check.ts))
      .map(newsOfCash),
  ]
}

function newsOfDay(
  side: BotSide,
  { day, comparedTs, differences }: BooksDay
): OwnerNews {
  const kind = BOOKS_KINDS[side]
  const what = [...new Set(differences.map(({ kind: of }) => DIFFERS[of]))]
  return {
    id: `books-${side}-${day}`,
    ts: comparedTs,
    title: `the books ${kind} differ from Kalshi's`,
    text: `What ktrader booked ${kind} on ${day} differs from what Kalshi says: ${what.join(", ")}. The day is compared again every hour for three days, so what only came late goes away by itself. Nothing else corrects the books. ${LOOK}`,
  }
}

function newsOfCash({
  bot: { id, name },
  check: { ts, offSince = ts, part },
}: BooksFound["cash"][number]): OwnerNews {
  const whose = isOldBot(id) ? "the bot with real money" : `the bot "${name}"`
  return {
    id: `books-${id}-cash-${offSince.toString()}`,
    ts: offSince,
    title: `the cash of ${whose} differs from Kalshi's`,
    text: `The cash of ${whose} is another one than that of ${part ? "its part of " : ""}the account at Kalshi, also while the bot holds nothing. ${LOOK}`,
  }
}

/** Also of the bots that were put away since: nobody has explained what differed there. */
export async function readBooksFound(
  store: DocumentStore,
  viewer: Viewer
): Promise<BooksFound> {
  const [bots, real, paper] = await Promise.all([
    realBots({ store, viewer }),
    readBooksCheck(store, { ...viewer, side: "real" }),
    readBooksCheck(store, { ...viewer, side: "paper" }),
  ])
  const cash = await Promise.all(
    bots.map(async (bot) => {
      const check = await readBooksCheck(store, ownerOfBot(viewer, bot))
      return check?.cash ? [{ bot, check: check.cash }] : []
    })
  )
  return {
    days: { real: real?.days ?? [], paper: paper?.days ?? [] },
    cash: cash.flat(),
  }
}
