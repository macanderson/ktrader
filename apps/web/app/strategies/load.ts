/**
 * Everything the Strategies page shows: what each strategy would have made on
 * Kalshi's prices, coin by coin, how its nightly tests and its backtests came out, what all bots made with
 * it on paper and with real money, and which bots have it. A store that is missing or does not
 * answer leaves its part out and says so in `problems`.
 *
 * The page lists every strategy but those that the owner deleted (`deleted.ts`).
 */
import type { BacktestStats, BotPlan, Rule } from "@ktrader/core"
import { isBotSilent } from "@ktrader/core"
import type { RunMoney } from "@ktrader/core/account"
import {
  countsForSide,
  isOldBot,
  type ListedBot,
  OLD_BOTS,
} from "@ktrader/core/bots/list"
import { botOfRun } from "@ktrader/core/bots/run-id"
import { groupBy } from "@ktrader/core/group-by"
import {
  EVERY_SERIES,
  growsFrom,
  legsOf,
  rulesOf,
} from "@ktrader/core/plan-legs"
import { SCORING } from "@ktrader/core/sim/scoring"
import { type DayTally, summarizeDays } from "@ktrader/core/sim/stats"
import {
  type CatalogVersion,
  STRATEGIES,
  versionName,
} from "@ktrader/core/strategy/catalog"
import { liveByPart, type LivePart } from "@ktrader/core/strategy/compare"
import type { ProposalEvidence } from "@ktrader/core/strategy/propose"
import {
  areTooOld,
  type RecentEdge,
  recentEdges,
  recentPair,
  type RecentTest,
} from "@ktrader/core/strategy/recent"
import {
  runsByStrategy,
  type RunsOfStrategy,
  tradesADay,
} from "@ktrader/core/strategy/results"
import { legRuns, type LegTally } from "@ktrader/core/strategy/run-legs"
import {
  type Trend,
  trendOf,
  type TrendWeek,
  trendWeeks,
} from "@ktrader/core/strategy/trend"
import {
  listEveryRun,
  listLegTallies,
  listRules,
  listTrials,
  loadDataset,
  readNotedPayouts,
} from "@ktrader/db"
import type { BotRun, Viewer } from "@ktrader/db"
import { seriesOf } from "@ktrader/kalshi/coins"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"
import { PAST_SERIES } from "@ktrader/live/bars"
import {
  sealedAfterIn,
  usedSealedBooks,
} from "@ktrader/live/jobs/backtest-history"
import { DATASETS } from "@ktrader/live/jobs/history"
import { sealedAfter } from "@ktrader/live/jobs/seal"
import { readScores, type StrategyScore } from "@ktrader/live/scores"
import {
  isVersionFollowed,
  neverFollowedProblem,
  readStrategies,
  seriesOfMarket,
} from "@ktrader/live/strategies"

import { nameOfBot } from "../../components/strategy-results/words"
import { type BotTools, readBot } from "../api/bot/service"
import { stakeWords } from "../bot/plan-words"
import { isPlanUnknown } from "../bot/reading"
import { type BotSide, MODES_OF } from "../bot/side"
import type { BotReading, SetupTests } from "../bot/api"
import { readSetupTests } from "../bot/setup-tests"
import type { RunView } from "../../lib/backtest/api"
import { readRecord } from "../../lib/backtest/server/record"
import { logError } from "../../server/log"
import { isShownTo, readListed } from "./bot-readings"
import { type DeletedStrategy, readDeletedStrategies } from "./deleted"
import { marketName } from "./markets"
import { hashOf } from "./hash"
import { assignedPlan, heldBy } from "./held"
import { NEWEST_TRIALS, type StrategyRef } from "./names"
import { type NoProposal, noProposalsFor } from "./no-proposal"
import { type Proposal, proposalsFor } from "./proposals"
import { type NamedTrack, readTracks } from "./tracks"

/** What one contract at a time would have made on Kalshi's prices, followed day by day. */
export interface Followed {
  stats: BacktestStats
  from: number
  through: number
  tradesADay: number | null
  /** The same for the last 7, 28, and 90 days before the page was read. */
  recent: RecentEdge[]
  /** The same week by week, up to the day that the page was read. */
  weeks: TrendWeek[]
  /** Whether the last of these weeks were better than those before. */
  trend: Trend
}

/** The backtests of a rule on the Backtest page. */
export interface Backtested {
  count: number
  /** The newest one. */
  id: string
  datasetId: string
  /** The series that its data holds: "KXETH15M". Null for data that is no series of Kalshi's, made-up days for example. */
  series: string | null
  /** What a person calls its contracts: "Ethereum". `marketName` for the rule. */
  market: string | null
  ts: number
  rule: Rule
  stats: BacktestStats
  /** How often it traded on the days of that test. Null when those days are not known. */
  tradesADay: number | null
  /** What a sum of money became in it. Null for a run from before that was worked out. */
  account: RunMoney | null
}

/** What the nightly test (`runScoreStrategies`) made of a strategy on one series with saved days. */
export interface NightlyTest {
  /** Kalshi's ticker of the series: "KXETH15M". */
  series: string
  /** What a person calls its contracts: "Ethereum". `marketName` for the rule. */
  market: string
  /** Null while no night has tested it. */
  line: NightlyLine | null
}

