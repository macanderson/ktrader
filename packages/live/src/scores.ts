/**
 * What the nightly tests made. `jobs/score-strategies.ts` writes two kinds of documents:
 *
 * - `strategies/<user>/scores/<datasetId>.json`, one for each dataset, with a line for
 *   each strategy of the catalog under the `bodyHash` of its rule. The Strategies page
 *   and the health check read it.
 * - `strategies/<user>/scores/sets.json`, with a line for each set of strategies that
 *   a setup starts in one account, under its `setKey`. A set can read several datasets, so
 *   it has no place in the document of one. The Strategies page and the health check read it.
 *
 * Every line says by which way of scoring it was made. After a change of that the job makes all
 * of them again, which takes hours, and a score of the old way does not compare with one of the
 * new. So `readScores` and `readSetScores` leave the old ones out: a strategy without a new one
 * counts as not tested yet, for pages, the agent, orders by score and whatever is kept. The job
 * and the health check read the documents themselves, because an old line is a test that is due.
 */
import type { BacktestStats, BacktestVerdict } from "@ktrader/core"
import type { RunMoney } from "@ktrader/core/account"
import { EVERY_SERIES, type PlanMarket } from "@ktrader/core/plan-legs"
import { SCORING } from "@ktrader/core/sim/scoring"
import {
  type DocumentStore,
  type JsonDocument,
  jsonDocument,
  type Viewer,
} from "@ktrader/db"
import { tenantFolder } from "@ktrader/db/tenant-documents"
import {
  type Check,
  isAmount,
  isCount,
  isId,
  isMoment,
  isText,
  listOf,
  orMissing,
  recordOf,
  shape,
} from "@ktrader/db/check"

import { DATASETS } from "./jobs/history"
import { type Caller, SEALED_WORDS, sealedAfter, sealedFor } from "./jobs/seal"
import { isRunMoney, isStats, isVerdict } from "./result-checks"

/** Raise this when the same days would give a set other results than before. `SCORING` is that of a strategy by itself. */
export const SET_SCORING = 4

/** Those of the lines that were made by this way of scoring. */
const madeBy = <Line extends { scoring: number }>(
  scoring: number,
  lines: Readonly<Record<string, Line>>
): Record<string, Line> =>
  Object.fromEntries(
    Object.entries(lines).filter(([, line]) => line.scoring === scoring)
  )

export interface ScorePart {
  /** `bodyHash` of its rule. */
  hash: string
  /** Its share of the account, above 0 and up to 1. */
  share: number
}

interface ScoreBase {
  parts: ScorePart[]
  testedTs: number
  /** `info.version` of the dataset that was tested. A new day, or new odds, give another one. */
  version: string
  /** `SCORING` of the job at that time. */
  scoring: number
  /** The first open and the newest close of the data that the test had. */
  from: number
  through: number
}

export type StrategyScore = ScoreBase &
  (
    | {
        /** Days (UTC) with a market that was tested. */
        days: number
        stats: BacktestStats
        verdict: BacktestVerdict
        /** Missing when this data cannot say what size the account's trades would have. */
        account?: RunMoney
      }
    /** Why this strategy cannot be tested on this data, in plain words. */
    | { problem: string }
  )

export interface ScoresRecord {
  /** By the line's key. */
  strategies: Record<string, StrategyScore>
  /** The dataset's version as the job last saw it, and since when: it waits for a version to stand still. */
  seen?: { version: string; ts: number }
}

/** One strategy of a set: what it trades, its share, and whether that share grows (`PlanMarket`). */
export interface SetScorePart extends PlanMarket {
  /** `bodyHash` of its rule. */
  hash: string
}

interface SetScoreBase {
  /** In the order of the set. */
  parts: SetScorePart[]
  testedTs: number
  /** `info.version` of each dataset that was tested, by its id. */
  versions: Record<string, string>
  /** `SET_SCORING` of the job at that time. */
  scoring: number
}

/** The test of one or several strategies in one account. */
export type SetScore = SetScoreBase &
  (
    | {
        /** The first open and the last close of the days that were tested (`runSetBacktest`). */
        from: number
        through: number
        /** How many days (UTC) those are. */
        days: number
        /**
         * In the order of `parts`: since when a strategy is in the test whose data begins
         * later. Null for the others. Missing in a line from before a strategy could join
         * later: then all were in it from the start.
         */
        joined?: (number | null)[]
        account: RunMoney
      }
    /** Why this set cannot be tested, in plain words. */
    | { problem: string }
  )

export interface SetScoresRecord {
  /** By `setKey`. */
  sets: Record<string, SetScore>
}

