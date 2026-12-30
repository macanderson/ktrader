/**
 * Everything the Strategies page shows: what each strategy would have made on
 * Kalshi's prices, how its backtests came out, what the two bots made with it, and
 * which bot it is assigned to. A store that is missing or does not answer leaves its
 * part out and says so in `problems`.
 */
import type { BacktestStats, Rule } from "@ktrader/core"
import { defaultPlan } from "@ktrader/core"
import { paperRunStart } from "@ktrader/core/go-live/paper-run"
import { summarizeDays } from "@ktrader/core/sim/stats"
import {
  bodyHash,
  type CatalogVersion,
  STRATEGIES,
} from "@ktrader/core/strategy/catalog"
import {
  runsByStrategy,
  type RunsOfStrategy,
  tradesADay,
} from "@ktrader/core/strategy/results"
import { listRules, listRuns, listTradeTallies, listTrials } from "@ktrader/db"
import type { Viewer } from "@ktrader/db"
import { readStrategies } from "@ktrader/live/strategies"

import { type BotTools, MOST_TRADES, readBot } from "../api/bot/service"
import { type BotSide, MODES_OF } from "../bot/side"
import type { BotReading } from "../bot/api"
import { logError } from "../../server/log"
import type { StrategyRef } from "./names"

/** What one contract at a time would have made on Kalshi's prices, followed day by day. */
export interface Followed {
  stats: BacktestStats
  from: number
  through: number
  tradesADay: number | null
}

/** The backtests of a rule on the Backtest page. */
export interface Backtested {
  count: number
  /** The newest one. */
  ts: number
  stats: BacktestStats
}

export type Traded = Pick<RunsOfStrategy, "runs" | "newestTs" | "stats">

export interface StrategyRow {
  ref: StrategyRef
  /** Null for a rule that was only ever traded and never given a name. */
  name: string | null
  note: string | null
  rule: Rule
  followed: Followed | null
  backtested: Backtested | null
  traded: Record<BotSide, Traded | null>
  /** The bots that trade it, or will from their next start on. */
  assigned: BotSide[]
}

export interface StrategiesRead {
  strategies: { id: string; name: string; note: string; rows: StrategyRow[] }[]
  /** The owner's saved rules, and rules that a bot traded and that are nowhere else. */
  own: StrategyRow[]
  /** True while the paper bot is on the 90-day run, which any other strategy ends. */
  isPaperRun: boolean
  problems: string[]
}

const DATABASE_PROBLEM =
  "The database did not answer, so your saved rules, the backtests and what the bots traded are missing. Load the page again in a minute."
const STORAGE_PROBLEM =
  "File storage did not answer, so some results are missing. Load the page again in a minute."
const COMMANDS_PROBLEM =
  "The commands of a bot could not be read, so the page cannot say which strategy it trades."

/** Runs and backtests that are looked through. */
const NEWEST = 500

interface FromDatabase {
  saved: { id: string; name: string; rule: Rule }[]
  backtests: Map<string, Backtested>
  runs: Record<BotSide, RunsOfStrategy[]>
}

const NOTHING: FromDatabase = {
  saved: [],
  backtests: new Map(),
  runs: { paper: [], real: [] },
}

async function readDatabase({
  viewer,
  openDb,
}: Pick<BotTools, "viewer" | "openDb">): Promise<FromDatabase> {
  const db = await openDb()
  if (!db) return NOTHING
  const runsOf = async (side: BotSide): Promise<RunsOfStrategy[]> => {
    const modes = MODES_OF[side]
    const [{ rows }, tallies] = await Promise.all([
      listRuns(db, viewer, { limit: NEWEST, modes }),
      Promise.all(
        modes.map((mode) => listTradeTallies(db, viewer, mode, MOST_TRADES))
      ),
    ])
    return runsByStrategy(
      rows.map(({ id, plan, startedTs }) => ({
        id,
        rule: plan.rule,
        startedTs,
      })),
      tallies.flat()
    )
  }
  const [saved, trials, paper, real] = await Promise.all([
    listRules(db, viewer),
    listTrials(db, viewer, { limit: NEWEST }),
    runsOf("paper"),
    runsOf("real"),
  ])
  const backtests = new Map<string, Backtested>()
  // The newest comes first.
  for (const { rule, ts, stats } of trials.rows) {
    const hash = hashOf(rule)
    if (hash === null) continue
    const known = backtests.get(hash)
    backtests.set(
      hash,
      known ? { ...known, count: known.count + 1 } : { count: 1, ts, stats }
    )
  }
  return { saved, backtests, runs: { paper, real } }
}