export type NightlyLine = { ts: number } & (
  | {
      stats: BacktestStats
      tradesADay: number | null
      /** What a sum of money became in it. Null when the data cannot size trades. */
      account: RunMoney | null
    }
  /** Why the strategy cannot be tested there, in plain words. */
  | { problem: string }
)

/** What all bots on paper, or all with real money, made with a strategy on the contracts of one coin. */
export interface Traded {
  /** Its trades in the numbers of a test: the average for one contract, and how far it can be off. */
  each: BacktestStats
  /** How often it traded there while the runs with this strategy were on. Null before they add up to a day. */
  tradesADay: number | null
  /** Its trades of the last 7, 28, and 90 days before the page was read, to hold against `Followed.recent`. */
  recent: RecentEdge[]
  /** The same week by week, to hold against `Followed.weeks`. */
  weeks: TrendWeek[]
}

/** What a strategy did on the contracts of one coin: its test there, and what bots traded. */
export interface OnCoin {
  /** Kalshi's ticker of the series: "KXETH15M". */
  series: string
  /** What a person calls its contracts: "Ethereum". `marketName` for the rule. */
  name: string
  followed: Followed | null
  /** Null where no bot on that side traded it. */
  traded: Record<BotSide, Traded | null>
}

export interface StrategyRow {
  ref: StrategyRef
  /** "Learned odds 2: every minute", or the name of a rule of your own. */
  title: string
  /** Whether the owner deleted it. No page lists it then, but what a bot made with it still has this name. */
  isDeleted: boolean
  /** Null for a rule that was only ever traded and never given a name. */
  name: string | null
  note: string | null
  rule: Rule
  /** Coin by coin, Bitcoin first: every series that it was followed on or that a bot traded it on. */
  coins: OnCoin[]
  /** One for every series with saved days that the strategy trades, Bitcoin first. None for a rule that is not in the catalog. */
  nightly: NightlyTest[]
  /**
   * Why no scheduled test of it ever comes (`neverFollowedProblem`). Null for one that gets a test
   * and for a rule that is not in the catalog. An older backend leaves it out.
   */
  neverTested?: string | null
  backtested: Backtested | null
  /** Which of the two bots from before the list trade it, or will from their next start on. "Assign" is about these. */
  assigned: BotSide[]
  /** Which of these two have a run under way that trades it. */
  trading: BotSide[]
  /** Where every bot in use trades it, or will from its next start on, contract type by contract type. `bot` is its id on the list. */
  duty: { side: BotSide; bot: string; series: string; isRunning: boolean }[]
  /** Where the stakes of its parts that grow are now and where they began, a line each. */
  stakes: string[]
}

/** A strategy that the owner deleted. */
export interface DeletedRow extends Pick<
  DeletedStrategy,
  "name" | "deletedTs"
> {
  ref: StrategyRef
  /** The bots that trade it all the same, or will from their next start on. */
  assigned: BotSide[]
}

export interface StrategiesRead {
  strategies: { id: string; name: string; note: string; rows: StrategyRow[] }[]
  /** The owner's saved rules, and rules that a bot traded or was given and that are nowhere else. */
  own: StrategyRow[]
  /** `Held.paperRunEnds` of the paper bot. */
  paperRunEnds: string | null
  /** `Held.strategiesOn` of each bot. */
  strategiesOn: Record<BotSide, number>
  /** `Held.canAdd` of each bot. */
  canAdd: Record<BotSide, boolean>
  /** `Held.onPlan` of each bot. */
  onPlan: Record<BotSide, string>
  /** What the owner deleted and can put back, the newest first. */
  deleted: DeletedRow[]
  /** When the newest nightly test ran. Null while none has. */
  testedTs: number | null
  /** What the last days propose for every bot of `hasProposals`, real money first. Nothing moves a bot but a press. */
  proposals: Proposal[]
  /** Why nothing is proposed, for every strategy without a proposal on these bots, real money first. */
  noProposals: NoProposal[]
  problems: string[]
}

const DATABASE_PROBLEM =
  "The database did not answer, so your saved rules, the backtests and what the bots traded are missing. Load the page again in a minute."
const STORAGE_PROBLEM =
  "File storage did not answer, so some results are missing. Load the page again in a minute."
const PAYOUTS_PROBLEM =
  "What some contracts paid could not be read, so trades on them may be missing from the results. Load the page again in a minute."
const COMMANDS_PROBLEM =
  "The commands of a bot could not be read, so the page cannot say which strategy it trades."

/** Whether a result may be missing because it could not be read, and not because there is none. */
export const lacksResults = ({
  problems,
}: Pick<StrategiesRead, "problems">): boolean =>
  [DATABASE_PROBLEM, STORAGE_PROBLEM, PAYOUTS_PROBLEM].some((one) =>
    problems.includes(one)
  )

/** The bots in the order in which the page speaks of what the last days propose. */
const REAL_FIRST = ["real", "paper"] as const

