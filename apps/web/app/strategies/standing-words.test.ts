import { STRATEGY_VERSIONS, versionName } from "@ktrader/core/strategy/catalog"
import { expect, it } from "vitest"

import { standingWords } from "./standing-words"

it("says how a strategy stands against the best one on the same contracts", () => {
  expect(standingWords({ kind: "alone", setups: ["Both"] })).toBe(
    "Within a tenth of the best strategy there."
  )
  expect(standingWords({ kind: "in_setup", setups: ["Both", "All"] })).toBe(
    "Behind the best strategy there by itself, and part of a setup that is among the best: Both, All."
  )
  const behind = { kind: "behind", best: 60 } as const
  expect(standingWords({ ...behind, bestHash: "own" })).toBe(
    "More than a tenth behind the best strategy there, which has a K Profit Score of 60."
  )
  const best = STRATEGY_VERSIONS[0]!
  expect(standingWords({ ...behind, bestHash: best.hash })).toBe(
    `More than a tenth behind the best strategy there, ${versionName(best)}, which has a K Profit Score of 60.`
  )
  expect(standingWords({ kind: "made_nothing" })).toBe(
    "Its test there made nothing."
  )
  expect(standingWords({ kind: "no_score" })).toBe(
    "It has no K Profit Score there yet."
  )
})
