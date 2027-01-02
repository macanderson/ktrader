/**
 * What a statement reads from the database: every fill that ktrader booked in one mode with
 * the run and the order it belongs to, how the markets ended, and what became of the orders.
 *
 * On paper these fills are the account. With real money Kalshi's own list is, and these only
 * say which bot and which strategy placed an order. Runs that were deleted are in neither.
 */
import { endingAt } from "@ktrader/core"
import type { BotPlan, RunMode } from "@ktrader/core"
import type { OrderTally } from "@ktrader/core/records/bot-trades"
import type {
  LedgerFill,
  MarketEnd,
} from "@ktrader/core/records/statement-cash"
import { and, asc, eq, gte, lt, sql } from "drizzle-orm"

import type { Db } from "./client"
import { paidMarketsOf } from "./payouts"
import type { PaidMarket } from "./payouts"
import { planOfRun } from "./run-rows"
import { botFills, botOrders, botRuns, outcomes } from "./schema"
import type { Viewer } from "./viewer"

export interface BookedFill extends Omit<
  LedgerFill,
  "by" | "subaccount" | "bot" | "strategy"
> {
  runId: string
  /** The bot's own name for the order. It holds the run, the strategy and the market. */
  clientId: string
}

export interface BookedRun {
  id: string
  plan: BotPlan
  startedTs: number
}

export interface BookedFills {
  /** The oldest first. */
  fills: BookedFill[]
  /** How the markets ended whose result is known. */
  ends: Record<string, MarketEnd>
  runs: BookedRun[]
}

/** @param noted The payouts that are not in the database yet (`notedMarkets`). */
export async function listBookedFills(
  db: Db,
  { userId }: Viewer,
  mode: RunMode,
  noted: ReadonlyMap<string, PaidMarket> = new Map()
): Promise<BookedFills> {
  const { runId, clientId, orderId, ticker } = botFills
  const { id, book, price, qty, fee, maker, ts } = botFills
  const isOfRun = and(
    eq(botRuns.userId, botFills.userId),
    eq(botRuns.id, runId)
  )
  const isAsked = and(eq(botFills.userId, userId), eq(botRuns.mode, mode))
  const runs = await db
    .select({
      id: botRuns.id,
      plan: botRuns.plan,
      startedTs: botRuns.startedTs,
    })
    .from(botRuns)
    .where(and(eq(botRuns.userId, userId), eq(botRuns.mode, mode)))
    .orderBy(asc(botRuns.startedTs))
  const fills = await db
    .select({
      ...{ id, orderId, clientId, runId, ticker },
      ...{ book, price, qty, fee, maker, ts },
    })
    .from(botFills)
    .innerJoin(botRuns, isOfRun)
    .where(isAsked)
    .orderBy(asc(ts), asc(id))
  const markets = await db
    .selectDistinct({
      ticker,
      result: outcomes.result,
      closeTs: outcomes.closeTs,
    })
    .from(botFills)
    .innerJoin(botRuns, isOfRun)
    .leftJoin(outcomes, eq(outcomes.ticker, ticker))
    .where(isAsked)
  const paid = await paidMarketsOf(
    db,
    markets.flatMap((one) => (one.result === null ? [one.ticker] : []))
  )
  const ends: Record<string, MarketEnd> = {}
  for (const one of markets) {
    const between = noted.get(one.ticker) ?? paid.get(one.ticker)
    if (one.result !== null && one.closeTs !== null)
      ends[one.ticker] = { result: one.result, ts: one.closeTs }
    else if (between)
      ends[one.ticker] = {
        result: endingAt(between.payout),
        ts: between.closeTs,
      }
  }
  return {
    fills,
    ends,
    runs: runs.map((run) => ({ ...run, plan: planOfRun(run.plan) })),
  }
}

/** What became of the orders of each run that were sent from `fromTs` up to `toTs`. */
export function listSentOrders(
  db: Db,
  { userId }: Viewer,
  mode: RunMode,
  { fromTs, toTs }: { fromTs: number; toTs: number }
): Promise<(OrderTally & { runId: string })[]> {
  const { runId, status, qty, filledQty, createdTs } = botOrders
  const isOpen = sql`${status} in ('pending', 'resting', 'unknown')`
  const count = (where: ReturnType<typeof sql>) =>
    sql`count(*) filter (where ${where})`.mapWith(Number)
  return db
    .select({
      runId,
      sent: sql`count(*)`.mapWith(Number),
      filled: count(sql`not ${isOpen} and ${filledQty} = ${qty}`),
      partly: count(
        sql`not ${isOpen} and ${filledQty} > 0 and ${filledQty} < ${qty}`
      ),
      unfilled: count(sql`not ${isOpen} and ${filledQty} = 0`),
      open: count(isOpen),
      qty: sql`sum(${qty})`.mapWith(Number),
      filledQty: sql`sum(${filledQty})`.mapWith(Number),
    })
    .from(botOrders)
    .innerJoin(
      botRuns,
      and(eq(botRuns.userId, botOrders.userId), eq(botRuns.id, runId))
    )
    .where(
      and(
        eq(botOrders.userId, userId),
        eq(botRuns.mode, mode),
        gte(createdTs, fromTs),
        lt(createdTs, toTs)
      )
    )
    .groupBy(runId)
}
