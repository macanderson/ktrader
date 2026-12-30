/**
 * What the nightly tests made. `jobs/score-strategies.ts` writes two kinds of documents:
 *
 * - `strategies/<user>/scores/<datasetId>.json`, one for each dataset, with a line for
 *   each strategy of the catalog under the `bodyHash` of its rule. The Strategies page
 *   and the health check read it.
 * - `strategies/<user>/scores/sets.json`, with a line for each set of strategies that
 *   the card "Our best setup" starts in one account, under its `setKey`. A set can read
 *   several datasets, so it has no place in the document of one. The card and the health
 *   check read it.
 */
import type { BacktestStats, BacktestVerdict } from "@ktrader/core"
import type { RunMoney } from "@ktrader/core/account"
import type { PlanMarket } from "@ktrader/core/plan-legs"
import {
  type DocumentStore,
  type JsonDocument,
  jsonDocument,
  type Viewer,
} from "@ktrader/db"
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

import { isRunMoney, isStats, isVerdict } from "./result-checks"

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
  { userId }: Viewer,
  datasetId: string
): JsonDocument<ScoresRecord> =>
  jsonDocument(`strategies/${userId}/scores/${datasetId}.json`, (saved) =>
    isRecord(saved) ? saved : null
  )

/** Null while no test of this dataset was written down, or when the document is damaged. */
export const readScores = async (
  store: DocumentStore,
  viewer: Viewer,
  datasetId: string
): Promise<ScoresRecord | null> =>
  (await scoresDocument(viewer, datasetId).load(store)).value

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

export const setScoresDocument = ({
  userId,
}: Viewer): JsonDocument<SetScoresRecord> =>
  jsonDocument(`strategies/${userId}/scores/sets.json`, (saved) =>
    isSetRecord(saved) ? saved : null
  )

/** Null while no set was tested, or when the document is damaged. */
export const readSetScores = async (
  store: DocumentStore,
  viewer: Viewer
): Promise<SetScoresRecord | null> =>
  (await setScoresDocument(viewer).load(store)).value
