/** Made-up nightly tests with K scores, for the tests and samples of what reads them (`scores.ts`). */
import type { KScores, RunMoney } from "@ktrader/core/account"
import { SCORING } from "@ktrader/core/sim/scoring"
import { DOLLAR } from "@ktrader/core/units"
import { updateDocument } from "@ktrader/db"
import type { DocumentStore, Viewer } from "@ktrader/db"

import { scoresDocument, type StrategyScore } from "../scores"

const DAY = 86_400_000
const START = 100 * DOLLAR

export const sampleKScores = (
  profit: number,
  safety = 50,
  middle = 200
): KScores => ({
  ...{ profit, safety, days: 90, paths: 2_000, start: START },
  ...{ low: 60 * DOLLAR, middle: middle * DOLLAR, high: 2_000 * DOLLAR },
  ...{ profitable: 0.8, dead: 0, fall: 0.3 },
})

export const sampleAccount = (kScores: KScores, days = 60): RunMoney => ({
  ...{ start: START, end: 150 * DOLLAR, days, kScores },
})

/** @param profit The K Profit Score. Null for a strategy that cannot be tested there. */
export function sampleScore(
  hash: string,
  profit: number | null,
  through: number,
  safety?: number
): StrategyScore {
  const about = {
    parts: [{ hash, share: 1 }],
    ...{ testedTs: through, version: "1", scoring: SCORING },
    ...{ from: through - 60 * DAY, through },
  }
  if (profit === null)
    return { ...about, problem: "No day of this data has the odds." }
  return {
    ...about,
    days: 60,
    stats: {
      ...{ trades: 840, markets: 840, days: 60, net: 120, margin: 80 },
      ...{ t: 1.6, winRate: 0.9, avgPaid: 8_500, pnl: 1_008_000 },
      ...{ fees: 84_000, maxDrawdown: 2 * DOLLAR },
      ...{ worstDay: -1 * DOLLAR, bestDay: 120_000 },
    },
    verdict: "could_be_luck",
    account: sampleAccount(sampleKScores(profit, safety)),
  }
}

/** @param profits By the `bodyHash` of each strategy. Lines that are there stay. */
export const writeSampleScores = (
  store: DocumentStore,
  viewer: Viewer,
  datasetId: string,
  profits: Readonly<Record<string, number | null>>,
  through: number
): Promise<void> =>
  updateDocument(store, scoresDocument(viewer, datasetId), (saved) => ({
    strategies: {
      ...saved?.strategies,
      ...Object.fromEntries(
        Object.entries(profits).map(([hash, profit]) => [
          hash,
          sampleScore(hash, profit, through),
        ])
      ),
    },
  }))