/** Runs of a side that the sums of all its bots look through. A reader that needs each of them asks for `everyRun`. */
const NEWEST = 500
const DAY = 86_400_000

/** The runs of a bot with one strategy, and what they made on each series. */
interface Runs extends RunsOfStrategy {
  traded: Map<string, Traded>
  /** Its trades on each series, day by day. */
  days: Map<string, DayTally[]>
}

interface FromDatabase {
  saved: { id: string; name: string; rule: Rule }[]
  backtests: Map<string, Backtested>
  /** What every bot on a side traded, strategy by strategy. */
  runs: Record<BotSide, Runs[]>
  /** The same for each bot by itself, by its id, for those that `isShownTo` shows. Home and the market pages are about these. */
  byBot: Record<BotSide, Map<string, OneBot>>
  /** Whether the payouts that the database does not have yet could not be read, or not be used (`readNotedPayouts`). A trade on such a market then counts nowhere. */
  lacksPayouts: boolean
}

/** What one bot traded, in all of its runs. */
interface OneBot {
  /** By the `bodyHash` of each strategy. */
  runs: Map<string, Runs>
  /** Every fill, also those of a run whose strategy nobody can name. */
  fills: LegTally[]
}

/** In place of the database where there is none or it does not answer: `Everything.lacks` knows it by that. */
const NOTHING: FromDatabase = {
  saved: [],
  backtests: new Map(),
  runs: { paper: [], real: [] },
  byBot: { paper: new Map(), real: new Map() },
  lacksPayouts: false,
}

/** What each strategy traded in these runs. Every trade stands under the strategy that made it, also in a run of several. */
function byStrategyOf(
  rows: readonly BotRun[],
  fills: readonly LegTally[],
  now: number
): Runs[] {
  const { runs, tallies } = legRuns(rows, fills)
  const parts = liveByPart(runs, tallies, seriesOf)
  return runsByStrategy(runs, tallies).map((one) => {
    const on = rows
      .filter(({ plan }) => hashesOf(plan).includes(one.hash))
      .reduce(
        (sum, { startedTs, endedTs, updatedTs }) =>
          sum + Math.max(0, (endedTs ?? updatedTs) - startedTs),
        0
      )
    const traded = ([series, { each, markets, days }]: [string, LivePart]): [
      string,
      Traded,
    ] => [
      series,
      {
        each,
        tradesADay: on < DAY ? null : tradesADay(markets, 0, on),
        recent: recentEdges(days, now),
        weeks: trendWeeks(days, now),
      },
    ]
    const there = Array.from(parts.get(one.hash) ?? [])
    return {
      ...one,
      traded: new Map(there.map(traded)),
      days: new Map(there.map(([series, { days }]) => [series, days])),
    }
  })
}

async function readDatabase(
  {
    viewer,
    openDb,
    store,
    caller,
  }: Pick<BotTools, "viewer" | "openDb" | "store" | "caller">,
  now: number,
  everyRun: boolean
): Promise<FromDatabase> {
  const db = await openDb()
  if (!db) return NOTHING
  const noted = await readNotedPayouts(store).catch((error: unknown) => {
    logError("reading what markets paid", error)
    return null
  })
  const runsOf = async (
    side: BotSide
  ): Promise<{ all: Runs[]; byBot: Map<string, OneBot> }> => {
    const modes = MODES_OF[side]
    const [every, filled] = await Promise.all([
      // All of them, as the track job reads them: with the newest alone, a page would say less than the record.
      listEveryRun(db, viewer, { modes }),
      Promise.all(
        modes.map(async (mode) =>
          (
            await listLegTallies(db, viewer, mode, {
              noted: noted ?? undefined,
            })
          ).map((tally) => ({
            tally,
            bot: botOfRun({ id: tally.runId, mode }),
          }))
        )
      ),
    ])
    const tallies = filled.flat()
    const runsOfBots = groupBy(every, botOfRun)
    const filledBy = groupBy(tallies, ({ bot }) => bot)
    const shown = [
      ...new Set([...runsOfBots.keys(), ...filledBy.keys()]),
    ].filter((id) => isShownTo(caller, { id, side }))
    return {
      all: byStrategyOf(
        everyRun ? every : every.slice(0, NEWEST),
        tallies.map(({ tally }) => tally),
        now
      ),
      byBot: new Map(
        shown.map((id) => {
          const fills = (filledBy.get(id) ?? []).map(({ tally }) => tally)
          const runs = byStrategyOf(runsOfBots.get(id) ?? [], fills, now)
          return [
            id,
            { fills, runs: new Map(runs.map((one) => [one.hash, one])) },
          ]
        })
      ),
    }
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
            ...marketOf(datasetId, rule),
            ts,
            rule,
            stats,
            tradesADay: null,
            account: null,
          }
    )
  }
  return {
    saved,
    backtests,
    runs: { paper: paper.all, real: real.all },
    byBot: { paper: paper.byBot, real: real.byBot },
    lacksPayouts: noted === null,
  }
}

/**
 * What the money became in a run. The scores of an older way to count are left out, as those of
 * the nights are (`readScores`), because they do not compare with today's. Another run of the
 * same backtest brings new ones.
 */
