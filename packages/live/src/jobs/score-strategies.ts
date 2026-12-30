/**
 * Runs the Backtest page's own test for every strategy of the catalog on every
 * saved dataset, so that each one has its numbers and its K scores without anybody
 * asking. It asks Kalshi for nothing: it reads the days that the history job saved.
 * It changes nothing that a bot reads.
 *
 * A pair of strategy and dataset is due when it was never tested, when `SCORING` has
 * changed, or when the dataset has another version than at its last test (a new day,
 * or new nightly odds in old days). A version that changes again and again while old
 * days get their odds is waited out: it must have stood still for an hour, or the
 * last test be a day old. Pairs that were never tested come first, then the oldest test.
 *
 * A dataset is held whole in the function, and it grows by a day every day. So only
 * its newest days are read, up to `MAX_MARKETS`. At that size a test of the hourly
 * levels takes about 1 GB at its peak (measured on made-up days of 50 levels an hour,
 * about 140 MB of saved days for 70,000 markets), in a function of 2 GB. It is some
 * 80 days of the hourly levels, and years of 15-minute contracts.
 *
 * All days count, also the four newest weeks. Those are locked for rules that somebody
 * is still shaping. A strategy of the catalog never changes, and `../strategies.ts`
 * already follows each one on the newest days.
 *
 * A strategy with nightly numbers is tested on the days that have those odds. Days
 * before the first night do not count as days without a trade.
 *
 * Each result is written at once, so a run that is cut off loses one test at most.
 */
import type { MarketBars } from "@ktrader/core"
import { BOT_REACTION } from "@ktrader/core"
import { DEFAULT_ACCOUNT, runMoneyOf } from "@ktrader/core/account"
import { numbersOf } from "@ktrader/core/pricing/nightly"
import {
  backtestProblem,
  marketsFor,
  runBacktest,
} from "@ktrader/core/sim/backtest"
import {
  type CatalogVersion,
  STRATEGY_VERSIONS,
} from "@ktrader/core/strategy/catalog"
import { triesBar, verdictAfterTries } from "@ktrader/core/tries"
import type { DatasetManifest, DocumentStore, Viewer } from "@ktrader/db"
import { loadDataset, readShard, unpackBars, updateDocument } from "@ktrader/db"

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

/** Raise this when the same days would give other results than before. */
export const SCORING = 1
export const SCORE_LEASE = "score-strategies"

const SECOND = 1_000
const DAY = 86_400_000
const END_MARGIN_MS = 15 * SECOND
const LEASE_MARGIN_MS = 30 * SECOND
/** Days read at once. */
const AT_ONCE = 3
/** See the top of the file: the newest days with up to this many markets are tested. */
export const MAX_MARKETS = 100_000
const STOOD_STILL_MS = 3_600_000

export type ScoredStrategy = Pick<CatalogVersion, "id" | "hash" | "rule">
export type ScoredDataset = Pick<DatasetPlan, "id" | "series">

export interface ScoreStrategiesRequest extends JobTools {
  /** Whose documents the results go to. */
  viewer: Viewer
  catalog?: readonly ScoredStrategy[]
  datasets?: readonly ScoredDataset[]
  maxMarkets?: number
}

export interface ScoreStrategiesDid {
  state: "up_to_date" | "behind" | "busy" | "no_file_storage"
  /** Tests that were written down, by dataset. */
  tested: Record<string, number>
  /** What went wrong. A strategy or a dataset that failed leaves the others alone. */
  problem: string | null
}

/** The work of one dataset. */
interface Work {
  plan: ScoredDataset
  manifest: DatasetManifest
  /** Every strategy that trades this kind of market, by key. */
  wanted: ReadonlyMap<string, ScoredStrategy>
  /** The ones to test, the longest waiting first. */
  due: ScoredStrategy[]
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
    maxMarkets = MAX_MARKETS,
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
    const found = await Promise.all(
      datasets.map((plan) => workOf(store, viewer, catalog, plan, startedTs))
    )
    // The sort keeps the order of `DATASETS` among equals: Bitcoin's 15 minutes first.
    const work = found
      .filter((one) => one !== null)
      .filter(({ due }) => due.length > 0)
      .sort((a, b) => a.waiting - b.waiting)
    if (work.length === 0) return done()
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
    for (const { plan, manifest, wanted, due } of work) {
      if (!fits()) {
        did.state = "behind"
        break
      }
      let markets: MarketBars[]
      try {
        markets = await marketsOf(store, manifest, maxMarkets, signal)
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
          score = { ...about, ...testOn(strategy, markets, manifest) }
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
  const due = [...wanted.values()]
    .filter(({ hash }) => {
      const line = lines[hash]
      if (line?.scoring !== SCORING) return true
      return (
        line.version !== version &&
        (now - seen.ts >= STOOD_STILL_MS || now - line.testedTs >= DAY)
      )
    })
    .sort((a, b) => testedTs(a.hash) - testedTs(b.hash))
  const [first] = due
  return {
    plan,
    manifest,
    wanted,
    due,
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

/** The markets of the newest days of a dataset, up to `maxMarkets`, oldest first. Read a few days at a time. */
async function marketsOf(
  store: DocumentStore,
  manifest: DatasetManifest,
  maxMarkets: number,
  signal: AbortSignal
): Promise<MarketBars[]> {
  let first = manifest.shards.length
  for (let held = 0; first > 0; first--) {
    held += manifest.shards[first - 1]?.markets ?? 0
    if (held > maxMarkets && first < manifest.shards.length) break
  }
  const shards = manifest.shards.slice(first)
  const byDay = new Array<MarketBars[]>(shards.length)
  let next = 0
  const read = async (): Promise<void> => {
    for (let at = next++; at < shards.length; at = next++) {
      const shard = shards[at]
      if (!shard) return
      signal.throwIfAborted()
      const packed = await readShard(store, manifest, shard)
      if (!packed)
        throw new Error(
          "A saved day of the data is missing or damaged. The next run reads it again."
        )
      byDay[at] = unpackBars(packed)
    }
  }
  await Promise.all(Array.from({ length: AT_ONCE }, read))
  return byDay.flat()
}

/**
 * The test of one strategy on the markets of one dataset, with the input that the
 * Backtest page builds (`apps/web/lib/backtest/run.ts`): the bot's reaction, the
 * account that it opens with, and this one try. A dataset's days carry no list
 * of news, so there is no calendar.
 */
function testOn(
  { rule }: ScoredStrategy,
  all: readonly MarketBars[],
  { info }: DatasetManifest
) {
  const isNightly = numbersOf(rule) === "nightly"
  const markets = isNightly
    ? all.filter(
        ({ nightly, numbers }) => nightly !== undefined || numbers === "nightly"
      )
    : all
  if (isNightly && markets.length === 0 && all.length > 0)
    return { problem: "No day of this data has the nightly numbers yet." }
  const problem = backtestProblem(rule, markets)
  if (problem !== null) return { problem }
  const result = runBacktest({
    rule,
    reaction: BOT_REACTION,
    dataset: { id: info.id, version: info.version, lockedFrom: Infinity },
    markets,
    locked: false,
    tried: 1,
    // A size that this data cannot give must not cost the result of a rule that runs without it.
    account:
      backtestProblem(rule, markets, DEFAULT_ACCOUNT) === null
        ? DEFAULT_ACCOUNT
        : undefined,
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
