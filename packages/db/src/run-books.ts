/**
 * The runs of a bot as it wrote them down, for the check of their profit against Kalshi's
 * results (`@ktrader/core/records/books-profit`): the profit curve and the fills.
 */
import type { RunMode } from "@ktrader/core"
import type { RunBooks } from "@ktrader/core/records/books-profit"
import { and, asc, eq, gte, inArray, sql } from "drizzle-orm"

import type { Db } from "./client"
import { chunks, ROWS_AT_ONCE } from "./rows"
import { botEquity, botFills, botRuns } from "./schema"
import type { Viewer } from "./viewer"

/**
 * Every run of this kind that has a fill on one of these markets, the oldest first.
 *
 * @param fromTs Where the curve begins. The last point before it comes along, because a
 * run that has ended may have written its last word long ago.
 * @param tickers The markets that had not closed at `fromTs`.
 */
export async function listRunBooks(
  db: Db,
  { userId }: Viewer,
  mode: RunMode,
  fromTs: number,
  tickers: readonly string[]
): Promise<RunBooks[]> {
  const { runId, ticker, ts, book, price, qty, fee } = botFills
  const { startedTs, endedTs } = botRuns
  const runs = new Map<
    string,
    RunBooks & { fills: RunBooks["fills"][number][] }
  >()
  for (const some of chunks(tickers, ROWS_AT_ONCE)) {
    const rows = await db
      .select({
        ...{ runId, startedTs, endedTs },
        fill: { ticker, ts, book, price, qty, fee },
      })
      .from(botFills)
      .innerJoin(
        botRuns,
        and(eq(botRuns.userId, botFills.userId), eq(botRuns.id, runId))
      )
      .where(
        and(
          eq(botFills.userId, userId),
          eq(botRuns.mode, mode),
          inArray(ticker, some)
        )
      )
    for (const { fill, ...run } of rows) {
      const known = runs.get(run.runId)
      if (known) known.fills.push(fill)
      else runs.set(run.runId, { ...run, curve: [], fills: [fill] })
    }
  }
  const found: RunBooks[] = []
  for (const run of runs.values()) {
    const { ts: at, pnl } = botEquity
    const own = and(
      eq(botEquity.userId, userId),
      eq(botEquity.runId, run.runId)
    )
    const from = sql.param(fromTs, at)
    const last = db
      .select({ ts: sql`max(${at})` })
      .from(botEquity)
      .where(and(own, sql`${at} < ${from}`))
    const curve = await db
      .select({ ts: at, pnl })
      .from(botEquity)
      .where(and(own, gte(at, sql`coalesce((${last}), ${from})`)))
      .orderBy(asc(at))
    found.push({ ...run, curve })
  }
  return found.sort((a, b) => a.startedTs - b.startedTs)
}
