/**
 * The job that runs every minute.
 *
 * It keeps what ktrader has learned up to date, writes down what the odds were
 * for every contract being followed, and looks up what became of the contracts
 * that have finished. Predictions are written before their result is known and
 * never changed: `recordMinute` keeps the first one it gets for a minute. They are
 * saved before anything else is looked up, because nobody can make them later.
 *
 * The database is only touched by `flushJournal`, once a quarter of an hour.
 */
import type { ContractView, Desk, Prediction, SavedSpot } from "@ktrader/core"
import { DOLLAR } from "@ktrader/core"
import { FEATURE_VERSION } from "@ktrader/core/learning/features"
import { createEngine } from "@ktrader/core/live/engine"
import type { Engine, EngineSettings } from "@ktrader/core/live/engine"
import { buildPrediction } from "@ktrader/core/records/prediction"
import type { Db, FlushReport, Minute } from "@ktrader/db"
import { flushJournal, notePayouts, recordMinute } from "@ktrader/db"
import { isNearlyFull, spaceInWords } from "@ktrader/db/journal"
import type { Viewer } from "@ktrader/db/viewer"
import type { watchExchanges } from "@ktrader/feeds/exchanges/watch"
import { BITCOIN_15M } from "@ktrader/kalshi/coins"
import type { Coin } from "@ktrader/kalshi/coins"

import type { BarsLoader } from "../bars"
import type { MinuteHistory } from "../history"
import type { Hub } from "../hub"
import { readLearned } from "../trust"
import { readDesk } from "./desk"
import { learn, sentenceOf } from "./learn"
import type { LearnReport } from "./learn"
import { readNewsDocument } from "./news"
import type { JobReport, JobTools, Missing } from "./report"
import { finishedBy, reportOf } from "./report"
import { collectResults, followPredictions } from "./results"
import type { ResultsReport, ResultsRest } from "./results"
import { watchSpot } from "./spot"

const SECOND = 1_000
/** Bitcoin's move over the last ten seconds is one of the things the odds rest on. */
const LISTEN_MS = 11 * SECOND
/** A hub that has nothing after this long has trouble that waiting will not cure. */
const DESK_PATIENCE_MS = 25 * SECOND
/** Finished contracts are looked up for this long. What is left waits a minute. */
const RESULTS_MS = 30 * SECOND
/** Everything stops this long before the function would be cut off. */
const END_MARGIN_MS = 10 * SECOND
/** Copying a quarter of an hour into the database is not started with less time than this. */
const FLUSH_NEEDS_MS = 15 * SECOND

/**
 * Says which odds a prediction came from. Change it whenever the way the engine
 * works out odds changes, so that old and new predictions can be told apart.
 */
export const MODEL_VERSION = "engine-1"

/**
 * The journal is one for everybody, so its predictions use one set of settings
 * and not one person's own. They never change: the sizes in the journal stay
 * comparable from year to year, whatever a new visitor starts with.
 */
export const JOURNAL_SETTINGS: EngineSettings = {
  bankroll: 1_000 * DOLLAR,
  risk: "standard",
}

export interface MinuteRequest extends JobTools {
  /** A hub of its own that also estimates the index from these exchanges, ready to start. */
  openHub: (watch: typeof watchExchanges) => Hub
  watchExchanges: typeof watchExchanges
  rest: ResultsRest
  /** Finished markets, for learning. Keep one: it remembers the charts it has read. */
  load: BarsLoader
  /** The last hours by the minute of the coin that the hub is about, Bitcoin's when none is named. Keep one as well. */
  history: (now: number, coin?: Coin) => Promise<MinuteHistory>
  viewer: Viewer
  /** The permanent journal. Null when there is none. */
  openDb?: () => Promise<Db | null>
  /** False when no database is set up. The job only finds that out by itself once a quarter of an hour. */
  hasDatabase?: boolean
}

