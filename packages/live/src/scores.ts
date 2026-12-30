/**
 * What the nightly tests made: for each dataset one document,
 * `strategies/<user>/scores/<datasetId>.json`, with one line for each strategy
 * of the catalog. `jobs/score-strategies.ts` writes it. The Strategies page and
 * the health check read it.
 *
 * A line is the test of its `parts`, each with its share of one account, and stands
 * under a key. A single strategy is one part with the whole share, and its key is
 * the `bodyHash` of its rule. A set of several strategies in one account would be
 * a line with more parts and a key of its own.
 */
import type { BacktestStats, BacktestVerdict } from "@ktrader/core"
import type { RunMoney } from "@ktrader/core/account"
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
