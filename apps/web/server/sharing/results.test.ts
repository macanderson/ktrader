import { findVersion } from "@ktrader/core/strategy/catalog"
import { neverFollowedProblem } from "@ktrader/live/strategies"
import { expect, it } from "vitest"

import type { StrategyRow } from "../../app/strategies/load"

import { scoresOf, seriesFor } from "./results"

/** A version of the catalog with saved days on its contracts, before any night has a line on it. */
const waiting = (id: string): StrategyRow => {
  const version = findVersion(id)
  if (!version) throw new Error(`No version ${id} in the catalog.`)
  const { rule } = version
  const series = seriesFor(rule)
  return {
    ...{ rule, backtested: null, coins: [] },
    nightly: [{ series, market: series, line: null }],
    neverTested: neverFollowedProblem(version),
  } as unknown as StrategyRow
}

it.each(["pace-test@2", "big-orders@1"])(
  "promises no score of %s, which never gets a test, and says why",
  (id) => {
    const row = waiting(id)
    expect(row.neverTested).toEqual(expect.any(String))
    expect(scoresOf(row)).toEqual({ scores: null, unscored: row.neverTested })
  }
)

it("says of a version that gets a test that its scores are to come", () => {
  expect(scoresOf(waiting("pace-test@1")).unscored).toBe("No scores yet")
})