export interface MinuteDid {
  learning: LearnReport
  /** Whether contracts, prices, trades and Bitcoin were all in when the odds were read. */
  desk: "whole" | "partial" | "failed"
  /** Predictions that are in the journal now. */
  predictions: number
  results: ResultsReport
  /** Rows the journal refused, by key. */
  rejected: string[]
  /** Null when there was no time left to copy the journal into the database. */
  journal: FlushReport | null
  problems: string[]
}

export async function runMinute(
  request: MinuteRequest
): Promise<JobReport<MinuteDid>> {
  const { store, clock, signal, viewer } = request
  const startedTs = clock.now()
  const end = request.deadline - END_MARGIN_MS
  const problems: string[] = []
  const missing: Missing[] = []

  // Learning reads a lot when it is behind and nothing when it is not, so it runs alongside.
  const learning = learn({
    store,
    load: request.load,
    viewer,
    clock,
    until: end - END_MARGIN_MS,
    signal,
  })

  const attempt = async <T>(work: Promise<T>, otherwise: T): Promise<T> => {
    try {
      return await work
    } catch (error) {
      problems.push(sentenceOf(error))
      return otherwise
    }
  }

  const predictions = await attempt(predict(request, end), null)
  if (predictions && !predictions.hasHistory)
    problems.push(
      "Bitcoin's last hours could not be read in time, so this minute has no odds."
    )

  const rejected: string[] = []
  /** Whether the rows are in the journal now. */
  const record = async (rows: Partial<Minute>): Promise<boolean> => {
    const recorded = await attempt(recordMinute(store, startedTs, rows), null)
    rejected.push(...(recorded?.rejected ?? []))
    return recorded !== null
  }

  // The odds of this minute cannot be made again. A result can still be looked up later.
  const odds = predictions?.rows ?? []
  const isSaved = await record({ predictions: odds })
  const written = isSaved ? odds.length - rejected.length : 0
  if (isSaved)
    await attempt(followPredictions(store, odds, clock.now()), undefined)

  const results = await attempt(
    collectResults({
      store,
      rest: request.rest,
      clock,
      until: Math.min(clock.now() + RESULTS_MS, end - FLUSH_NEEDS_MS),
      signal,
    }),
    null
  )

  // Only what is written down may be forgotten as waiting.
  if (results && (await record(results.rows)))
    await attempt(
      notePayouts(store, results.payouts).then(() => results.commit()),
      undefined
    )

  let journal: FlushReport | null = null
  let copyFailed = false
  if (end - clock.now() >= FLUSH_NEEDS_MS) {
    journal = await attempt(
      flushJournal(store, clock.now(), request.openDb),
      null
    )
    copyFailed = journal === null
  }
  const space = journal?.space ?? null
  if (space && isNearlyFull(space)) problems.push(spaceInWords(space))
  if (journal?.status === "no_database" || request.hasDatabase === false)
    missing.push("database")

  const learned = await learning
  if (learned.problem) problems.push(learned.problem)
  const waiting = results?.report.waiting ?? 0
  const left = [
    learned.state === "behind" || learned.state === "busy"
      ? "There are finished markets left to learn from."
      : null,
    waiting > 0
      ? `${waiting} finished ${waiting === 1 ? "event waits" : "events wait"} for a result or for their trades to be counted.`
      : null,
    journal && journal.waiting > 0
      ? `${journal.waiting} journal ${journal.waiting === 1 ? "minute waits" : "minutes wait"} to be copied into the database.`
      : null,
  ].filter((line) => line !== null)

  // Everything else a minute does can be made up for later, or is said in `problems`.
  const failed = [
    written > 0 ? null : "No odds were written down for this minute.",
    copyFailed ? "The journal could not be copied into the database." : null,
    journal?.status === "database_full"
      ? "The database has reached the journal's limit, so nothing more is copied into it."
      : null,
  ].filter((line) => line !== null)

  return reportOf("minute", request, startedTs, {
    missing,
    failed: failed.length > 0 ? failed.join(" ") : null,
    did: {
      learning: learned,
      desk: predictions?.desk ?? "failed",
      predictions: written,
      results: results?.report ?? {
        outcomes: 0,
        tapes: 0,
        waiting: 0,
        between: 0,
        gaveUp: 0,
        tapesGivenUp: 0,
        problem: null,
      },
      rejected,
      journal,
      problems,
    },
    left: left.length > 0 ? left.join(" ") : null,
  })
}

