/**
 * What the journal page asks Postgres. Every question can wake the database, and
 * the free plan also counts what is sent, so a page should keep the answers for a
 * while instead of asking on every visit.
 *
 * Old days can be packed in the document store and not in Postgres any more. Whoever reads
 * predictions, size classes or orders takes them from there too: `journal-packed.ts`.
 */
import {
  type MarketKind,
  type Micros,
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
  type Column,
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
import { alias } from "drizzle-orm/pg-core"

import type { DocumentStore } from "./blob"
import { isMoment } from "./check"
import type { Db } from "./client"
import {
  allSince,
  inPostgres,
  listPackedDays,
  newestOf,
  type Source,
  withPacked,
} from "./journal-packed"
import { type LeftOut, seriesOfTicker, without } from "./left-out"
import {
  newestFirst,
  olderThan,
  type Page,
  type PageRequest,
  pageSize,
  toPage,
  readCursor,
  writeCursor,
} from "./paging"
import { unlessMissing } from "./refusals"
import { outcomes, predictions, tierResults, whaleOrders } from "./schema"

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

const NO_SPOT = {
  spotPrice: sql<number | null>`null`,
  spotVenue: sql<string | null>`null`,
  spotTs: sql<number | null>`null`,
}

/**
 * Predictions with their results, newest first, up to 5,000 a page.
 *
 * For the scoreboard ask for the `settled` ones without `features`, and use
 * `secondsLeft` to get one per contract instead of one per minute. Collect every
 * page before `joinOutcomes`: it weighs a prediction by how many others there are
 * about the same event.
 *
 * With `series` and without `from` a page can have few rows, or none, and still have a next
 * one: it opens the files of `MOST_OPENED` old days and no more.
 */
export async function listPredictions(
  db: Db,
  store: DocumentStore,
  query: PredictionQuery = {}
): Promise<Page<JournalEntry>> {
  const { to, kind, series, ticker, secondsLeft, cursor } = query
  const size = pageSize(query.limit, 5_000)
  const goesOnBefore =
    series && !query.trades && query.from === undefined
      ? await endOfPage(db, cursor, to)
      : undefined
  const from = query.from ?? goesOnBefore
  const made = alias(predictions, "made")
  const columns = getTableColumns(made)
  const SPOT = {
    spotPrice: sql<number | null>`${made.spotPrice}`,
    spotVenue: sql<string | null>`${made.spotVenue}`,
    spotTs: sql<number | null>`${made.spotTs}`.mapWith(made.spotTs),
  }
  const readWith = (source: Source, spot: typeof NO_SPOT) =>
    db
      .select({
        prediction: {
          ...columns,
          ...spot,
          features:
            query.features === false
              ? sql<number[]>`'{}'::float8[]`
              : columns.features,
        },
        outcome: outcomes,
      })
      .from(source("made"))
      .leftJoin(outcomes, eq(outcomes.ticker, made.ticker))
      .where(
        and(
          olderThan(made.ts, made.ticker, cursor),
          from === undefined ? undefined : gte(made.ts, from),
          to === undefined ? undefined : lt(made.ts, to),
          kind && eq(made.kind, kind),
          series && inArray(made.seriesTicker, [...series]),
          ticker === undefined ? undefined : eq(made.ticker, ticker),
          query.trades ? eq(made.verdict, "trade") : undefined,
          query.settled ? isNotNull(outcomes.ticker) : undefined,
          secondsLeft && madeWith(made, secondsLeft),
          without(query.leftOut, made.seriesTicker, made.closeTs)
        )
      )
      .orderBy(...newestFirst(made.ts, made.ticker))
      .limit(size + 1)
  // A database from before migration 0018 refuses a query that names the columns of the spot price.
  const read = async (source: Source) => {
    const rows = await unlessMissing(readWith(source, SPOT).execute(), "before")
    return rows === "before" ? readWith(source, NO_SPOT) : rows
  }
  const rows = query.trades
    ? await read(inPostgres("predictions"))
    : await newestOf(
        db,
        store,
        "predictions",
        { cursor, size, from, to },
        read,
        ({ prediction }) => ({ ts: prediction.ts, id: prediction.ticker })
      )
  const page = toPage(
    rows.map(({ prediction, outcome }) => ({
      prediction: toPrediction(prediction),
      outcome: outcome && toOutcome(outcome),
    })),
    size,
    ({ prediction: { ts, ticker } }) => ({ ts, id: ticker })
  )
  return page.next === null && goesOnBefore !== undefined
    ? // No ticker comes before "0", so the next page has nothing of this moment again.
      { ...page, next: writeCursor({ ts: goesOnBefore, id: "0" }) }
    : page
}

/** How many old days one page about chosen series opens the files of. Few rows of a day may pass, or none in any. */
const MOST_OPENED = 10

/** Where such a page ends at the latest. Undefined when the days that are left are no more than that. */
async function endOfPage(
  db: Db,
  cursor: PredictionQuery["cursor"],
  to = Infinity
): Promise<number | undefined> {
  const newest = Math.min(readCursor(cursor)?.ts ?? Infinity, to)
  const days = await listPackedDays(db, { to: newest })
  return days.length > MOST_OPENED ? days[MOST_OPENED - 1] : undefined
}

/** Predictions made with this many seconds left. */
const madeWith = (
  { ts, closeTs }: Record<"ts" | "closeTs", Column>,
  { min, max }: { min: number; max: number }
) => sql`extract(epoch from ${closeTs} - ${ts}) between ${min} and ${max}`

/**
 * The prices of the same contract in the minutes after a prediction, oldest first,
 * as `[ts, bid, ask]`. The minute is in the primary key, so only later rows are read.
 * They come from the same source as the prediction. A packed day has them all: picks are
 * scored minutes before a close, and a contract that closes at midnight UTC trades no longer.
 */
const quotesAfter = (
  source: Source,
  { ticker, minute, ts }: Record<"ticker" | "minute" | "ts", Column>
) => sql<[number, Price | null, Price | null][]>`(
  select coalesce(
    json_agg(
      json_build_array((extract(epoch from later.ts) * 1000)::bigint, later.bid, later.ask)
      order by later.ts
    ),
    '[]'
  )
  from ${source("later")}
  where later.ticker = ${ticker}
    and later.minute > ${minute}
    and later.ts > ${ts}
)`

/**
 * The picks whose result is known, for `scorePicks`, each with the prices that
 * were saved after it. One row a pick, with nothing else of the minutes that
 * follow, so that a month of them stays small. Predictions from before picks were
 * saved are not in it.
 */
export async function listSettledPicks(
  db: Db,
  store: DocumentStore,
  {
    from,
    kind,
    series,
    secondsLeft,
    leftOut,
  }: Pick<PredictionQuery, "kind" | "series" | "leftOut"> &
    Required<Pick<PredictionQuery, "from" | "secondsLeft">>
): Promise<SettledPick[]> {
  const made = alias(predictions, "made")
  const { ticker, ts, model, blended, seriesTicker, closeTs } = made
  const rows = await allSince(
    db,
    store,
    "predictions",
    from,
    (source) =>
      db
        .select({
          ticker,
          ts,
          model,
          blended,
          closeTs: outcomes.closeTs,
          settledTs: outcomes.settledTs,
          result: outcomes.result,
          pickFinish: made.pickFinish,
          pickSide: made.pickSide,
          pickBuyUpTo: made.pickBuyUpTo,
          pickSellFrom: made.pickSellFrom,
          pickConfidence: made.pickConfidence,
          quotes: quotesAfter(source, made),
        })
        .from(source("made"))
        .innerJoin(outcomes, eq(outcomes.ticker, ticker))
        .where(
          and(
            gte(ts, from),
            kind && eq(made.kind, kind),
            series && inArray(seriesTicker, [...series]),
            isNotNull(made.pickFinish),
            madeWith(made, secondsLeft),
            without(leftOut, seriesTicker, closeTs)
          )
        )
        .orderBy(ts, ticker),
    (row) => `${row.ticker} ${row.ts}`
  )
  return rows.flatMap(
    ({
      pickFinish,
      pickSide,
      pickBuyUpTo,
      pickSellFrom,
      pickConfidence,
      quotes,
      model: own,
      blended: combined,
      ...row
    }) => {
      const pick = toPick({
        pickFinish,
        pickSide,
        pickBuyUpTo,
        pickSellFrom,
        pickConfidence,
      })
      return pick && own !== null && combined !== null
        ? [
            {
              ...row,
              model: own,
              blended: combined,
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
  spotPrice,
  spotVenue,
  spotTs,
  ...row
}: typeof predictions.$inferSelect): Prediction {
  const made = {
    ...row,
    id: predictionId(row.ticker, row.ts),
    index: indexValue,
    spot:
      spotPrice === null || spotVenue === null || spotTs === null
        ? null
        : { price: spotPrice, venue: spotVenue, ts: spotTs },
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
  store: DocumentStore,
  {
    cursor,
    limit = 30,
    kind,
    leftOut,
  }: PageRequest & { kind?: MarketKind; leftOut?: LeftOut } = {}
): Promise<Page<TierDay>> {
  const asked = Number(cursor)
  const until = cursor && isMoment(asked) ? asked : undefined
  const tiers = alias(tierResults, "tiers")
  const { closeTs } = tiers
  const allowed = without(leftOut, seriesOfTicker(tiers.ticker), closeTs)
  /** When the newest market that counts closed, up to a moment. */
  const newestUntil = async (to?: number): Promise<number | undefined> => {
    const [newest] = await newestOf(
      db,
      store,
      "tierResults",
      { size: 0, to },
      (source) =>
        db
          .select({ closeTs })
          .from(source("tiers"))
          .where(and(to === undefined ? undefined : lte(closeTs, to), allowed))
          .orderBy(desc(closeTs))
          .limit(1),
      (row) => ({ ts: row.closeTs, id: "" })
    )
    return newest?.closeTs
  }
  const newest = await newestUntil(until)
  if (newest === undefined) return { rows: [], next: null }

  const lastDay = newYorkDayStart(newest - 1)
  // From the middle of the day, so that a clock change cannot land it on the wrong side of midnight.
  const from = newYorkDayStart(
    lastDay + DAY_MS / 2 - (pageSize(limit) - 1) * DAY_MS
  )
  const day = sql<string>`to_char((${closeTs} - interval '1 millisecond') at time zone 'America/New_York', 'YYYY-MM-DD')`
  const spent = sql`(${tiers.yes} + ${tiers.no})`
  const total = (value: typeof tiers.yes | typeof tiers.orders) =>
    sql`sum(${value})`.mapWith(Number)
  const measured = sql`filter (where ${tiers.after60s} is not null)`
  const source = await withPacked(db, store, "tierResults", {
    from,
    to: newest,
  })
  const rows = await db
    .select({
      day,
      tier: tiers.tier,
      markets: sql`count(*)`.mapWith(Number),
      orders: total(tiers.orders),
      yes: total(tiers.yes),
      no: total(tiers.no),
      profit: total(tiers.profit),
      after60s: sql<
        number | null
      >`(sum(${tiers.after60s} * ${spent}) ${measured} / nullif(sum(${spent}) ${measured}, 0))::float8`,
    })
    .from(source("tiers"))
    .leftJoin(outcomes, eq(outcomes.ticker, tiers.ticker))
    .where(
      and(
        gt(closeTs, from),
        lte(closeTs, newest),
        kind && eq(outcomes.kind, kind),
        allowed
      )
    )
    .groupBy(day, tiers.tier)
    .orderBy(desc(day), tiers.tier)
  const older = await newestUntil(from)
  return { rows, next: older === undefined ? null : String(from) }
}

/** Orders of the two biggest size classes, newest first. An order in a market in `leftOut` is not listed, whenever it was placed. */
export async function listWhaleOrders(
  db: Db,
  store: DocumentStore,
  {
    cursor,
    limit,
    ticker,
    leftOut,
  }: PageRequest & { ticker?: string; leftOut?: LeftOut } = {}
): Promise<Page<ParentOrder>> {
  const size = pageSize(limit)
  const orders = alias(whaleOrders, "orders")
  const rows = await newestOf(
    db,
    store,
    "whaleOrders",
    { cursor, size },
    (source) =>
      db
        .select(getTableColumns(orders))
        .from(source("orders"))
        .where(
          and(
            olderThan(orders.ts, orders.id, cursor),
            ticker === undefined ? undefined : eq(orders.ticker, ticker),
            without(
              leftOut,
              seriesOfTicker(orders.ticker),
              sql`(${orders.ts} + ${orders.msToClose} * interval '1 millisecond')`
            )
          )
        )
        .orderBy(...newestFirst(orders.ts, orders.id))
        .limit(size + 1),
    (order) => order
  )
  return toPage(rows, size, (order) => order)
}
