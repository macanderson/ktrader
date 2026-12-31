/**
 * What the nights made of our setups, for the scenes "set" and "choose".
 * The numbers are made up. The second setup of the list has the highest K Profit Score, so
 * a test sees whether the card goes by the scores or by the list. The data of the other
 * coins begins in the middle of the test.
 */
import type { RunMoney } from "@ktrader/core/account"
import { DOLLAR } from "@ktrader/core/units"
import type { DocumentStore, Viewer } from "@ktrader/db"
import { updateDocument } from "@ktrader/db"
import { BITCOIN, coinOfTicker } from "@ktrader/kalshi/coins"
import { keyOfSet, SCORED_SETS } from "@ktrader/live/jobs/score-sets"
import { SET_SCORING, setScoresDocument } from "@ktrader/live/scores"

const DAY = 86_400_000
/** The midnight in UTC at which the last saved day of the scene ends. */
const THROUGH = Date.UTC(2026, 11, 28)
/** How many days each test has, and how many of them have data of the other coins. */
const DAYS = 60
const DAYS_OF_OTHERS = 30

/** One test, in which the middle replay ended with `middle` dollars. */
const tested = (profit: number, safety: number, middle: number) => {
  const start = 100 * DOLLAR
  const account: RunMoney = {
    start,
    end: 150 * DOLLAR,
    days: DAYS,
    kScores: {
      ...{ profit, safety, days: 90, paths: 2_000, start },
      ...{ low: 60 * DOLLAR, middle: middle * DOLLAR, high: 2_000 * DOLLAR },
      ...{ profitable: 0.8, dead: 0, fall: 0.3 },
    },
  }
  return {
    ...{
      testedTs: THROUGH + DAY / 4,
      scoring: SET_SCORING,
      days: DAYS,
      account,
    },
    ...{ from: THROUGH - DAYS * DAY, through: THROUGH },
  }
}

export async function writeSetupTests(
  store: DocumentStore,
  viewer: Viewer
): Promise<void> {
  /** In the order of the list. */
  const scores = [
    tested(35, 55, 501),
    tested(40, 60, 631),
    tested(30, 70, 398),
    tested(20, 80, 251),
  ]
  await updateDocument(store, setScoresDocument(viewer), () => ({
    sets: Object.fromEntries(
      SCORED_SETS.flatMap((set, at) => {
        const score = scores[at]
        const parts = set.parts.map(({ hash, market }) => ({ hash, ...market }))
        const joined = set.parts.map(({ market }) =>
          coinOfTicker(market.series) === BITCOIN
            ? null
            : THROUGH - DAYS_OF_OTHERS * DAY
        )
        const versions = { "btc-15m": "1" }
        return score
          ? [[keyOfSet(set), { ...score, parts, joined, versions }]]
          : []
      })
    ),
  }))
}