function moneyOf(end: RunView["end"]): RunMoney | null {
  if (end?.kind !== "result" || !end.account) return null
  if (end.scoring === SCORING) return end.account
  const { kScores: _, ...money } = end.account
  return money
}

/** Whether an agent may not see what the money became: `usedSealedBooks`. */
const restsOnSealed = (
  datasetId: string,
  end: RunView["end"],
  caller: BotTools["caller"]
): boolean =>
  end?.kind === "result" &&
  usedSealedBooks(datasetId, end.account?.kScores?.basis?.looks, caller)

/**
 * The same backtests with what only the record of runs in file storage knows. An agent gets
 * none of those that read sealed days, or may have: the record alone says which days a run read.
 */
async function withRecord(
  { store, viewer, caller }: Pick<BotTools, "store" | "viewer" | "caller">,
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
    Array.from(backtests).flatMap(([hash, one]) => {
      const run = runs.get(one.id)
      if ((run?.to ?? Infinity) > sealedAfterIn(one.datasetId, caller))
        return []
      const known = run
        ? {
            ...one,
            tradesADay: tradesADay(one.stats.trades, run.from, run.to),
            account: restsOnSealed(one.datasetId, run.end, caller)
              ? null
              : moneyOf(run.end),
          }
        : one
      return [[hash, known] as const]
    })
  )
}

/** Every strategy of a plan, the first one first. */
const hashesOf = (plan: BotPlan): (string | null)[] => rulesOf(plan).map(hashOf)

/** The series whose past a dataset of the Backtest page holds, and its name for a test of this rule. */
function marketOf(
  datasetId: string,
  rule: Rule
): Pick<Backtested, "series" | "market"> {
  const series = DATASETS.find(({ id }) => id === datasetId)?.series ?? null
  return { series, market: series === null ? null : marketName(series, rule) }
}

/** What every followed version made on each series, by `bodyHash` and then by series. */
type FollowedBySeries = Map<string, Map<string, Followed>>

interface AllFollowed {
  results: FollowedBySeries
  /** The days themselves, by `testKey`. Null when they could not be read. The page never gets them: they are long. */
  tests: Map<string, RecentTest> | null
}
const testKey = (hash: string, series: string): string => `${series} ${hash}`

/** Every series is asked, each by itself: a rule for up-or-down contracts is followed on those of every coin. */
async function readFollowed(
  { store, caller }: Pick<BotTools, "store" | "caller">,
  viewer: Viewer,
  now: number
): Promise<AllFollowed> {
  const records = await Promise.all(
    PAST_SERIES.flatMap((series) =>
      ([undefined, "nightly"] as const).map(async (numbers) => ({
        series,
        record: await readStrategies(store, viewer, series, caller, numbers),
      }))
    )
  )
  const found: FollowedBySeries = new Map()
  const tests = new Map<string, RecentTest>()
  for (const { series, record } of records)
    for (const { hash, from, days } of record?.versions ?? []) {
      const stats = summarizeDays(days)
      const through = record?.through ?? from
      const ofVersion = found.get(hash) ?? new Map<string, Followed>()
      ofVersion.set(series, {
        stats,
        from,
        through,
        tradesADay: tradesADay(stats.trades, from, through),
        recent: recentEdges(days, now),
        weeks: trendWeeks(days, now),
        trend: trendOf(days, now),
      })
      found.set(hash, ofVersion)
      tests.set(testKey(hash, series), { from, through, days })
    }
  return { results: found, tests }
}

/** A dataset with saved days, and what the nights made on it. */
interface NightlyDataset {
  series: string
  lines: Record<string, StrategyScore>
}

/** In the order of `DATASETS`: Bitcoin's two first. */
async function readNightly(
  { store, caller }: Pick<BotTools, "store" | "caller">,
  viewer: Viewer
): Promise<NightlyDataset[]> {
  const found = await Promise.all(
    DATASETS.map(async ({ id, series }) => {
      const [manifest, record] = await Promise.all([
        loadDataset(store, id),
        readScores(store, viewer, id, caller),
      ])
      return manifest ? { series, lines: record?.strategies ?? {} } : null
    })
  )
  return found.filter((one) => one !== null)
}

const nightlyLine = (score: StrategyScore | undefined): NightlyLine | null => {
  if (!score) return null
  const ts = score.testedTs
  if ("problem" in score) return { ts, problem: score.problem }
  const { stats, from, through, account } = score
  return {
    ts,
    stats,
    tradesADay: tradesADay(stats.trades, from, through),
    account: account ?? null,
  }
}

const nightlyOf = (
  { hash, rule }: CatalogVersion,
  datasets: readonly NightlyDataset[]
): NightlyTest[] =>
  datasets
    .filter(({ series }) => seriesOfMarket(rule.market).includes(series))
    .map(({ series, lines }) => ({
      series,
      market: marketName(series, rule),
      line: nightlyLine(lines[hash]),
    }))