/** Null for a rule from long ago that this version cannot read. */
function hashOf(rule: Rule): string | null {
  try {
    return bodyHash(rule)
  } catch {
    return null
  }
}

async function readFollowed(
  { store }: Pick<BotTools, "store">,
  viewer: Viewer
): Promise<Map<string, Followed>> {
  const records = await Promise.all(
    (["KXBTC15M", "KXBTCD"] as const).map((series) =>
      readStrategies(store, viewer, series)
    )
  )
  return new Map(
    records.flatMap((record) =>
      record === null
        ? []
        : record.versions.map(({ hash, from, days }) => {
            const stats = summarizeDays(days)
            const { through } = record
            return [
              hash,
              {
                stats,
                from,
                through,
                tradesADay: tradesADay(stats.trades, from, through),
              },
            ]
          })
    )
  )
}

/** What the next start of a bot trades, or the run it is on. Null while nobody can tell. */
function assignedHash(reading: BotReading | null): string | null {
  if (
    reading === null ||
    reading.lost?.includes("plan") ||
    reading.controlProblem === "damaged" ||
    reading.controlProblem === "unreachable"
  )
    return null
  return hashOf((reading.control.plan ?? defaultPlan()).rule)
}

/** `real` and `paper` are the tools of the two bots of one owner. */
export async function readStrategiesPage(
  bots: Record<BotSide, BotTools>
): Promise<StrategiesRead> {
  const problems: string[] = []
  const missing =
    <T>(problem: string, doing: string, instead: T) =>
    (error: unknown): T => {
      logError(doing, error)
      problems.push(problem)
      return instead
    }
  const [found, followed, paper, real] = await Promise.all([
    readDatabase(bots.paper).catch(
      missing(DATABASE_PROBLEM, "reading what the strategies did", NOTHING)
    ),
    readFollowed(bots.paper, bots.paper.viewer).catch(
      missing(
        STORAGE_PROBLEM,
        "reading the results of the strategies",
        new Map<string, Followed>()
      )
    ),
    readBot(bots.paper),
    readBot(bots.real),
  ])
  const readings: Record<BotSide, BotReading | null> = {
    paper: paper.ok ? paper.value : null,
    real: real.ok ? real.value : null,
  }
  const assigned: Record<BotSide, string | null> = {
    paper: assignedHash(readings.paper),
    real: assignedHash(readings.real),
  }
  if (assigned.paper === null || assigned.real === null)
    problems.push(COMMANDS_PROBLEM)

  const rowOf = (
    hash: string | null,
    base: Pick<StrategyRow, "ref" | "name" | "note" | "rule">
  ): StrategyRow => {
    const tradedBy = (side: BotSide): Traded | null =>
      found.runs[side].find((one) => one.hash === hash) ?? null
    return {
      ...base,
      followed: (hash !== null && followed.get(hash)) || null,
      backtested: (hash !== null && found.backtests.get(hash)) || null,
      traded: { paper: tradedBy("paper"), real: tradedBy("real") },
      assigned: (["paper", "real"] as const).filter(
        (side) => hash !== null && assigned[side] === hash
      ),
    }
  }
  const strategies = STRATEGIES.map(({ id, name, note, versions }) => ({
    id,
    name,
    note,
    rows: versions.map((version: CatalogVersion) =>
      rowOf(version.hash, {
        ref: `version:${version.id}`,
        name: version.name,
        note: version.note,
        rule: version.rule,
      })
    ),
  }))
  const known = new Set(
    STRATEGIES.flatMap(({ versions }) => versions.map(({ hash }) => hash))
  )
  const own = found.saved.map(({ id, name, rule }) => {
    const hash = hashOf(rule)
    if (hash !== null) known.add(hash)
    return rowOf(hash, { ref: `saved:${id}`, name, note: null, rule })
  })
  for (const { hash, rule, newestRun } of [
    ...found.runs.real,
    ...found.runs.paper,
  ]) {
    if (known.has(hash)) continue
    known.add(hash)
    own.push(
      rowOf(hash, { ref: `run:${newestRun}`, name: null, note: null, rule })
    )
  }
  return {
    strategies,
    own,
    isPaperRun:
      readings.paper !== null && paperRunStart(readings.paper.control) !== null,
    problems,
  }
}