const base = {
  parts: listOf(shape<ScorePart>({ hash: isId, share: isAmount })),
  testedTs: isMoment,
  version: isId,
  scoring: isCount,
  from: isMoment,
  through: isMoment,
}

const isTested = shape<Extract<StrategyScore, { stats: BacktestStats }>>({
  ...base,
  days: isCount,
  stats: isStats,
  verdict: isVerdict,
  account: orMissing(isRunMoney),
})
const isUntested = shape<Extract<StrategyScore, { problem: string }>>({
  ...base,
  problem: isText,
})
const isScore: Check<StrategyScore> = (value): value is StrategyScore =>
  isTested(value) || isUntested(value)

const isRecord = shape<ScoresRecord>({
  strategies: recordOf(isScore),
  seen: orMissing(shape({ version: isId, ts: isMoment })),
})

export const scoresDocument = (
  viewer: Viewer,
  datasetId: string
): JsonDocument<ScoresRecord> =>
  jsonDocument(
    `${tenantFolder("strategies", viewer)}scores/${datasetId}.json`,
    (saved) => (isRecord(saved) ? saved : null)
  )

/** The numbers of a test that read sealed days, taken off it. It keeps its place, with the reason. */
function withoutNumbers(score: StrategyScore): StrategyScore {
  const { parts, testedTs, version, scoring, from, through } = score
  return {
    ...{ parts, testedTs, version, scoring, from, through },
    problem: SEALED_WORDS,
  }
}

/**
 * The scores that compare with one another: those of today's `SCORING`. Null while no test of this dataset was written down, or when the document is damaged.
 *
 * @param caller An agent gets no number of a test that read a sealed day (`jobs/seal.ts`).
 */
export const readScores = async (
  store: DocumentStore,
  viewer: Viewer,
  datasetId: string,
  caller: Caller
): Promise<ScoresRecord | null> => {
  const { value } = await scoresDocument(viewer, datasetId).load(store)
  if (!value) return null
  const series = DATASETS.find(({ id }) => id === datasetId)?.series ?? ""
  const sealed = sealedAfter(series, caller)
  const strategies = Object.entries(madeBy(SCORING, value.strategies)).map(
    ([key, score]) =>
      [key, score.through > sealed ? withoutNumbers(score) : score] as const
  )
  return { ...value, strategies: Object.fromEntries(strategies) }
}

const setBase = {
  parts: listOf(
    shape<SetScorePart>({
      hash: isId,
      series: isId,
      share: isAmount,
      grows: (value): value is true | undefined =>
        value === undefined || value === true,
    })
  ),
  testedTs: isMoment,
  versions: recordOf(isId),
  scoring: isCount,
}
const isTestedSet = shape<Extract<SetScore, { account: RunMoney }>>({
  ...setBase,
  from: isMoment,
  through: isMoment,
  days: isCount,
  joined: orMissing(
    listOf((value): value is number | null => value === null || isMoment(value))
  ),
  account: isRunMoney,
})
const isUntestedSet = shape<Extract<SetScore, { problem: string }>>({
  ...setBase,
  problem: isText,
})
const isSetRecord = shape<SetScoresRecord>({
  sets: recordOf(
    (value): value is SetScore => isTestedSet(value) || isUntestedSet(value)
  ),
})

export const setScoresDocument = (
  viewer: Viewer
): JsonDocument<SetScoresRecord> =>
  jsonDocument(
    `${tenantFolder("strategies", viewer)}scores/sets.json`,
    (saved) => (isSetRecord(saved) ? saved : null)
  )

/** The same for a set: one of its parts is enough. */
const withoutSealedSet = (score: SetScore, caller: Caller): SetScore => {
  if ("problem" in score) return score
  const { parts, testedTs, versions, scoring, through } = score
  const sealed = Math.min(
    ...parts.flatMap(({ series }) =>
      series === EVERY_SERIES
        ? Object.values(sealedFor(caller))
        : sealedAfter(series, caller)
    )
  )
  return through > sealed
    ? { ...{ parts, testedTs, versions, scoring }, problem: SEALED_WORDS }
    : score
}

/** Those of today's `SET_SCORING`, as in `readScores`. Null while no set was tested, or when the document is damaged. */
export const readSetScores = async (
  store: DocumentStore,
  viewer: Viewer,
  caller: Caller
): Promise<SetScoresRecord | null> => {
  const { value } = await setScoresDocument(viewer).load(store)
  return (
    value && {
      sets: Object.fromEntries(
        Object.entries(madeBy(SET_SCORING, value.sets)).map(([key, score]) => [
          key,
          withoutSealedSet(score, caller),
        ])
      ),
    }
  )
}