/** Bitcoin's series first, then the others in the order they are followed in. A series that is not followed comes last. */
const inOrder = (series: readonly string[]): string[] => {
  const place = (one: string): number => {
    const at = PAST_SERIES.indexOf(one)
    return at < 0 ? PAST_SERIES.length : at
  }
  return [...new Set(series)].sort((a, b) => place(a) - place(b))
}

/** What the next start of a bot trades, or the run it is on: one strategy, or a set of them. Null while nobody can tell. */
function assignedHashes(reading: BotReading | null): (string | null)[] | null {
  const plan = assignedPlan(reading)
  return plan && hashesOf(plan)
}

/** One strategy on one series that a bot trades, or will from its next start on. */
export interface OnDuty {
  /** `bodyHash` of its rule. */
  hash: string
  series: string
  /** Whether the run under way trades it. */
  isRunning: boolean
}

/**
 * Everything that a bot trades or will trade, in the order of its plan. A strategy that only the run under way has comes last.
 *
 * @param status What the bot says of its run. The bench gives the last word of a silent one.
 */
export function onDutyOf(
  reading: BotReading | null,
  status: BotReading["status"] = runningStatus(reading)
): OnDuty[] {
  const plan = assignedPlan(reading)
  const planned = (plan ? legsOf(plan, DEFAULT_SERIES) : []).flatMap(
    ({ rule, markets }) => {
      const hash = hashOf(rule)
      return hash === null
        ? []
        : // Nobody can say which contracts a rule for all of them buys.
          markets.flatMap(({ series }) =>
            series === EVERY_SERIES ? [] : [{ hash, series }]
          )
    }
  )
  const legs = status?.legs?.flatMap(({ strategy, markets }) =>
    markets.map(({ series }) => ({ hash: strategy, series }))
  )
  // A run of one rule names its strategy, and an older bot not even that. It trades what is assigned then.
  const running =
    legs ??
    (status === null
      ? []
      : planned.filter(
          ({ hash }) => !status.strategy || status.strategy === hash
        ))
  const isSame = (a: { hash: string; series: string }, b: typeof a): boolean =>
    a.hash === b.hash && a.series === b.series
  const all = [...planned, ...running]
  return all
    .filter((one, at) => all.findIndex((other) => isSame(one, other)) === at)
    .map((one) => ({
      ...one,
      isRunning: running.some((other) => isSame(one, other)),
    }))
}

/** What the bot says of its run while it is on one. Null else, and while the bot is silent. */
export function runningStatus(
  reading: BotReading | null
): BotReading["status"] {
  const status = reading?.status
  return reading &&
    status?.state === "running" &&
    !isBotSilent(status.heartbeatTs, reading.now)
    ? status
    : null
}

/** The strategies that the run under way trades. None while no run is. */
function tradedHashes(reading: BotReading | null): (string | null)[] {
  const status = runningStatus(reading)
  if (!status) return []
  if (status.legs) return status.legs.map(({ strategy }) => strategy)
  // An older bot does not say which strategy its run trades.
  return status.strategy ? [status.strategy] : (assignedHashes(reading) ?? [])
}

/** For each coin of a strategy whose stake grows: where the bot says it is, a line each. */
function stakeLines(
  hash: string | null,
  rule: Rule,
  bots: readonly EachBot[]
): string[] {
  return [
    ...bots.filter(({ side }) => side === "paper"),
    ...bots.filter(({ side }) => side === "real"),
  ].flatMap((bot) =>
    (runningStatus(bot.reading)?.legs ?? [])
      .filter(({ strategy }) => strategy === hash)
      .flatMap((leg) =>
        leg.markets
          .filter((market) => growsFrom(market) < 1)
          .map(
            (market) =>
              `${stakeWords(market, leg)} (${nameOfBot(bot)}, ${marketName(market.series, rule)})`
          )
      )
  )
}

/** One strategy where it does not stand under its name, with what its page and its buttons need. */
export interface StrategyResult extends Pick<
  StrategiesRead,
  "paperRunEnds" | "strategiesOn" | "canAdd" | "onPlan"
> {
  /** "Learned odds 2: every minute". */
  title: string
  row: StrategyRow
  problems: string[]
}

/** One bot by itself: what it says, what it is on, and what it traded. */
export interface EachBot extends Pick<ListedBot, "id" | "name" | "side"> {
  /** What it says. Null for one that was put away, and when it may not be read. */
  reading: BotReading | null
  /** What it trades, or will from its next start on, contract type by contract type. */
  onDuty: OnDuty[]
  /** Every fill of it. */
  fills: readonly LegTally[]
  /** Every strategy that it traded, by `bodyHash`. */
  strategies: readonly string[]
  /**
   * What it made with a strategy, series by series. `StrategyRow.coins` has all bots on its side
   * in one sum, where what two of them trade on one market is one trade.
   */
  tradedBy: (hash: string) => ReadonlyMap<string, Traded>
  /** The days of the same on one series. */
  daysOf: (hash: string, series: string) => readonly DayTally[]
}

