/**
 * The runs of the bots as they wrote them down, for the check of their profit against
 * Kalshi's results (`@ktrader/core/records/books-profit`): the profit curve and the fills.
 */
import type { RunMode } from "@ktrader/core"
import type { MarketBooks } from "@ktrader/core/records/books-check"
import type { RunBooks } from "@ktrader/core/records/books-profit"
import { and, asc, eq, exists, gt, gte, inArray, lte, max } from "drizzle-orm"
import type { SQLWrapper } from "drizzle-orm"

import type { Db } from "./client"
import { chunks, ROWS_AT_ONCE } from "./rows"
import { botEquity, botFills, botRuns } from "./schema"
import type { Viewer } from "./viewer"

/** What `listRunBooks` reads. */
export interface RunSpan {
  /** Where the look at the day before the first one ended. What a run wrote down up to then was compared there. */
  lookedTs: number
  /** How long before its last word up to `lookedTs` the books of a run begin: as long as a result may take. */
  backMs: number
  /** The markets that the runs may have traded. */
  markets: readonly Pick<MarketBooks, "ticker" | "closeTs">[]
}

/**
 * Every run of this kind that may have something to compare, the oldest first: those that
 * wrote something after `lookedTs`, and those with a fill on a market that was open less
 * than `backMs` before it.
 *
 * The comparison of a run begins at its last word up to `lookedTs`, so every market that
 * may have been without a result at that word has to be there. For a bot that was up that
 * is a moment ago. One that was down for days books on its return what ended meanwhile, and
 * for that its books begin days earlier.
 */
export async function listRunBooks(
  db: Db,
  { userId }: Viewer,
  mode: RunMode,
  { lookedTs, backMs, markets }: RunSpan
): Promise<RunBooks[]> {
  const closedAfter = (ts: number): string[] =>
    markets.flatMap(({ ticker, closeTs }) =>
      closeTs === null || closeTs >= ts ? [ticker] : []
    )
  const { id, startedTs, endedTs } = botRuns
  const runs = new Map<string, Omit<RunBooks, "curve" | "fills">>()
  const addRuns = async (rows: SQLWrapper): Promise<void> => {
    const some = await db
      .select({ runId: id, startedTs, endedTs })
      .from(botRuns)
      .where(
        and(eq(botRuns.userId, userId), eq(botRuns.mode, mode), exists(rows))
      )
    for (const run of some) runs.set(run.runId, run)
  }
  const pointsOf = (runId: string | typeof id) =>
    and(eq(botEquity.userId, userId), eq(botEquity.runId, runId))
  const fillsOf = (runId: string | typeof id, tickers: string[]) =>
    and(
      eq(botFills.userId, userId),
      eq(botFills.runId, runId),
      inArray(botFills.ticker, tickers)
    )
  const { ts: at, pnl } = botEquity
  await addRuns(
    db
      .select({ at })
      .from(botEquity)
      .where(and(pointsOf(id), gt(at, lookedTs)))
  )
  for (const some of chunks(closedAfter(lookedTs - backMs), ROWS_AT_ONCE))
    await addRuns(
      db.select({ id: botFills.id }).from(botFills).where(fillsOf(id, some))
    )

  const found: RunBooks[] = []
  for (const run of runs.values()) {
    const [last] = await db
      .select({ ts: max(at) })
      .from(botEquity)
      .where(and(pointsOf(run.runId), lte(at, lookedTs)))
    // A run without a word up to then began later, and all of it is new.
    const from = last?.ts ? last.ts - backMs : run.startedTs
    const curve = await db
      .select({ ts: at, pnl })
      .from(botEquity)
      .where(and(pointsOf(run.runId), gte(at, from)))
      .orderBy(asc(at))
    const { ticker, ts, book, price, qty, fee } = botFills
    const fills: RunBooks["fills"][number][] = []
    for (const some of chunks(closedAfter(from), ROWS_AT_ONCE)) {
      const rows = await db
        .select({ ticker, ts, book, price, qty, fee })
        .from(botFills)
        .where(fillsOf(run.runId, some))
      fills.push(...rows)
    }
    found.push({ ...run, curve, fills })
  }
  return found.sort((a, b) => a.startedTs - b.startedTs)
}
