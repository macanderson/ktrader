/**
 * Runs the Backtest page's own test for every strategy of the catalog on every
 * saved dataset, so that each one has its numbers and its K scores without anybody
 * asking. It asks Kalshi for nothing: it reads the days that the history job saved.
 * It changes nothing that a bot reads.
 *
 * `isDue` in `score-days.ts` says when a pair of strategy and dataset is tested again.
 * Pairs that were never tested come first, then the oldest test. After them it is the
 * turn of the sets of strategies in one account (`score-sets.ts`).
 *
 * A dataset is held whole in the function, and it grows by a day every day. So only
 * its newest days are read, up to `MAX_MARKETS`. At that size a test of the hourly
 * levels takes about 1 GB at its peak (measured on made-up days of 50 levels an hour,
 * about 140 MB of saved days for 70,000 markets), in a function of 2 GB. It is some
 * 80 days of the hourly levels, and years of 15-minute contracts. A set has a bound of
 * its own (`SET_DAYS`).
 *
 * All days count, also the four newest weeks. Those are locked for rules that somebody
 * is still shaping. A strategy of the catalog never changes, and `../strategies.ts`
 * already follows each one on the newest days.
 *
 * Before the first test it measures how much order books offer (`../book-offers.ts`), so
 * that no sum of money comes from an order that nobody could have filled.
 *
 * Each result is written at once, so a run that is cut off loses one test at most.
 */
import type { MarketBars } from "@ktrader/core"
import { BOT_REACTION } from "@ktrader/core"
import {
  type AccountSettings,
  DEFAULT_ACCOUNT,
  runMoneyOf,
} from "@ktrader/core/account"
import { calendarOf } from "@ktrader/core/live/calendar"
import {
  backtestProblem,
  marketsFor,
  runBacktest,
} from "@ktrader/core/sim/backtest"
import { SCORING } from "@ktrader/core/sim/scoring"
import {
  type CatalogVersion,
  STRATEGY_VERSIONS,
} from "@ktrader/core/strategy/catalog"
import { triesBar, verdictAfterTries } from "@ktrader/core/tries"
import type { DatasetManifest, Db, DocumentStore, Viewer } from "@ktrader/db"
import { loadDataset, updateDocument } from "@ktrader/db"

import { measureOffers, readOffers } from "../book-offers"
import {
  scoresDocument,
  type ScoresRecord,
  type StrategyScore,
} from "../scores"
import { seriesOfMarket } from "../strategies"
import { DATASETS, type DatasetPlan } from "./history"
import { takeLease, type Lease } from "./lease"
import { sentenceOf } from "./learn"
import type { JobReport, JobTools } from "./report"
import { abortAt, problemOf, reportOf } from "./report"
import {
  isDue,
  marketsOf,
  newestDays,
  type SeenDataset,
  testable,
} from "./score-days"
import {
  type DueSet,
  dueSets,
  keyOfSet,
  saveSet,
  SCORED_SETS,
  type ScoredSet,
  SET_DAYS,
  testSet,
} from "./score-sets"

export const SCORE_LEASE = "score-strategies"

const SECOND = 1_000
const DAY = 86_400_000
const END_MARGIN_MS = 15 * SECOND
const LEASE_MARGIN_MS = 30 * SECOND
/** See the top of the file: the newest days with up to this many markets are tested. */
export const MAX_MARKETS = 100_000

export type ScoredStrategy = Pick<CatalogVersion, "id" | "hash" | "rule">
export type ScoredDataset = Pick<DatasetPlan, "id" | "series">

export interface ScoreStrategiesRequest extends JobTools {
  /** Whose documents the results go to, and whose bot looked at the order books. */
  viewer: Viewer
  /** For the runs of the bot that were deleted. Null where no database is connected. */
  openDb: () => Promise<Db | null>
  catalog?: readonly ScoredStrategy[]
  datasets?: readonly ScoredDataset[]
  sets?: readonly ScoredSet[]
  /** The most markets of a dataset that a strategy is tested on. */
  maxMarkets?: number
  /** How many days a set is tested on at most. */
  setDays?: number
}

export interface ScoreStrategiesDid {
  state: "up_to_date" | "behind" | "busy" | "no_file_storage"
  /** Tests that were written down, by dataset. Those of sets are under `sets`. */
  tested: Record<string, number>
  /** What went wrong. A strategy, a dataset, or a set that failed leaves the others alone. */
  problem: string | null
}

/** The work of one dataset. */
interface Work extends SeenDataset {
  plan: ScoredDataset
  /** Every strategy that trades this kind of market, by key. */
  wanted: ReadonlyMap<string, ScoredStrategy>
  /** The ones to test, the longest waiting first. */
  due: ScoredStrategy[]
  /** Those of them, by hash, that have a test of an older `SCORING`. Until the new one is there they show as not tested. */
  outdated: ReadonlySet<string>
  /** When the longest waiting one was tested. 0 for one that never was. */
  waiting: number
}

