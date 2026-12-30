/**
 * Everything the Strategies page shows: what each strategy would have made on
 * Kalshi's prices, how its backtests came out, what the two bots made with it, and
 * which bot it is assigned to. A store that is missing or does not answer leaves its
 * part out and says so in `problems`.
 */
import type { BacktestStats, Rule } from "@ktrader/core"
import { isBotSilent, ruleOf } from "@ktrader/core"
import { paperRunStart } from "@ktrader/core/go-live/paper-run"
import { summarizeDays } from "@ktrader/core/sim/stats"
import {
  bodyHash,
  type CatalogVersion,
  findVersion,
  STRATEGIES,
  versionName,
} from "@ktrader/core/strategy/catalog"
import { liveByStrategy, liveStats } from "@ktrader/core/strategy/compare"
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
import type { RunMoney } from "../../lib/backtest/api"
import { readRecord } from "../../lib/backtest/server/record"
import { logError } from "../../server/log"
import { NEWEST_TRIALS, type StrategyRef } from "./names"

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
  id: string
  datasetId: string
  ts: number
  rule: Rule
  stats: BacktestStats
  /** How often it traded on the days of that test. Null when those days are not known. */
  tradesADay: number | null
  /** What a sum of money became in it. Null for a run from before that was worked out. */
  account: RunMoney | null
}

export interface Traded extends Pick<
  RunsOfStrategy,
  "runs" | "newestTs" | "stats"
> {
  /** The same trades in the numbers of a test: the average for one contract, and how far it can be off. */
  each: BacktestStats
  /** How often it traded while its runs were on. Null before they add up to a day. */
  tradesADay: number | null
}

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
  /** The bots whose run under way trades it. */
  trading: BotSide[]
}

export interface StrategiesRead {
  strategies: { id: string; name: string; note: string; rows: StrategyRow[] }[]
  /** The owner's saved rules, and rules that a bot traded or was given and that are nowhere else. */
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

/** Runs that are looked through. */
const NEWEST = 500
const DAY = 86_400_000

interface FromDatabase {
  saved: { id: string; name: string; rule: Rule }[]
  backtests: Map<string, Backtested>
  runs: Record<BotSide, (RunsOfStrategy & Traded)[]>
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
  const runsOf = async (
    side: BotSide
  ): Promise<FromDatabase["runs"]["real"]> => {
    const modes = MODES_OF[side]
    const [{ rows }, tallies] = await Promise.all([
      listRuns(db, viewer, { limit: NEWEST, modes }),
      Promise.all(
        modes.map((mode) => listTradeTallies(db, viewer, mode, MOST_TRADES))
      ),
    ])
    // A run of several strategies stands under its first one.
    const runs = rows.map(({ plan, ...run }) => ({
      ...run,
      rule: ruleOf({ plan }),
    }))
    const each = liveByStrategy(runs, tallies.flat())
    return runsByStrategy(runs, tallies.flat()).map((one) => {
      const on = runs
        .filter(({ rule }) => hashOf(rule) === one.hash)
        .reduce(
          (sum, { startedTs, endedTs, updatedTs }) =>
            sum + Math.max(0, (endedTs ?? updatedTs) - startedTs),
          0
        )
      const { settled, waiting } = one.stats
      return {
        ...one,
        each: each.get(one.hash) ?? liveStats([]),
        tradesADay: on < DAY ? null : tradesADay(settled + waiting, 0, on),
      }
    })
  }
  const [saved, trials, paper, real] = await Promise.all([
    listRules(db, viewer),
    listTrials(db, viewer, { limit: NEWEST_TRIALS }),
    runsOf("paper"),
    runsOf("real"),
  ])
  const backtests = new Map<string, Backtested>()
  // The newest comes first.
  for (const { id, datasetId, rule, ts, stats } of trials.rows) {
    const hash = hashOf(rule)
    if (hash === null) continue
    const known = backtests.get(hash)
    backtests.set(
      hash,
      known
        ? { ...known, count: known.count + 1 }
        : {
            count: 1,
            id,
            datasetId,
            ts,
            rule,
            stats,
            tradesADay: null,
            account: null,
          }
    )
  }
  return { saved, backtests, runs: { paper, real } }
}

/** The same backtests with what only the record of runs in file storage knows. */
async function withRecord(
  { store, viewer }: Pick<BotTools, "store" | "viewer">,
  backtests: FromDatabase["backtests"]
): Promise<FromDatabase["backtests"]> {
  const datasets = new Set(
    Array.from(backtests.values(), ({ datasetId }) => datasetId)
  )
  const records = await Promise.all(
    Array.from(datasets, (id) => readRecord(store, viewer, id))
  )
  const runs = new Map(
    records.flatMap((record) =>
      record === "damaged"
        ? []
        : record.runs.map((run) => [run.id, run] as const)
    )
  )
  return new Map(
    Array.from(backtests, ([hash, one]) => {
      const run = runs.get(one.id)
      return [
        hash,
        run
          ? {
              ...one,
              tradesADay: tradesADay(one.stats.trades, run.from, run.to),
              account: (run.end?.kind === "result" && run.end.account) || null,
            }
          : one,
      ]
    })
  )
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
    reading.controlProblem === "damaged" ||
    reading.controlProblem === "unreachable"
  )
    return null
  return hashOf(ruleOf(reading.control))
}

