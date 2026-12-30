/**
 * Reads what the nightly tests made of the setups of the card "Our best setup", for the Bot
 * page and for the agent's `bot_status`. The page reads it once, with itself: the setups
 * then stand in their order from the start, and no button moves under a finger.
 *
 * `@ktrader/live/scores` names the two documents. The test of a set has a line of its own.
 * That of one strategy with a whole stake is the line of that strategy.
 */
import { BEST_SETUPS, type StrategySetup } from "@ktrader/core/strategy/catalog"
import { upDownOf } from "@ktrader/kalshi/coins"
import {
  isOneStrategy,
  keyOfParts,
  partsOfSetup,
} from "@ktrader/kalshi/setup-parts"
import {
  readScores,
  readSetScores,
  type SetScore,
  type StrategyScore,
} from "@ktrader/live/scores"

import { logError } from "../../server/log"
import type { BotTools } from "../api/bot/service"
import type { SetupTest, SetupTests } from "./api"

/** Null for a test that made no account: nothing can be said of the money then. */
function testOfScore(score: SetScore | StrategyScore): SetupTest | null {
  if ("problem" in score) return { problem: score.problem }
  const { days, from, through, account } = score
  return account ? { days, from, through, account } : null
}

/**
 * Where the tests of the setups of one strategy stand. An older bot trades an older
 * version of it, so every version that the setup names has a line here.
 */
const linesOfOne = (
  setups: readonly Pick<StrategySetup, "strategies">[]
): { key: string; hash: string; dataset: string }[] =>
  setups.flatMap(({ strategies: [only, ...others] }) => {
    if (only === undefined || others.length > 0) return []
    return only.versions.flatMap((id) => {
      const parts = partsOfSetup(
        { strategies: [{ ...only, versions: [id] }] },
        null
      )
      const [part] = parts ?? []
      const dataset = part && upDownOf(part.market.series)?.dataset
      return parts && part && dataset && isOneStrategy(parts)
        ? [{ key: keyOfParts(parts), hash: part.version.hash, dataset }]
        : []
    })
  })

/** Null when the tests could not be read. A setup that no night has tested has no entry. */
export async function readSetupTests(
  { store, viewer }: Pick<BotTools, "store" | "viewer">,
  setups: readonly Pick<StrategySetup, "strategies">[] = BEST_SETUPS
): Promise<SetupTests | null> {
  const ones = linesOfOne(setups)
  const datasets = [...new Set(ones.map(({ dataset }) => dataset))]
  try {
    const [sets, scores] = await Promise.all([
      readSetScores(store, viewer),
      Promise.all(datasets.map((id) => readScores(store, viewer, id))),
    ])
    const found: [string, SetScore | StrategyScore | undefined][] = [
      ...Object.entries(sets?.sets ?? {}),
      ...ones.map(
        ({ key, hash, dataset }): [string, StrategyScore | undefined] => [
          key,
          scores[datasets.indexOf(dataset)]?.strategies[hash],
        ]
      ),
    ]
    return Object.fromEntries(
      found.flatMap(([key, score]) => {
        const test = score && testOfScore(score)
        return test ? [[key, test]] : []
      })
    )
  } catch (error) {
    logError("reading the nightly tests of our setups", error)
    return null
  }
}
