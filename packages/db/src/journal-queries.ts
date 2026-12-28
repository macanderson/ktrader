/**
 * What the journal page asks Postgres. Every question can wake the database, and
 * the free plan also counts what is sent, so a page should keep the answers for a
 * while instead of asking on every visit.
 */
import {
  type MarketKind,
  type Micros,
  type NewsItem,
  newYorkDayStart,
  type Outcome,
  type ParentOrder,
  type Prediction,
  type SizeTier,
} from "@ktrader/core"
import { predictionId } from "@ktrader/core/records/prediction"
import {
  and,
  type Column,
  desc,
  eq,
  getTableColumns,
  gt,
  gte,
  isNotNull,
  lt,
  lte,
  not,
  type SQL,
  sql,
} from "drizzle-orm"

import { isMoment } from "./check"
import type { Db } from "./client"
import {
  newestFirst,
  olderThan,
  type Page,
  type PageRequest,
  pageSize,
  toPage,
} from "./paging"
import {
  newsItems,
  outcomes,
  predictions,
  tierResults,
  whaleOrders,
} from "./schema"

export interface JournalEntry {
  prediction: Prediction
  /** Null while the result is not known. */
  outcome: Outcome | null
}

/**
 * Contracts to leave out, by series: those that close after the given moment, in
 * epoch ms. For data that is set aside and may not be read yet.
 */
export type LeftOut = Readonly<Record<string, number>>

/** Everything but the contracts in `leftOut`. Nothing to add when that is empty. */
export const withoutLeftOut = (
  series: Column | SQL,
  closeTs: Column,
  leftOut: LeftOut | undefined
): SQL | undefined =>
  and(
    ...Object.entries(leftOut ?? {}).map(([name, from]) =>
      not(sql`(${series} = ${name} and ${gt(closeTs, from)})`)
    )
  )

/** The series of a contract, read from its ticker: "KXBTC15M-26DEC281215-15" is of "KXBTC15M". */
export const seriesOfTicker = (ticker: Column): SQL =>
  sql`split_part(${ticker}, '-', 1)`

export interface PredictionQuery extends PageRequest {
  /** When they were made, in epoch ms: from (inclusive) to (exclusive). */
  from?: number
  to?: number
  kind?: MarketKind
  ticker?: string
  /** Only those that said "buy". */
  trades?: boolean
  /** Only those with a known result. */
  settled?: boolean
  /** Only those made with this much time left. */
  secondsLeft?: { min: number; max: number }
  /** False leaves out what the odds rested on (`features` is then empty), a third of the transfer. */
  features?: boolean
  /** Predictions about these contracts are not read. */
  leftOut?: LeftOut
}

/**
 * Predictions with their results, newest first, up to 5,000 a page.
 *
 * For the scoreboard ask for the `settled` ones without `features`, and use
 * `secondsLeft` to get one per contract instead of one per minute. Collect every
 * page before `joinOutcomes`: it weighs a prediction by how many others there are
 * about the same event.
 */
export async function listPredictions(
  db: Db,
  query: PredictionQuery = {}
): Promise<Page<JournalEntry>> {
  const { from, to, kind, ticker, secondsLeft } = query
  const size = pageSize(query.limit, 5_000)
  const columns = getTableColumns(predictions)
  const rows = await db
    .select({
      prediction: {
        ...columns,
        features:
          query.features === false
            ? sql<number[]>`'{}'::float8[]`
            : columns.features,
      },
      outcome: outcomes,
    })
    .from(predictions)
    .leftJoin(outcomes, eq(outcomes.ticker, predictions.ticker))
    .where(
      and(
        olderThan(predictions.ts, predictions.ticker, query.cursor),
        from === undefined ? undefined : gte(predictions.ts, from),
        to === undefined ? undefined : lt(predictions.ts, to),
        kind && eq(predictions.kind, kind),
        ticker === undefined ? undefined : eq(predictions.ticker, ticker),
        query.trades ? eq(predictions.verdict, "trade") : undefined,
        query.settled ? isNotNull(outcomes.ticker) : undefined,
        secondsLeft &&
          sql`extract(epoch from ${predictions.closeTs} - ${predictions.ts}) between ${secondsLeft.min} and ${secondsLeft.max}`,
        withoutLeftOut(
          predictions.seriesTicker,
          predictions.closeTs,
          query.leftOut
        )
      )
    )
    .orderBy(...newestFirst(predictions.ts, predictions.ticker))
    .limit(size + 1)
  return toPage(
    rows.map(({ prediction, outcome }) => ({
      prediction: toPrediction(prediction),
      outcome: outcome && toOutcome(outcome),
    })),
    size,
    ({ prediction: { ts, ticker } }) => ({ ts, id: ticker })
  )
}

