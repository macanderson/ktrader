/**
 * What the nights made of the setups of the card "Our best setup", for the scenes "set" and "choose".
 * The numbers are made up. The second setup of the list has the highest K Profit Score, so
 * a test sees whether the card goes by the scores or by the list.
 */
import type { RunMoney } from "@ktrader/core/account"
import { BEST_VERSIONS, findVersion } from "@ktrader/core/strategy/catalog"
import { DOLLAR } from "@ktrader/core/units"
import type { DocumentStore, Viewer } from "@ktrader/db"
import { updateDocument } from "@ktrader/db"
import { keyOfSet, SCORED_SETS } from "@ktrader/live/jobs/score-sets"
import { scoresDocument, setScoresDocument } from "@ktrader/live/scores"

const DAY = 86_400_000
/** The midnight in UTC at which the last saved day of the scene ends. */
const THROUGH = Date.UTC(2026, 11, 28)

/** One test of so many days, in which the middle replay ended with `middle` dollars. */
const tested = (
  days: number,
  { profit, safety, middle }: { profit: number; safety: number; middle: number }
) => {
  const start = 100 * DOLLAR
  const account: RunMoney = {
    start,
    end: 150 * DOLLAR,
    days,
    kScores: {
      ...{ profit, safety, days: 90, paths: 2_000, start },
      ...{ low: 60 * DOLLAR, middle: middle * DOLLAR, high: 2_000 * DOLLAR },
      ...{ profitable: 0.8, dead: 0, fall: 0.3 },
    },
  }
  return {
    ...{ testedTs: THROUGH + DAY / 4, scoring: 1, days, account },
    ...{ from: THROUGH - days * DAY, through: THROUGH },
  }
}

export async function writeSetupTests(
  store: DocumentStore,
  viewer: Viewer
): Promise<void> {
  const scores = [
    tested(30, { profit: 20, safety: 50, middle: 251 }),
    tested(60, { profit: 40, safety: 60, middle: 631 }),
  ]
  await updateDocument(store, setScoresDocument(viewer), () => ({
    sets: Object.fromEntries(
      SCORED_SETS.flatMap((set, at) => {
        const score = scores[at]
        const parts = set.parts.map(({ hash, market }) => ({ hash, ...market }))
        return score
          ? [[keyOfSet(set), { ...score, parts, versions: { "btc-15m": "1" } }]]
          : []
      })
    ),
  }))
  // The third one is a strategy alone, so its test is the one of that strategy.
  const alone = findVersion(BEST_VERSIONS[0] ?? "")
  if (!alone) throw new Error("The catalog has changed.")
  await updateDocument(store, scoresDocument(viewer, "btc-15m"), () => ({
    strategies: {
      [alone.hash]: {
        ...tested(60, { profit: 30, safety: 70, middle: 398 }),
        parts: [{ hash: alone.hash, share: 1 }],
        version: "1",
        stats: {
          ...{ trades: 400, markets: 380, days: 60, net: 90, margin: 110 },
          ...{ t: 1.6, winRate: 0.62, avgPaid: 5_900, pnl: 50 * DOLLAR },
          ...{ fees: 4 * DOLLAR, maxDrawdown: 9 * DOLLAR },
          ...{ worstDay: -5 * DOLLAR, bestDay: 6 * DOLLAR },
        },
        verdict: "could_be_luck" as const,
      },
    },
  }))
}