export async function runScoreStrategies(
  request: ScoreStrategiesRequest
): Promise<JobReport<ScoreStrategiesDid>> {
  const {
    store,
    clock,
    viewer,
    catalog = STRATEGY_VERSIONS,
    datasets = DATASETS,
    sets = SCORED_SETS,
    maxMarkets = MAX_MARKETS,
    setDays = SET_DAYS,
  } = request
  const startedTs = clock.now()
  const end = request.deadline - END_MARGIN_MS
  const did: ScoreStrategiesDid = {
    state: "up_to_date",
    tested: {},
    problem: null,
  }
  const done = () =>
    reportOf("scores", request, startedTs, {
      did,
      left: LEFT[did.state],
      failed:
        did.problem !== null && Object.keys(did.tested).length === 0
          ? `No strategy was tested. ${did.problem}`
          : null,
    })
  if (store.kind === "memory") {
    did.state = "no_file_storage"
    return done()
  }

  const { signal, cancel } = abortAt(clock, end, request.signal)
  const failed = new Map<string, string>()
  let lease: Lease | null = null
  /** The longest test so far: another one only starts when twice that still fits. */
  let longest = 0
  const fits = (): boolean => {
    const left = end - clock.now()
    return !signal.aborted && left > 0 && left >= 2 * longest
  }
  try {
    const read = await Promise.all(
      datasets.map((plan) => workOf(store, viewer, catalog, plan, startedTs))
    )
    const found = read.filter((one) => one !== null)
    // The sort keeps the order of `DATASETS` among equals: Bitcoin's 15 minutes first.
    const work = found
      .filter(({ due }) => due.length > 0)
      .sort((a, b) => a.waiting - b.waiting)
    const setWork = await dueSets(
      store,
      viewer,
      sets,
      new Map(found.map((one) => [one.plan.series, one])),
      startedTs
    )
    if (work.length === 0 && setWork.length === 0) return done()
    lease = await takeLease(
      store,
      SCORE_LEASE,
      clock.now(),
      request.deadline + LEASE_MARGIN_MS
    )
    if (!lease) {
      did.state = "busy"
      return done()
    }
    const offers = await measureOffers(
      store,
      viewer,
      request.openDb,
      startedTs
    ).catch((error: unknown) => {
      failed.set("What order books offer", sentenceOf(error))
      // This throws too when nobody can say which runs were deleted. Then the tests wait for the next run.
      return readOffers(store, viewer, request.openDb)
    })
    const money: AccountSettings = { ...DEFAULT_ACCOUNT, offers }
    const wantedSets = new Set(sets.map(keyOfSet))
    for (const { strategies, dueNow } of inTurn(work, setWork, sets)) {
      for (const { plan, manifest, wanted, due } of strategies) {
        if (!fits()) {
          did.state = "behind"
          break
        }
        let markets: MarketBars[]
        try {
          markets = await marketsOf(
            { store, manifest, signal },
            newestDays(manifest, maxMarkets)
          )
        } catch (error) {
          if (signal.aborted) throw error
          failed.set(plan.id, sentenceOf(error))
          continue
        }
        for (const strategy of due) {
          if (!fits()) {
            did.state = "behind"
            break
          }
          const before = clock.now()
          const { info } = manifest
          const about = {
            parts: [{ hash: strategy.hash, share: 1 }],
            testedTs: before,
            version: info.version,
            scoring: SCORING,
            from: info.from,
            through: info.to,
          }
          let score: StrategyScore
          try {
            score = { ...about, ...testOn(strategy, markets, manifest, money) }
          } catch (error) {
            // The same days would throw again, so it waits for a new one like any other.
            const problem = sentenceOf(error)
            failed.set(`${strategy.id} on ${plan.id}`, problem)
            score = { ...about, problem }
          }
          await save(store, viewer, plan.id, wanted, { [strategy.hash]: score })
          did.tested[plan.id] = (did.tested[plan.id] ?? 0) + 1
          longest = Math.max(longest, clock.now() - before)
        }
      }
      for (const one of dueNow) {
        if (!fits()) {
          did.state = "behind"
          break
        }
        const before = clock.now()
        try {
          const score = await testSet(
            store,
            one,
            before,
            setDays,
            offers,
            signal
          )
          await saveSet(store, viewer, wantedSets, { [one.key]: score })
          did.tested.sets = (did.tested.sets ?? 0) + 1
          if ("problem" in score) failed.set(one.name, score.problem)
        } catch (error) {
          if (signal.aborted) throw error
          failed.set(one.name, sentenceOf(error))
        }
        longest = Math.max(longest, clock.now() - before)
      }
    }
  } catch (error) {
    did.state = "behind"
    if (!signal.aborted) did.problem = sentenceOf(error)
  } finally {
    cancel()
    await lease?.release().catch(() => undefined)
  }
  if (failed.size > 0) {
    did.problem ??= problemOf(failed, Object.keys(did.tested).length > 0)
  }
  return done()
}

/**
 * The same work in two parts. After a change of the scoring the first one brings back the tests
 * of our setups and of their strategies: the Strategies page offers those to start, and shows
 * these scores beside them. No bot goes by a score. The rest follows, and all other nights know
 * no first part.
 */
