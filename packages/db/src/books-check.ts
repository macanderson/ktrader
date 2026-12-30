/**
 * The daily check of ktrader's books against Kalshi's: what ktrader booked, read from
 * the database, and the outcome, one document beside those of the bot. The math is in
 * `@ktrader/core/records/books-check`. Only the job `books` writes the document, and no
 * bot reads it.
 */
import { endingAt } from "@ktrader/core"
import type { Micros, Price, RunMode } from "@ktrader/core"
import type {
  BooksDay,
  BooksDifference,
  BooksTotals,
  MarketBooks,
  OrderBooks,
} from "@ktrader/core/records/books-check"
import { and, asc, eq, gte, sql } from "drizzle-orm"

import type { DocumentStore } from "./blob"
import { botFolder } from "./bot-owner"
import type { BotOwner } from "./bot-owner"
import {
  isCount,
  isId,
  isInteger,
  isMoment,
  isText,
  listOf,
  oneOf,
  orNull,
  shape,
} from "./check"
import type { Db } from "./client"
import { jsonDocument, updateDocument } from "./documents"
import type { JsonDocument } from "./documents"
import { payoutsOf } from "./payouts"
import { botFills, botRuns, outcomes } from "./schema"
import type { Viewer } from "./viewer"

/* What ktrader booked */

/** Every run of this kind, the oldest first. */
export const listRunStarts = (
  db: Db,
  { userId }: Viewer,
  mode: RunMode
): Promise<{ id: string; startedTs: number }[]> =>
  db
    .select({ id: botRuns.id, startedTs: botRuns.startedTs })
    .from(botRuns)
    .where(and(eq(botRuns.userId, userId), eq(botRuns.mode, mode)))
    .orderBy(asc(botRuns.startedTs))

/** The fills from `fromTs` on, added up for each order. */
export function listBookedOrders(
  db: Db,
  { userId }: Viewer,
  mode: RunMode,
  fromTs: number
): Promise<OrderBooks[]> {
  const { orderId, ticker, ts, book, qty, price, fee, runId } = botFills
  return db
    .select({
      orderId,
      ticker,
      ts: sql`min(${ts})`.mapWith(ts),
      qty: sql`sum(case when ${book} = 'bid' then ${qty} else -${qty} end)`.mapWith(
        Number
      ),
      value: sql`sum(${price}::bigint * ${qty})`.mapWith(Number),
      fees: sql`sum(${fee})`.mapWith(Number),
    })
    .from(botFills)
    .innerJoin(
      botRuns,
      and(eq(botRuns.userId, botFills.userId), eq(botRuns.id, runId))
    )
    .where(
      and(eq(botFills.userId, userId), eq(botRuns.mode, mode), gte(ts, fromTs))
    )
    .groupBy(orderId, ticker)
}

/**
 * Every market with a fill from `fromTs` on: what all fills on it leave, those from
 * before as well, and its result. `noted` are the payouts that are not in the database
 * yet (`payouts.ts`).
 */
export async function listBookedMarkets(
  db: Db,
  { userId }: Viewer,
  mode: RunMode,
  fromTs: number,
  noted: ReadonlyMap<string, Price> = new Map()
): Promise<MarketBooks[]> {
  const { ticker, ts, book, qty, runId } = botFills
  const { result, settledTs, closeTs } = outcomes
  const markets = await db
    .select({
      ticker,
      held: sql`sum(case when ${book} = 'bid' then ${qty} else -${qty} end)`.mapWith(
        Number
      ),
      result,
      settledTs,
      closeTs,
    })
    .from(botFills)
    .innerJoin(
      botRuns,
      and(eq(botRuns.userId, botFills.userId), eq(botRuns.id, runId))
    )
    .leftJoin(outcomes, eq(outcomes.ticker, ticker))
    .where(and(eq(botFills.userId, userId), eq(botRuns.mode, mode)))
    .groupBy(ticker, result, settledTs, closeTs)
    .having(sql`max(${ts}) >= ${sql.param(fromTs, ts)}`)
  const paid = await payoutsOf(
    db,
    markets.flatMap((one) => (one.result === null ? [one.ticker] : []))
  )
  return markets.map((one) => {
    const payout = noted.get(one.ticker) ?? paid.get(one.ticker)
    return one.result === null && payout !== undefined
      ? { ...one, result: endingAt(payout) }
      : one
  })
}

/* What the check found */

/** The cash at one moment, by the bot and by Kalshi. */
export interface CashCheck {
  ts: number
  booked: Micros
  kalshi: Micros
}

export interface BooksCheck {
  /** Oldest first. */
  days: BooksDay[]
  /** Null while it was not compared, and on paper. */
  cash: CashCheck | null
  /** Why the last try could not compare anything, in plain words. */
  problem: string | null
}

/** Days that the document keeps: more than a year. */
const MOST_DAYS = 400

const isTotals = shape<BooksTotals>({
  contracts: isInteger,
  value: isInteger,
  fees: isInteger,
  payouts: isInteger,
})
const isCheck = shape<BooksCheck>({
  days: listOf(
    shape<BooksDay>({
      day: isId,
      comparedTs: isMoment,
      orders: isCount,
      markets: isCount,
      waiting: isCount,
      totals: orNull(
        shape<NonNullable<BooksDay["totals"]>>({
          booked: isTotals,
          kalshi: isTotals,
        })
      ),
      differences: listOf(
        shape<BooksDifference>({
          kind: oneOf({
            contracts: true,
            value: true,
            fee: true,
            payout: true,
            result: true,
          }),
          ticker: orNull(isId),
          orderId: orNull(isId),
          booked: orNull(isInteger),
          kalshi: orNull(isInteger),
        })
      ),
      more: isCount,
    })
  ),
  cash: orNull(
    shape<CashCheck>({ ts: isMoment, booked: isInteger, kalshi: isInteger })
  ),
  problem: orNull(isText),
})

const documentOf = (owner: BotOwner): JsonDocument<BooksCheck> =>
  jsonDocument(`${botFolder(owner)}books-check.json`, (saved) =>
    isCheck(saved) ? saved : null
  )

/** Null before the first check, and when the document is damaged: the next run makes it again. */
export const readBooksCheck = async (
  store: DocumentStore,
  owner: BotOwner
): Promise<BooksCheck | null> => (await documentOf(owner).load(store)).value

/** Adds what a run found. A day that was compared again takes the place of what was there. */
export const saveBooksCheck = (
  store: DocumentStore,
  owner: BotOwner,
  found: Partial<BooksCheck>
): Promise<void> =>
  updateDocument(store, documentOf(owner), (saved) => {
    const days = new Map(
      [...(saved?.days ?? []), ...(found.days ?? [])].map((day) => [
        day.day,
        day,
      ])
    )
    return {
      days: [...days.values()]
        .sort((a, b) => (a.day < b.day ? -1 : 1))
        .slice(-MOST_DAYS),
      cash: found.cash ?? saved?.cash ?? null,
      problem: found.problem ?? null,
    }
  })
