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
  type Price,
  type SavedPick,
  type SizeTier,
} from "@ktrader/core"
import type { SettledPick } from "@ktrader/core/learning/picks"
import { predictionId } from "@ktrader/core/records/prediction"
import {
  and,
  desc,
  eq,
  getTableColumns,
  gt,
  gte,
  inArray,
  isNotNull,
  lt,
  lte,
  sql,
} from "drizzle-orm"

import { isMoment } from "./check"
import type { Db } from "./client"
import { type LeftOut, seriesOfTicker, without } from "./left-out"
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

export interface PredictionQuery extends PageRequest {
  /** When they were made, in epoch ms: from (inclusive) to (exclusive). */
  from?: number
  to?: number
  kind?: MarketKind
  /** Only those about contracts of these series. Left out: of every series. */
  series?: readonly string[]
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
  const { from, to, kind, series, ticker, secondsLeft } = query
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
        series && inArray(predictions.seriesTicker, [...series]),
        ticker === undefined ? undefined : eq(predictions.ticker, ticker),
        query.trades ? eq(predictions.verdict, "trade") : undefined,
        query.settled ? isNotNull(outcomes.ticker) : undefined,
        secondsLeft && madeWith(secondsLeft),
        without(query.leftOut, predictions.seriesTicker, predictions.closeTs)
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

/** Predictions made with this many seconds left. */
const madeWith = ({ min, max }: { min: number; max: number }) =>
  sql`extract(epoch from ${predictions.closeTs} - ${predictions.ts}) between ${min} and ${max}`

/**
 * The prices of the same contract in the minutes after a prediction, oldest first,
 * as `[ts, bid, ask]`. The minute is in the primary key, so only later rows are read.
 */
const quotesAfter = sql<[number, Price | null, Price | null][]>`(
  select coalesce(
    json_agg(
      json_build_array((extract(epoch from later.ts) * 1000)::bigint, later.bid, later.ask)
      order by later.ts
    ),
    '[]'
  )
  from ${predictions} as later
  where later.ticker = ${predictions.ticker}
    and later.minute > ${predictions.minute}
    and later.ts > ${predictions.ts}
)`

/**
 * The picks whose result is known, for `scorePicks`, each with the prices that
 * were saved after it. One row a pick, with nothing else of the minutes that
 * follow, so that a month of them stays small. Predictions from before picks were
 * saved are not in it.
 */
export async function listSettledPicks(
  db: Db,
  {
    from,
    kind,
    series,
    secondsLeft,
    leftOut,
  }: Pick<PredictionQuery, "kind" | "series" | "leftOut"> &
    Required<Pick<PredictionQuery, "from" | "secondsLeft">>
): Promise<SettledPick[]> {
  const { ticker, ts, model, blended, seriesTicker, closeTs } = predictions
  const rows = await db
    .select({
      ticker,
      ts,
      model,
      blended,
      closeTs: outcomes.closeTs,
      settledTs: outcomes.settledTs,
      result: outcomes.result,
      pickFinish: predictions.pickFinish,
      pickSide: predictions.pickSide,
      pickBuyUpTo: predictions.pickBuyUpTo,
      pickSellFrom: predictions.pickSellFrom,
      pickConfidence: predictions.pickConfidence,
      quotes: quotesAfter,
    })
    .from(predictions)
    .innerJoin(outcomes, eq(outcomes.ticker, ticker))
    .where(
      and(
        gte(ts, from),
        kind && eq(predictions.kind, kind),
        series && inArray(seriesTicker, [...series]),
        isNotNull(predictions.pickFinish),
        madeWith(secondsLeft),
        without(leftOut, seriesTicker, closeTs)
      )
    )
    .orderBy(ts, ticker)
  return rows.flatMap(
    ({
      pickFinish,
      pickSide,
      pickBuyUpTo,
      pickSellFrom,
      pickConfidence,
      quotes,
      ...row
    }) => {
      const pick = toPick({
        pickFinish,
        pickSide,
        pickBuyUpTo,
        pickSellFrom,
        pickConfidence,
      })
      return pick
        ? [
            {
              ...row,
              pick,
              quotes: quotes.map(([at, bid, ask]) => ({ ts: at, bid, ask })),
            },
          ]
        : []
    }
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
  pickFinish,
  pickSide,
  pickBuyUpTo,
  pickSellFrom,
  pickConfidence,
  ...row
}: typeof predictions.$inferSelect): Prediction {
  const made = {
    ...row,
    id: predictionId(row.ticker, row.ts),
    index: indexValue,
    pick: toPick({
      pickFinish,
      pickSide,
      pickBuyUpTo,
      pickSellFrom,
      pickConfidence,
    }),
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

/** The pick of one row. Null in rows from before picks were saved. */
const toPick = ({
  pickFinish: finish,
  pickSide: side,
  pickBuyUpTo: buyUpTo,
  pickSellFrom: sellFrom,
  pickConfidence: confidence,
}: Pick<
  typeof predictions.$inferSelect,
  "pickFinish" | "pickSide" | "pickBuyUpTo" | "pickSellFrom" | "pickConfidence"
>): SavedPick | null =>
  finish === null || side === null || confidence === null
    ? null
    : { finish, side, buyUpTo, sellFrom, confidence }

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
 * page can be empty and still have a next one. Markets in `leftOut` are in no day
 * and no page begins with them.
 */
export async function listTierDays(
  db: Db,
  {
    cursor,
    limit = 30,
    kind,
    leftOut,
  }: PageRequest & { kind?: MarketKind; leftOut?: LeftOut } = {}
): Promise<Page<TierDay>> {
  const until = Number(cursor)
  const allowed = without(
    leftOut,
    seriesOfTicker(tierResults.ticker),
    tierResults.closeTs
  )
  const [newest] = await db
    .select({ closeTs: tierResults.closeTs })
    .from(tierResults)
    .where(
      and(
        cursor && isMoment(until) ? lte(tierResults.closeTs, until) : undefined,
        allowed
      )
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
        kind && eq(outcomes.kind, kind),
        allowed
      )
    )
    .groupBy(day, tierResults.tier)
    .orderBy(desc(day), tierResults.tier)
  const older = await db
    .select({ closeTs: tierResults.closeTs })
    .from(tierResults)
    .where(and(lte(tierResults.closeTs, from), allowed))
    .limit(1)
  return { rows, next: older.length > 0 ? String(from) : null }
}

/** Orders of the two biggest size classes, newest first. An order in a market in `leftOut` is not listed, whenever it was placed. */
export async function listWhaleOrders(
  db: Db,
  {
    cursor,
    limit,
    ticker,
    leftOut,
  }: PageRequest & { ticker?: string; leftOut?: LeftOut } = {}
): Promise<Page<ParentOrder>> {
  const size = pageSize(limit)
  const rows = await db
    .select()
    .from(whaleOrders)
    .where(
      and(
        olderThan(whaleOrders.ts, whaleOrders.id, cursor),
        ticker === undefined ? undefined : eq(whaleOrders.ticker, ticker),
        without(
          leftOut,
          seriesOfTicker(whaleOrders.ticker),
          sql`(${whaleOrders.ts} + ${whaleOrders.msToClose} * interval '1 millisecond')`
        )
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
