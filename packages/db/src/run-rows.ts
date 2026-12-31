/** What the readers of runs share: whose a run is, and its rules in the shape of today. */
import type { BotPlan, Rule } from "@ktrader/core"
import { BOT_ID_LENGTH, isBotId } from "@ktrader/core/bots/list"
import { NAMED_RUN_LENGTH } from "@ktrader/core/bots/run-id"
import { readRule } from "@ktrader/core/strategy/upgrade"
import { and, eq, gte, like, lt, ne, type SQL, sql } from "drizzle-orm"

import { botRuns } from "./schema"

/**
 * A row with its rule in the shape of today. The hash stays the one of the rule as it
 * was saved. A rule that cannot be read stays as it is: its owner still sees it in the
 * list, and the backtest refuses to run it.
 */
export function inShapeOfToday<T extends { rule: Rule }>(row: T): T {
  const read = readRule(row.rule)
  return read.ok ? { ...row, rule: read.rule } : row
}

/** The plan of a run with every rule in the shape of today. One that cannot be read stays as it is. */
export const planOfRun = (plan: BotPlan): BotPlan =>
  plan.kind === "set"
    ? { ...plan, legs: plan.legs.map(inShapeOfToday) }
    : inShapeOfToday(plan)

/** `botOfRun` as a condition: the runs of one bot of the list. */
export const isOfBot = (botId: string): SQL | undefined =>
  isBotId(botId)
    ? and(
        gte(sql`length(${botRuns.id})`, NAMED_RUN_LENGTH),
        like(botRuns.id, `%${botId}`)
      )
    : and(
        lt(sql`length(${botRuns.id})`, NAMED_RUN_LENGTH),
        botId === "real" ? eq(botRuns.mode, "live") : ne(botRuns.mode, "live")
      )

/** `botOfRun` as a column. The numbers are written out: Postgres takes two parameters for two different columns, and a query can name this one twice. */
export const botIdOfRow = (): SQL<string> => {
  const { id, mode } = botRuns
  const [named, length] = [NAMED_RUN_LENGTH, BOT_ID_LENGTH].map((one) =>
    sql.raw(String(one))
  )
  return sql<string>`case when length(${id}) >= ${named} then right(${id}, ${length}) when ${mode} = 'live' then 'real' else 'paper' end`
}