function inTurn(
  work: readonly Work[],
  setWork: readonly DueSet[],
  sets: readonly ScoredSet[]
): { strategies: Work[]; dueNow: DueSet[] }[] {
  const ours = new Set(
    sets.flatMap(({ parts }) => parts.map((one) => one.hash))
  )
  return [true, false].map((isFirst) => ({
    strategies: work
      .map((one) => ({
        ...one,
        due: one.due.filter(
          ({ hash }) => (one.outdated.has(hash) && ours.has(hash)) === isFirst
        ),
      }))
      .filter(({ due }) => due.length > 0),
    dueNow: setWork.filter(({ isOutdated }) => isOutdated === isFirst),
  }))
}

const LEFT: Record<ScoreStrategiesDid["state"], string | null> = {
  up_to_date: null,
  behind: "There are strategies left to test. The next run carries on.",
  busy: "Another run is testing the strategies right now.",
  no_file_storage: "The tests need file storage. Nothing was tested.",
}

/** What a dataset needs. Null while it has no days. Strategies that left the catalog leave its document. */
async function workOf(
  store: DocumentStore,
  viewer: Viewer,
  catalog: readonly ScoredStrategy[],
  plan: ScoredDataset,
  now: number
): Promise<Work | null> {
  const [manifest, record] = await Promise.all([
    loadDataset(store, plan.id),
    scoresDocument(viewer, plan.id).load(store),
  ])
  if (!manifest) return null
  const wanted = new Map(
    catalog
      .filter(({ rule }) => seriesOfMarket(rule.market).includes(plan.series))
      .map((one) => [one.hash, one])
  )
  const lines = record.value?.strategies ?? {}
  const { version } = manifest.info
  const known = record.value?.seen
  const seen = known?.version === version ? known : { version, ts: now }
  if (
    (seen !== known && Object.keys(lines).length > 0) ||
    Object.values(lines).some((line) => !isWanted(line, wanted))
  )
    await save(store, viewer, plan.id, wanted, {}, seen)
  const testedTs = (hash: string): number => lines[hash]?.testedTs ?? 0
  const dataset: SeenDataset = { manifest, seenTs: seen.ts }
  const due = [...wanted.values()]
    .filter(({ hash }) => {
      const line = lines[hash]
      const last = line && {
        ...line,
        versions: { [manifest.info.id]: line.version },
      }
      return isDue(last ?? null, [dataset], now)
    })
    .sort((a, b) => testedTs(a.hash) - testedTs(b.hash))
  const [first] = due
  return {
    ...dataset,
    plan,
    wanted,
    due,
    outdated: new Set(
      due.flatMap(({ hash }) =>
        (lines[hash]?.scoring ?? SCORING) === SCORING ? [] : [hash]
      )
    ),
    waiting: first ? testedTs(first.hash) : 0,
  }
}

const isWanted = (
  { parts }: StrategyScore,
  wanted: ReadonlyMap<string, unknown>
): boolean => parts.every(({ hash }) => wanted.has(hash))

/** Adds these lines to the dataset's document and takes out what is not wanted any more. A damaged one is written anew. */
const save = (
  store: DocumentStore,
  viewer: Viewer,
  datasetId: string,
  wanted: ReadonlyMap<string, unknown>,
  lines: Record<string, StrategyScore>,
  seen?: ScoresRecord["seen"]
): Promise<void> =>
  updateDocument(store, scoresDocument(viewer, datasetId), (saved) => ({
    ...((seen ?? saved?.seen) && { seen: seen ?? saved?.seen }),
    strategies: {
      ...Object.fromEntries(
        Object.entries(saved?.strategies ?? {}).filter(([, line]) =>
          isWanted(line, wanted)
        )
      ),
      ...lines,
    },
  }))

/**
 * The test of one strategy on the markets of one dataset, with the input that the
 * Backtest page builds (`apps/web/lib/backtest/run.ts`): the bot's reaction, the
 * account that it opens with, this one try, and the news of the days that know theirs.
 */
function testOn(
  { rule }: ScoredStrategy,
  all: readonly MarketBars[],
  { info, shards }: DatasetManifest,
  money: AccountSettings
) {
  const { markets, problem } = testable(rule, all)
  if (problem !== null) return { problem }
  const result = runBacktest({
    rule,
    reaction: BOT_REACTION,
    dataset: { id: info.id, version: info.version, lockedFrom: Infinity },
    markets,
    calendar: calendarOf(shards),
    locked: false,
    tried: 1,
    // A size that this data cannot give must not cost the result of a rule that runs without it.
    account: backtestProblem(rule, markets, money) === null ? money : undefined,
  })
  const tested = marketsFor(rule, markets)
  return {
    from: tested.reduce((ts, { openTs }) => Math.min(ts, openTs), info.to),
    days: new Set(tested.map(({ closeTs }) => Math.ceil(closeTs / DAY))).size,
    stats: result.all,
    verdict: verdictAfterTries(result.verdict, triesBar(result.all, 1)),
    ...(result.account && { account: runMoneyOf(result.account) }),
  }
}
