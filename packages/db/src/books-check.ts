/**
 * The daily check of ktrader's books against Kalshi's: what ktrader booked, read from
 * the database, and the outcome, one document beside those of the bot. The profit of the
 * runs is read in `run-books.ts`. The math is in `@ktrader/core/records/books-check`, and
 * `BooksCheck` there says what is kept with which bot. Only the job `books` writes the
 * document, and no bot reads it.
 */
import { endingAt } from "@ktrader/core"
import type { RunMode } from "@ktrader/core"
import type { CapitalPart } from "@ktrader/core/bots/capital"
import type {
  BooksCheck,
  BooksDay,
  BooksDifference,
  BooksTotals,
  CashCheck,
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
  orMissing,
  orNull,
  shape,
} from "./check"
import type { Db } from "./client"
import { jsonDocument, updateDocument } from "./documents"
import type { JsonDocument } from "./documents"
import { paidMarketsOf } from "./payouts"
import type { PaidMarket } from "./payouts"
import { botFills, botRuns, outcomes, predictions } from "./schema"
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
 * Every market with a fill from `fromTs` on: what all fills on it come to and leave, those
 * from before as well, and its result. `noted` are the payouts that are not in the database
 * yet (`payouts.ts`). The minute job looks up the result of a contract that got a
 * prediction, and of no other.
 */
export async function listBookedMarkets(
  db: Db,
  { userId }: Viewer,
  mode: RunMode,
  fromTs: number,
  noted: ReadonlyMap<string, PaidMarket> = new Map()
): Promise<MarketBooks[]> {
  const { ticker, ts, book, qty, runId } = botFills
  const { result, closeTs } = outcomes
  const markets = await db
    .select({
      ticker,
      held: sql`sum(case when ${book} = 'bid' then ${qty} else -${qty} end)`.mapWith(
        Number
      ),
      traded: sql`sum(${qty})`.mapWith(Number),
      result,
      closeTs,
      isFollowed: sql<boolean>`exists (select 1 from ${predictions} where ${predictions.ticker} = ${ticker})`,
    })
    .from(botFills)
    .innerJoin(
      botRuns,
      and(eq(botRuns.userId, botFills.userId), eq(botRuns.id, runId))
    )
    .leftJoin(outcomes, eq(outcomes.ticker, ticker))
    .where(and(eq(botFills.userId, userId), eq(botRuns.mode, mode)))
    .groupBy(ticker, result, closeTs)
    .having(sql`max(${ts}) >= ${sql.param(fromTs, ts)}`)
  const paid = await paidMarketsOf(
    db,
    markets.flatMap((one) => (one.result === null ? [one.ticker] : []))
  )
  return markets.map((one) => {
    const between = noted.get(one.ticker) ?? paid.get(one.ticker)
    return one.result === null && between
      ? { ...one, result: endingAt(between.payout), closeTs: between.closeTs }
      : one
  })
}

/* What the check found */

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
      runs: isCount,
      unfollowed: isCount,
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
            profit: true,
          }),
          ticker: orNull(isId),
          orderId: orNull(isId),
          runId: orMissing(isId),
          booked: orNull(isInteger),
          kalshi: orNull(isInteger),
        })
      ),
      more: isCount,
    })
  ),
  cash: orNull(
    shape<CashCheck>({
      ts: isMoment,
      booked: isInteger,
      kalshi: isInteger,
      part: orMissing(shape<CapitalPart>({ of: isInteger, whole: isInteger })),
      elsewhere: orMissing(isInteger),
      offSince: orMissing(isMoment),
    })
  ),
  problem: orNull(isText),
})

const documentOf = (owner: BotOwner): JsonDocument<BooksCheck> =>
  jsonDocument(`${botFolder(owner)}books-check.json`, (saved) =>
    isCheck(saved) ? saved : null
  )

/** What is kept with this bot, the oldest day first. Null before the first check, and when the document is damaged: the next run makes it again. */
export const readBooksCheck = async (
  store: DocumentStore,
  owner: BotOwner
): Promise<BooksCheck | null> => (await documentOf(owner).load(store)).value

/** What the check found about this bot: the days of all bots with the same kind of money, and the cash of its own. */
export async function readBooksOf(
  store: DocumentStore,
  { botId, ...first }: BotOwner
): Promise<BooksCheck | null> {
  const [all, own] = await Promise.all([
    readBooksCheck(store, first),
    botId === undefined ? null : readBooksCheck(store, { ...first, botId }),
  ])
  if (botId === undefined || (!all && !own)) return all
  return {
    days: all?.days ?? [],
    cash: own?.cash ?? null,
    problem: all?.problem ?? null,
  }
}

/** Adds what a run found. A day that was compared again takes the place of what was there, and what `found` leaves out stays. */
export const saveBooksCheck = (
  store: DocumentStore,
  owner: BotOwner,
  found: Partial<BooksCheck>
): Promise<void> =>
  updateDocument(store, documentOf(owner), (saved) => {
    const {
      days: known = [],
      cash = null,
      problem = null,
    }: Partial<BooksCheck> = saved ?? {}
    const days = new Map(
      [...known, ...(found.days ?? [])].map((day) => [day.day, day])
    )
    return {
      cash,
      problem,
      ...found,
      days: [...days.values()]
        .sort((a, b) => (a.day < b.day ? -1 : 1))
        .slice(-MOST_DAYS),
    }
  })