function toPrediction({
  minute: _minute,
  indexValue,
  verdict,
  side,
  price,
  maxPrice,
  edge,
  contracts,
  ...row
}: typeof predictions.$inferSelect): Prediction {
  const made = {
    ...row,
    id: predictionId(row.ticker, row.ts),
    index: indexValue,
  }
  if (verdict !== "trade")
    return { ...made, verdict: { kind: "wait", reason: verdict } }
  if (
    side === null ||
    price === null ||
    maxPrice === null ||
    edge === null ||
    contracts === null
  )
    throw new Error(`prediction ${made.id} is a trade without its details`)
  return {
    ...made,
    verdict: { kind: "trade", side, price, maxPrice, edge, contracts },
  }
}

const toOutcome = ({
  recordedTs: _recordedTs,
  ...outcome
}: typeof outcomes.$inferSelect): Outcome => outcome

/** What one size class did in one trading day, over all markets that closed in it. */
export interface TierDay {
  /** New York date, "2026-12-28". A market that closes at midnight belongs to the day that ends there. */
  day: string
  tier: SizeTier
  markets: number
  orders: number
  yes: Micros
  no: Micros
  profit: Micros
  /** Price move in their favour after 60 seconds, in price units, averaged by dollars spent. */
  after60s: number | null
}

const DAY_MS = 86_400_000

/**
 * Big orders against small ones, day by day, newest first. `limit` is in days, 30
 * unless said otherwise, and a page never ends in the middle of one. With `kind` a
 * page can be empty and still have a next one.
 */
export async function listTierDays(
  db: Db,
  { cursor, limit = 30, kind }: PageRequest & { kind?: MarketKind } = {}
): Promise<Page<TierDay>> {
  const until = Number(cursor)
  const [newest] = await db
    .select({ closeTs: tierResults.closeTs })
    .from(tierResults)
    .where(
      cursor && isMoment(until) ? lte(tierResults.closeTs, until) : undefined
    )
    .orderBy(desc(tierResults.closeTs))
    .limit(1)
  if (!newest) return { rows: [], next: null }

  const lastDay = newYorkDayStart(newest.closeTs - 1)
  // From the middle of the day, so that a clock change cannot land it on the wrong side of midnight.
  const from = newYorkDayStart(
    lastDay + DAY_MS / 2 - (pageSize(limit) - 1) * DAY_MS
  )
  const day = sql<string>`to_char((${tierResults.closeTs} - interval '1 millisecond') at time zone 'America/New_York', 'YYYY-MM-DD')`
  const spent = sql`(${tierResults.yes} + ${tierResults.no})`
  const total = (value: typeof tierResults.yes | typeof tierResults.orders) =>
    sql`sum(${value})`.mapWith(Number)
  const measured = sql`filter (where ${tierResults.after60s} is not null)`
  const rows = await db
    .select({
      day,
      tier: tierResults.tier,
      markets: sql`count(*)`.mapWith(Number),
      orders: total(tierResults.orders),
      yes: total(tierResults.yes),
      no: total(tierResults.no),
      profit: total(tierResults.profit),
      after60s: sql<
        number | null
      >`(sum(${tierResults.after60s} * ${spent}) ${measured} / nullif(sum(${spent}) ${measured}, 0))::float8`,
    })
    .from(tierResults)
    .leftJoin(outcomes, eq(outcomes.ticker, tierResults.ticker))
    .where(
      and(
        gt(tierResults.closeTs, from),
        lte(tierResults.closeTs, newest.closeTs),
        kind && eq(outcomes.kind, kind)
      )
    )
    .groupBy(day, tierResults.tier)
    .orderBy(desc(day), tierResults.tier)
  const older = await db
    .select({ closeTs: tierResults.closeTs })
    .from(tierResults)
    .where(lte(tierResults.closeTs, from))
    .limit(1)
  return { rows, next: older.length > 0 ? String(from) : null }
}

/** Orders of the two biggest size classes, newest first. */
export async function listWhaleOrders(
  db: Db,
  { cursor, limit, ticker }: PageRequest & { ticker?: string } = {}
): Promise<Page<ParentOrder>> {
  const size = pageSize(limit)
  const rows = await db
    .select()
    .from(whaleOrders)
    .where(
      and(
        olderThan(whaleOrders.ts, whaleOrders.id, cursor),
        ticker === undefined ? undefined : eq(whaleOrders.ticker, ticker)
      )
    )
    .orderBy(...newestFirst(whaleOrders.ts, whaleOrders.id))
    .limit(size + 1)
  return toPage(rows, size, (order) => order)
}

export async function listNews(
  db: Db,
  { cursor, limit }: PageRequest = {}
): Promise<Page<NewsItem>> {
  const size = pageSize(limit)
  const rows = await db
    .select()
    .from(newsItems)
    .where(olderThan(newsItems.ts, newsItems.id, cursor))
    .orderBy(...newestFirst(newsItems.ts, newsItems.id))
    .limit(size + 1)
  return toPage(rows, size, (item) => item)
}