/** The strategy that the run under way trades. Null while none is. */
function tradedHash(reading: BotReading | null): string | null {
  const status = reading?.status
  if (
    !reading ||
    !status ||
    status.state !== "running" ||
    isBotSilent(status.heartbeatTs, reading.now)
  )
    return null
  // An older bot does not say which strategy its run trades.
  return status.strategy ?? assignedHash(reading)
}

/** One strategy where it does not stand under its name, with what its page and its buttons need. */
export interface StrategyResult {
  /** "Learned odds 2: every minute". */
  title: string
  row: StrategyRow
  isPaperRun: boolean
  problems: string[]
}

interface Everything extends StrategiesRead {
  /** Every row by the `bodyHash` of its rule. A rule that is listed twice has its first row here. */
  byHash: Map<string, StrategyRow>
  /** What each bot trades, or will from its next start on. */
  assigned: Record<BotSide, string | null>
}

const titleOf = ({ ref, name }: StrategyRow): string => {
  const version = ref.startsWith("version:")
    ? findVersion(ref.slice("version:".length))
    : null
  return version ? versionName(version) : (name ?? "A rule of your own")
}

export async function readStrategiesPage(
  bots: Record<BotSide, BotTools>
): Promise<StrategiesRead> {
  const { strategies, own, isPaperRun, problems } = await readEverything(bots)
  return { strategies, own, isPaperRun, problems }
}

/**
 * The strategy with this `bodyHash`, or the one that a bot trades. Null when nothing is
 * known about it: nobody saved it, tested it or traded it.
 */
export async function readStrategyResult(
  bots: Record<BotSide, BotTools>,
  which: { hash: string } | { bot: BotSide }
): Promise<StrategyResult | null> {
  const { byHash, assigned, isPaperRun, problems } = await readEverything(bots)
  const hash = "bot" in which ? assigned[which.bot] : which.hash
  const row = hash === null ? undefined : byHash.get(hash)
  return row ? { title: titleOf(row), row, isPaperRun, problems } : null
}

/** `real` and `paper` are the tools of the two bots of one owner. */
async function readEverything(
  bots: Record<BotSide, BotTools>
): Promise<Everything> {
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
  const trading: Record<BotSide, string | null> = {
    paper: tradedHash(readings.paper),
    real: tradedHash(readings.real),
  }
  if (assigned.paper === null || assigned.real === null)
    problems.push(COMMANDS_PROBLEM)
  const backtests = await withRecord(bots.paper, found.backtests).catch(
    missing(STORAGE_PROBLEM, "reading the record of backtests", found.backtests)
  )

  const rowOf = (
    hash: string | null,
    base: Pick<StrategyRow, "ref" | "name" | "note" | "rule">
  ): StrategyRow => {
    const tradedBy = (side: BotSide): Traded | null =>
      found.runs[side].find((one) => one.hash === hash) ?? null
    const sidesOf = (hashes: Record<BotSide, string | null>): BotSide[] =>
      (["paper", "real"] as const).filter(
        (side) => hash !== null && hashes[side] === hash
      )
    return {
      ...base,
      followed: (hash !== null && followed.get(hash)) || null,
      backtested: (hash !== null && backtests.get(hash)) || null,
      traded: { paper: tradedBy("paper"), real: tradedBy("real") },
      assigned: sidesOf(assigned),
      trading: sidesOf(trading),
    }
  }
  const byHash = new Map<string, StrategyRow>()
  const listed = (hash: string | null, row: StrategyRow): StrategyRow => {
    if (hash !== null && !byHash.has(hash)) byHash.set(hash, row)
    return row
  }
  const strategies = STRATEGIES.map(({ id, name, note, versions }) => ({
    id,
    name,
    note,
    rows: versions.map((version: CatalogVersion) =>
      listed(
        version.hash,
        rowOf(version.hash, {
          ref: `version:${version.id}`,
          name: version.name,
          note: version.note,
          rule: version.rule,
        })
      )
    ),
  }))
  const own = found.saved.map(({ id, name, rule }) => {
    const hash = hashOf(rule)
    return listed(
      hash,
      rowOf(hash, { ref: `saved:${id}`, name, note: null, rule })
    )
  })
  const unnamed = (hash: string, ref: StrategyRef, rule: Rule): void => {
    if (byHash.has(hash)) return
    const row = rowOf(hash, { ref, name: null, note: null, rule })
    byHash.set(hash, row)
    // A rule that was only tested is not listed: there can be hundreds.
    if (!ref.startsWith("trial:") || row.assigned.length > 0) own.push(row)
  }
  for (const { hash, rule, newestRun } of [
    ...found.runs.real,
    ...found.runs.paper,
  ])
    unnamed(hash, `run:${newestRun}`, rule)
  for (const [hash, { id, rule }] of backtests)
    unnamed(hash, `trial:${id}`, rule)
  return {
    strategies,
    own,
    isPaperRun:
      readings.paper !== null && paperRunStart(readings.paper.control) !== null,
    // Storage that does not answer is asked more than once, and says it once.
    problems: [...new Set(problems)],
    byHash,
    assigned,
  }
}
