/** What a bot's trades made between two days, over all its runs: the report behind `bot_report` and the Bot page. */
import {
  type BotTrade,
  mergeTallies,
  tradeOf,
  tradeStats,
} from "@ktrader/core/records/bot-trades"
import {
  isDay,
  largestFall,
  type Period,
  periodDays,
  talliesOfPeriod,
} from "@ktrader/core/records/period"
import type { LegTally } from "@ktrader/core/strategy/run-legs"
import { tradedParts } from "@ktrader/core/strategy/traded-parts"
import { botIdOf, can, listLegTallies, listRuns } from "@ktrader/db"
import { seriesOf } from "@ktrader/kalshi/coins"
import { type ContractChoice, isChosen } from "@ktrader/kalshi/contract-choice"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"

import type { PeriodReport } from "@/app/bot/api"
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

/** The two days that somebody asks for. Null is no end on that side. */
export function askedPeriod(
  from: string | null,
  to: string | null
): Answer<Period> {
  for (const day of [from, to])
    if (day !== null && !isDay(day))
      return no(400, "bad_request", `There is no day ${day.slice(0, 40)}.`)
  if (from !== null && to !== null && from > to)
    return no(
      400,
      "bad_request",
      `The first day, ${from}, is after the last day, ${to}. Swap them.`
    )
  return yes({ from, to })
}

const NO_DATABASE = no(
  503,
  "no_database",
  "No database is connected, so the bot's trades are not written down. Connect one and deploy again."
)

/** What a bot traded between two days, over all its runs. */
export interface PeriodTrades {
  mode: PeriodReport["mode"]
  runs: Awaited<ReturnType<typeof listRuns>>["rows"]
  /** The fills of the period and of the chosen contracts, by the strategy that sent the order. */
  tallies: LegTally[]
  /** The same, one trade for each market. */
  trades: BotTrade[]
  /** Every series the bot traded, whatever was asked for. */
  series: string[]
}

/**
 * Counted from the fills and the results in the database, as `readRecord` counts them. So
 * a report without days has the sums of the whole record.
 */
export async function readPeriodTrades(
  { openDb, viewer, store }: BotTools,
  period: Period,
  choice: ContractChoice
): Promise<Answer<PeriodTrades>> {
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
    return yes({
      ...{ mode, runs, tallies },
      trades: mergeTallies(tallies).map(tradeOf),
      series: [...new Set(all.map(({ ticker }) => seriesOf(ticker)))].sort(),
    })
  } catch (error) {
    logError("reading the bot's trades of a period", error)
    return DATABASE_DOWN
  }
}

export async function readPeriodReport(
  tools: BotTools,
  period: Period,
  choice: ContractChoice
): Promise<Answer<PeriodReport>> {
  const read = await readPeriodTrades(tools, period, choice)
  if (!read.ok) return read
  const { mode, runs, tallies, trades, series } = read.value
  return yes({
    mode,
    trades: tradeStats(trades),
    days: periodDays(trades),
    parts: tradedParts({
      ...{ plan: null, defaults: DEFAULT_SERIES, runs, tallies, seriesOf },
    }),
    fall: largestFall(trades),
    series,
  })
}
