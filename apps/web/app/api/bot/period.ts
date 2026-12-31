/** What a bot's trades made between two days, over all its runs: the report behind `bot_report`. */
import {
  mergeTallies,
  tradeOf,
  type TradeStats,
  tradeStats,
} from "@ktrader/core/records/bot-trades"
import {
  type Fall,
  largestFall,
  type Period,
  type PeriodDay,
  periodDays,
  talliesOfPeriod,
} from "@ktrader/core/records/period"
import {
  type TradedPart,
  tradedParts,
} from "@ktrader/core/strategy/traded-parts"
import type { RunMode } from "@ktrader/core/orders"
import { botIdOf, can, listLegTallies, listRuns } from "@ktrader/db"
import { seriesOf } from "@ktrader/kalshi/coins"
import { type ContractChoice, isChosen } from "@ktrader/kalshi/contract-choice"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"

import { logError } from "@/server/log"

import {
  type Answer,
  type BotTools,
  DATABASE_DOWN,
  modeOf,
  MOST_RUNS,
  no,
  NOT_ALLOWED,
  readNoted,
  yes,
} from "./service"

export interface PeriodReport {
  mode: RunMode
  trades: TradeStats
  days: PeriodDay[]
  /** Each strategy on each series with a trade in the period. Together they are `trades`. */
  parts: TradedPart[]
  fall: Fall | null
}

const NO_DATABASE = no(
  503,
  "no_database",
  "No database is connected, so the bot's trades are not written down. Connect one and deploy again."
)

/**
 * Counted from the fills and the results in the database, as `readRecord` counts them. So
 * a report without days has the sums of the whole record.
 */
export async function readPeriodReport(
  { openDb, viewer, store }: BotTools,
  period: Period,
  choice: ContractChoice
): Promise<Answer<PeriodReport>> {
  if (!can(viewer, "practice_bot")) return NOT_ALLOWED
  try {
    const db = await openDb()
    if (!db) return NO_DATABASE
    const mode = await modeOf({ store, viewer })
    const botId = botIdOf(viewer)
    const noted = await readNoted(store)
    const [{ rows: runs }, all] = await Promise.all([
      listRuns(db, viewer, { limit: MOST_RUNS, modes: [mode], botId }),
      listLegTallies(db, viewer, mode, { botId, noted }),
    ])
    const tallies = talliesOfPeriod(all, period).filter(({ ticker }) =>
      isChosen(choice, ticker)
    )
    const trades = mergeTallies(tallies).map(tradeOf)
    return yes({
      mode,
      trades: tradeStats(trades),
      days: periodDays(trades),
      parts: tradedParts({
        ...{ plan: null, defaults: DEFAULT_SERIES, runs, tallies, seriesOf },
      }),
      fall: largestFall(trades),
    })
  } catch (error) {
    logError("reading the bot's trades for a report", error)
    return DATABASE_DOWN
  }
}