export interface Everything extends StrategiesRead {
  /** Every row by the `bodyHash` of its rule. A rule that is listed twice has its first row here. */
  byHash: Map<string, StrategyRow>
  /** What each of the two bots from before the list trades, or will from its next start on. */
  assigned: Record<BotSide, (string | null)[] | null>
  /**
   * Every bot that is in use or ever traded, real money first and the one from before the list
   * first on each side. An agent gets those of `isShownTo` alone.
   */
  bots: EachBot[]
  /** Why the others of `bots` have no names and say nothing. Null when the list could be read. Apart from `problems`, because not every reader shows the bots. */
  listProblem: string | null
  /** The `bodyHash` of each strategy that the owner deleted. */
  gone: string[]
  /** What each of the two bots from before the list says. Null when it may not be read. */
  readings: Record<BotSide, BotReading | null>
  /** The moment that all of this is about. */
  now: number
  /** What is missing because it could not be read, and not because there is none. `problems` says it in words. */
  lacks: {
    /** What bots traded, and the saved rules. */
    database: boolean
    /** What some markets paid, and so trades of bots on them. */
    payouts: boolean
    /** Which strategies the owner deleted. */
    deleted: boolean
  }
}

/** Everything on the Strategies page. */
export interface StrategiesPage extends StrategiesRead {
  /** The stored record of what the bots made beside what the tests had promised. Null when it could not be read. */
  tracks: NamedTrack[] | null
  /** What the nights made of our setups. Null when that could not be read. */
  setupTests: SetupTests | null
  /** What each bot says, for the setups that it can take. */
  readings: Record<BotSide, BotReading | null>
  /** `Everything.gone`, for the setups that hold a deleted strategy. */
  gone: string[]
}

export async function readStrategiesPage(
  bots: Record<BotSide, BotTools>
): Promise<StrategiesPage> {
  const [everything, { tracks, problem }, setupTests] = await Promise.all([
    readEverything(bots),
    readTracks(bots.paper),
    readSetupTests(bots.paper),
  ])
  const {
    strategies,
    own,
    paperRunEnds,
    strategiesOn,
    canAdd,
    onPlan,
    deleted,
    testedTs,
    proposals,
    noProposals,
    problems,
    listProblem,
    readings,
    gone,
  } = everything
  return {
    strategies,
    own,
    paperRunEnds,
    strategiesOn,
    canAdd,
    onPlan,
    deleted,
    testedTs,
    proposals,
    noProposals,
    problems: [...problems, listProblem, problem].filter((one) => one !== null),
    // Only the sum of those that count is drawn. The days of each other bot would be most of the page.
    tracks:
      tracks?.map((track) =>
        countsForSide({ id: track.bot, side: track.side })
          ? track
          : { ...track, curve: [] }
      ) ?? null,
    ...{ setupTests, readings, gone },
  }
}

/**
 * The strategy with this `bodyHash`, or every strategy that a bot trades, in the order
 * of its plan. Null stands for one that nothing is known about: nobody saved it, tested
 * it or traded it, or nobody can tell what the bot trades. The list is never empty.
 */
export async function readStrategyResults(
  bots: Record<BotSide, BotTools>,
  which: { hash: string } | { bot: BotSide }
): Promise<(StrategyResult | null)[]> {
  const {
    byHash,
    assigned,
    paperRunEnds,
    strategiesOn,
    canAdd,
    onPlan,
    problems,
  } = await readEverything(bots)
  const hashes = "bot" in which ? (assigned[which.bot] ?? [null]) : [which.hash]
  // One rule on two coins is one strategy.
  return [...new Set(hashes)].map((hash) => {
    const row = hash === null ? undefined : byHash.get(hash)
    return row
      ? {
          title: row.title,
          row,
          paperRunEnds,
          strategiesOn,
          canAdd,
          onPlan,
          problems,
        }
      : null
  })
}

/**
 * False for a bot of the list that nobody gave a strategy, until it runs: its plan reads as the
 * default one, and it may not even be allowed to trade that. True while nobody can tell.
 */
const hasStrategy = (id: string, reading: BotReading | null): boolean =>
  isOldBot(id) ||
  reading === null ||
  isPlanUnknown(reading) ||
  reading.control.plan !== null ||
  runningStatus(reading) !== null

/** What a bot is on. */
const dutyOf = (id: string, reading: BotReading | null): OnDuty[] =>
  hasStrategy(id, reading) ? onDutyOf(reading) : []

/** Every bot of `listed` and every one that only the database knows, while the list cannot be read. */
function eachBotOf(
  listed: readonly ListedBot[],
  byBot: FromDatabase["byBot"],
  readingOf: (id: string) => BotReading | null
): EachBot[] {
  const old = OLD_BOTS.map(
    (bot) => listed.find(({ id }) => id === bot.id) ?? bot
  )
  const all: Pick<ListedBot, "id" | "name" | "side">[] = [
    ...old,
    ...listed.filter(({ id }) => !isOldBot(id)),
  ]
  const known = new Set(all.map(({ id }) => id))
  return REAL_FIRST.flatMap((side) => [
    ...all.filter((bot) => bot.side === side),
    ...[...byBot[side].keys()]
      .filter((id) => !known.has(id))
      .map((id) => ({ id, name: id, side })),
  ]).map(({ id, name, side }) => {
    const found = byBot[side].get(id)
    const reading = readingOf(id)
    return {
      ...{ id, name, side, reading },
      onDuty: dutyOf(id, reading),
      fills: found?.fills ?? [],
      strategies: [...(found?.runs.keys() ?? [])],
      tradedBy: (hash) => found?.runs.get(hash)?.traded ?? new Map(),
      daysOf: (hash, series) => found?.runs.get(hash)?.days.get(series) ?? [],
    }
  })
}

