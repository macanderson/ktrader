/**
 * What a contract paid on a market that Kalshi settled at a value between yes and no.
 *
 * Such a market has a table of its own. Every reader of `outcomes` scores odds and
 * picks against the side that won, and here no side did.
 *
 * A payout is noted in the document store first and copied into the table with the
 * journal. It stays noted until the table has it, also while the database does not
 * have that table yet. Whoever shows what a trade made reads both.
 */
import type { Price } from "@ktrader/core"
import { inArray, sql } from "drizzle-orm"

import type { DocumentStore } from "./blob"
import { type Check, isId, isMoment, isPrice, listOf, shape } from "./check"
import type { Db } from "./client"
import { jsonDocument, updateDocument } from "./documents"
import { chunks, incoming, ROWS_AT_ONCE } from "./rows"
import { marketPayouts } from "./schema"

export interface MarketPayout {
  ticker: string
  eventTicker: string
  seriesTicker: string
  closeTs: number
  /** What one YES contract paid. A NO contract got $1 less it. */
  payout: Price
  /** When we learned of it. */
  settledTs: number
}

const isBetween: Check<Price> = (value): value is Price =>
  isPrice(value) && value > 0 && value < 10_000

const isPayouts = listOf(
  shape<MarketPayout>({
    ticker: isId,
    eventTicker: isId,
    seriesTicker: isId,
    closeTs: isMoment,
    payout: isBetween,
    settledTs: isMoment,
  })
)

const document = jsonDocument<MarketPayout[]>(
  "journal-payouts.json",
  (saved) => (isPayouts(saved) ? saved : null)
)

/** Notes what these markets paid. The newest word on a market counts. */
export async function notePayouts(
  store: DocumentStore,
  payouts: readonly MarketPayout[]
): Promise<void> {
  if (payouts.length === 0) return
  const tickers = new Set(payouts.map(({ ticker }) => ticker))
  await updateDocument(store, document, (saved) => [
    ...(saved ?? []).filter(({ ticker }) => !tickers.has(ticker)),
    ...payouts,
  ])
}

/** What one market paid, and when it closed. */
export type PaidMarket = Pick<MarketPayout, "payout" | "closeTs">

/** What is noted and not in the database yet, by ticker. One small read. */
export async function notedMarkets(
  store: DocumentStore
): Promise<ReadonlyMap<string, PaidMarket>> {
  const { value } = await document.load(store)
  return new Map((value ?? []).map((one) => [one.ticker, one]))
}

/** The same with nothing but the price. */
export const notedPayouts = async (
  store: DocumentStore
): Promise<ReadonlyMap<string, Price>> => pricesOf(await notedMarkets(store))

/** The same for who says what is missing: null when the note is there and cannot be used. The other readers take a damaged note for an empty one. */
export async function readNotedPayouts(
  store: DocumentStore
): Promise<ReadonlyMap<string, Price> | null> {
  const { value, etag } = await document.load(store)
  if (value === null && etag !== null) return null
  return pricesOf(new Map((value ?? []).map((one) => [one.ticker, one])))
}

const pricesOf = (
  markets: ReadonlyMap<string, PaidMarket>
): ReadonlyMap<string, Price> =>
  new Map([...markets].map(([ticker, { payout }]) => [ticker, payout]))

/**
 * False for a database from before migration 0011. This asks first, because a query
 * for a table that is missing would end the transaction it is in.
 */
async function hasTable(db: Db): Promise<boolean> {
  const found = await db
    .select({ name: sql<string>`tablename` })
    .from(sql`pg_tables`)
    .where(sql`schemaname = 'ktrader' and tablename = 'market_payouts'`)
  return found.length > 0
}

/** Copies what is noted into the database, and then forgets it here. Without the table the notes wait. */
export async function copyPayouts(store: DocumentStore, db: Db): Promise<void> {
  const { value } = await document.load(store)
  if (!value || value.length === 0) return
  if (!(await hasTable(db))) return
  for (const rows of chunks(value, ROWS_AT_ONCE))
    await db
      .insert(marketPayouts)
      .values(rows)
      .onConflictDoUpdate({
        target: marketPayouts.ticker,
        set: incoming(marketPayouts),
        setWhere: sql`excluded.settled_ts > ${marketPayouts.settledTs}`,
      })
  // One that was noted anew meanwhile is another note, and it stays.
  const copied = new Set(value.map((one) => JSON.stringify(one)))
  await updateDocument(store, document, (saved) =>
    (saved ?? []).filter((one) => !copied.has(JSON.stringify(one)))
  )
}

/** What these markets paid, as far as the database knows. */
export async function paidMarketsOf(
  db: Db,
  tickers: readonly string[]
): Promise<ReadonlyMap<string, PaidMarket>> {
  if (tickers.length === 0 || !(await hasTable(db))) return new Map()
  const { ticker, payout, closeTs } = marketPayouts
  const rows = await db
    .select({ ticker, payout, closeTs })
    .from(marketPayouts)
    .where(inArray(ticker, [...tickers]))
  return new Map(rows.map((row) => [row.ticker, row]))
}

/** The same with nothing but the price. */
export const payoutsOf = async (
  db: Db,
  tickers: readonly string[]
): Promise<ReadonlyMap<string, Price>> =>
  pricesOf(await paidMarketsOf(db, tickers))