/** The odds of this minute for every contract on the desk. */
async function predict(
  request: MinuteRequest,
  end: number
): Promise<{
  rows: Prediction[]
  desk: "whole" | "partial"
  /** False when Bitcoin's last hours could not be read in time. */
  hasHistory: boolean
}> {
  const { store, clock, signal } = request
  const now = clock.now()
  // The hub says whose contracts it lists. An engine of another coin would have no odds for them.
  const spot = watchSpot(request.watchExchanges)
  const hub = request.openHub(spot.watchExchanges)
  const { coin } = hub.of ?? BITCOIN_15M
  const engine = createEngine({
    coin: coin.id,
    tradingHours: coin.tradingHours,
    closes: [],
    learned: {},
    events: [],
    settings: JOURNAL_SETTINGS,
  })
  const until = Math.min(now + DESK_PATIENCE_MS, end - RESULTS_MS)
  // Each part on its own: odds without the calendar are better than no odds.
  const history = request.history(now, coin).then(
    ({ closes }) => {
      engine.update({ closes })
      return closes.length > 0
    },
    () => false
  )
  const calendar = readNewsDocument(store).then(
    (news) => engine.update({ events: news?.events ?? [] }),
    () => undefined
  )
  let hasHistory = false

  const reading = await readDesk({
    openHub: () => hub,
    engine,
    clock,
    listenMs: LISTEN_MS,
    needsIndex: true,
    until,
    signal,
    async beforeRead() {
      // Neither is worth being late for. Without the history there are no odds this minute.
      const [isInTime] = await Promise.all([
        finishedBy(clock, until, history),
        finishedBy(clock, until, calendar),
      ])
      hasHistory = isInTime && (await history)
      // As late as possible: the learner may just have finished a night.
      engine.update({ learned: await readLearned(store) })
    },
  })
  return {
    rows: predictionsOf(
      reading.desk,
      engine,
      reading.ts,
      spot.read(reading.ts)
    ),
    desk: reading.isWhole ? "whole" : "partial",
    hasHistory,
  }
}

const contractsOn = ({ current, next, hours }: Desk): ContractView[] => [
  ...[current, next].filter((window) => window !== null),
  ...hours.flatMap(({ above, ranges }) => [...above, ...ranges]),
]

/**
 * One prediction for every contract whose odds a trading rule would be allowed
 * to act on: with odds of our own, and a Bitcoin price that is fresh and comes
 * from more than one exchange. Anything else would be scored as ktrader's
 * opinion without being one.
 *
 * The pick is saved as the card shows it to somebody who opens the page in this
 * minute. A page that stays open keeps the side it showed last until the odds or
 * the price have clearly moved. The job does not: every run starts an engine of
 * its own, so a saved pick can be worked out again from its own row and never
 * depends on whether the job ran the minute before. Only `side` could differ, and
 * only near the edge. The likely finish never rests on what came before.
 */
export function predictionsOf(
  desk: Desk,
  engine: Pick<Engine, "features" | "view">,
  now: number,
  spot: SavedSpot | null
): Prediction[] {
  const { index } = desk
  if (!index) return []
  return contractsOn(desk).flatMap(({ spec, score, quote, plan }) => {
    const features = engine.features(spec.ticker, now)
    if (!features || engine.view(spec.ticker, now)?.model == null) return []
    const prediction = buildPrediction({
      spec,
      score,
      quote,
      plan,
      index,
      spot,
      features,
      featureVersion: FEATURE_VERSION,
      modelVersion: MODEL_VERSION,
    })
    return prediction ? [prediction] : []
  })
}