/**
 * Whether the last days propose anything for a bot: not for one that was put away, not for one
 * without a strategy, and not for a paper bot that was made for one strategy version. Another
 * version would end what it is there for.
 */
const hasProposals = (
  listed: readonly ListedBot[],
  { id, reading }: Pick<EachBot, "id" | "reading">
): boolean =>
  isOldBot(id) ||
  (hasStrategy(id, reading) &&
    listed.some(
      (bot) => bot.id === id && bot.archivedTs === null && bot.version === null
    ))

/** In place of the list of the deleted strategies when it cannot be read. */
const DELETED_UNREAD: DeletedStrategy[] = []

/**
 * What the pages take their parts from. `real` and `paper` are the tools of the two bots of one owner.
 *
 * @param everyRun Counts what every run of every bot traded in `StrategyRow.coins`, and not the
 *   newest `NEWEST` of a side alone.
 */
export async function readEverything(
  bots: Record<BotSide, BotTools>,
  { everyRun = false }: { everyRun?: boolean } = {}
): Promise<Everything> {
  const problems: string[] = []
  const missing =
    <T>(problem: string, doing: string, instead: T) =>
    (error: unknown): T => {
      logError(doing, error)
      problems.push(problem)
      return instead
    }
  // One moment for every window, so that a test and a bot's trades cover the same days.
  const now = bots.paper.now()
  const [
    found,
    { results: followed, tests: days },
    nightly,
    gone,
    paper,
    real,
    { listed: onList, readings: others, problem: listProblem },
  ] = await Promise.all([
    readDatabase(bots.paper, now, everyRun).catch(
      missing(DATABASE_PROBLEM, "reading what the strategies did", NOTHING)
    ),
    readFollowed(bots.paper, bots.paper.viewer, now).catch(
      missing<AllFollowed>(
        STORAGE_PROBLEM,
        "reading the results of the strategies",
        { results: new Map(), tests: null }
      )
    ),
    readNightly(bots.paper, bots.paper.viewer).catch(
      missing<NightlyDataset[]>(
        STORAGE_PROBLEM,
        "reading the nightly tests of the strategies",
        []
      )
    ),
    readDeletedStrategies(bots.paper.store, bots.paper.viewer).catch(
      missing<DeletedStrategy[]>(
        STORAGE_PROBLEM,
        "reading which strategies were deleted",
        DELETED_UNREAD
      )
    ),
    readBot(bots.paper),
    readBot(bots.real),
    readListed(bots.paper),
  ])
  const readings: Record<BotSide, BotReading | null> = {
    paper: paper.ok ? paper.value : null,
    real: real.ok ? real.value : null,
  }
  const assigned: Everything["assigned"] = {
    paper: assignedHashes(readings.paper),
    real: assignedHashes(readings.real),
  }
  const trading: Everything["assigned"] = {
    paper: tradedHashes(readings.paper),
    real: tradedHashes(readings.real),
  }
  const eachBot = eachBotOf(onList, found.byBot, (id) =>
    id === "paper" || id === "real" ? readings[id] : (others.get(id) ?? null)
  )
  const proposedTo = eachBot.filter((bot) => hasProposals(onList, bot))
  if (assigned.paper === null || assigned.real === null)
    problems.push(COMMANDS_PROBLEM)
  if (found.lacksPayouts) problems.push(PAYOUTS_PROBLEM)
  const backtests = await withRecord(bots.paper, found.backtests).catch(
    missing(STORAGE_PROBLEM, "reading the record of backtests", found.backtests)
  )

  const goneHashes = new Set(gone.map(({ hash }) => hash))
  const rowOf = (
    hash: string | null,
    base: Pick<StrategyRow, "ref" | "name" | "note" | "rule"> &
      Partial<Pick<StrategyRow, "title" | "isDeleted">>
  ): StrategyRow => {
    const tests =
      (hash !== null && followed.get(hash)) || new Map<string, Followed>()
    const tradedBy = (side: BotSide): Map<string, Traded> =>
      found.runs[side].find((one) => one.hash === hash)?.traded ?? new Map()
    const trades = { paper: tradedBy("paper"), real: tradedBy("real") }
    const sidesOf = (hashes: Everything["assigned"]): BotSide[] =>
      (["paper", "real"] as const).filter(
        (side) => hash !== null && hashes[side]?.includes(hash)
      )
    return {
      title: base.name ?? "A rule of your own",
      isDeleted: hash !== null && goneHashes.has(hash),
      ...base,
      coins: inOrder([
        ...tests.keys(),
        ...trades.paper.keys(),
        ...trades.real.keys(),
      ]).map((series) => ({
        series,
        name: marketName(series, base.rule),
        followed: tests.get(series) ?? null,
        traded: {
          paper: trades.paper.get(series) ?? null,
          real: trades.real.get(series) ?? null,
        },
      })),
      nightly: [],
      backtested: (hash !== null && backtests.get(hash)) || null,
      assigned: sidesOf(assigned),
      trading: sidesOf(trading),
      duty: eachBot.flatMap(({ id: bot, side, onDuty }) =>
        onDuty
          .filter((one) => one.hash === hash)
          .map(({ series, isRunning }) => ({ side, bot, series, isRunning }))
      ),
      stakes: stakeLines(hash, base.rule, eachBot),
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
    // Every version has its row in `byHash`: what a bot made with a deleted one finds its name there.
    rows: versions
      .map((version) =>
        listed(version.hash, {
          ...rowOf(version.hash, {
            ref: `version:${version.id}`,
            title: versionName(version),
            name: version.name,
            note: version.note,
            rule: version.rule,
          }),
          nightly: nightlyOf(version, nightly),
          neverTested: neverFollowedProblem(version),
        })
      )
      .filter(({ isDeleted }) => !isDeleted),
  })).filter(({ rows }) => rows.length > 0)
  const own = found.saved.map(({ id, name, rule }) => {
    const hash = hashOf(rule)
    return listed(
      hash,
      // Saved again after it was deleted, it is there again.
      rowOf(hash, {
        ...{ ref: `saved:${id}`, name, note: null, rule },
        isDeleted: false,
      })
    )
  })
  const unnamed = (hash: string, ref: StrategyRef, rule: Rule): void => {
    if (byHash.has(hash)) return
    const row = rowOf(hash, { ref, name: null, note: null, rule })
    byHash.set(hash, row)
    if (row.isDeleted) return
    // A rule that was only tested is not listed: there can be hundreds.
    if (!ref.startsWith("trial:") || row.assigned.length > 0) own.push(row)
  }
  for (const { hash, rule, newestRun } of [
    ...found.runs.real,
    ...found.runs.paper,
    // Those from before the newest runs of all bots.
    ...REAL_FIRST.flatMap((side) =>
      [...found.byBot[side].values()].flatMap(({ runs }) => [...runs.values()])
    ),
  ])
    unnamed(hash, `run:${newestRun}`, rule)
  for (const [hash, { id, rule }] of backtests)
    unnamed(hash, `trial:${id}`, rule)
  const onPaper = heldBy(readings.paper)
  const withMoney = heldBy(readings.real)
  /** Whether each of them has a test on this series or gets one. */
  const canBeTested = (from: string, to: string, series: string): boolean =>
    [from, to].every((hash) => {
      const row = byHash.get(hash)
      return !row || isVersionFollowed({ hash, rule: row.rule }, series)
    })
  const evidence: ProposalEvidence | null =
    days &&
    ((from, to, series) => {
      const [one, other] = [from, to].map((hash) =>
        days.get(testKey(hash, series))
      )
      if (!one || !other) return canBeTested(from, to, series) ? null : "never"
      if (areTooOld(one, other, now))
        return sealedAfter(series, bots.paper.caller) < now
          ? "sealed"
          : "too_old"
      return recentPair(one, other, now)
    })
  return {
    strategies,
    own,
    paperRunEnds: onPaper.paperRunEnds,
    strategiesOn: {
      paper: onPaper.strategiesOn,
      real: withMoney.strategiesOn,
    },
    canAdd: { paper: onPaper.canAdd, real: withMoney.canAdd },
    onPlan: { paper: onPaper.onPlan, real: withMoney.onPlan },
    deleted: gone
      .flatMap(({ hash, name, deletedTs, wasSaved }) => {
        const row = byHash.get(hash)
        return row?.isDeleted && !wasSaved
          ? [{ name, deletedTs, ref: row.ref, assigned: row.assigned }]
          : []
      })
      .sort((a, b) => b.deletedTs - a.deletedTs),
    testedTs: nightly
      .flatMap(({ lines }) => Object.values(lines))
      .reduce<number | null>(
        (newest, { testedTs }) => Math.max(testedTs, newest ?? 0),
        null
      ),
    proposals: proposedTo.flatMap((bot) =>
      evidence === null
        ? []
        : proposalsFor(bot, bot.reading, evidence, goneHashes).map(
            (proposal) => ({
              ...proposal,
              paperRunEnds: heldBy(bot.reading).paperRunEnds,
            })
          )
    ),
    noProposals: proposedTo.flatMap((bot) =>
      noProposalsFor(
        bot,
        bot.reading,
        evidence,
        goneHashes,
        (hash) => byHash.get(hash)?.title
      )
    ),
    // Storage that does not answer is asked more than once, and says it once.
    problems: [...new Set(problems)],
    byHash,
    assigned,
    ...{ bots: eachBot, listProblem },
    gone: [...goneHashes],
    readings,
    now,
    lacks: {
      database: found === NOTHING,
      payouts: found.lacksPayouts,
      deleted: gone === DELETED_UNREAD,
    },
  }
}
