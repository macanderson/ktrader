import { describe, expect, it } from "vitest"

import { keyOfSet, SCORED_SETS } from "./jobs/score-sets"
import type { SetScore } from "./scores"
import { type ScoredSeries, standingsFrom } from "./standings"
import { sampleAccount, sampleKScores, sampleScore } from "./testing/scores"

const line = (hash: string, profit: number | null) =>
  sampleScore(hash, profit, 1)

const [set] = SCORED_SETS
if (!set) throw new Error("No setup is tested.")
const [part] = set.parts
if (!part) throw new Error("The setup is empty.")
const setLine = (profit: number): SetScore => ({
  parts: set.parts.map(({ hash, market }) => ({ hash, ...market })),
  ...{ testedTs: 1, versions: {}, scoring: 1, from: 0, through: 1, days: 60 },
  account: sampleAccount(sampleKScores(profit)),
})

describe("who passes the bar by the nightly tests", () => {
  const scored: ScoredSeries[] = [
    {
      series: part.market.series,
      lines: {
        best: line("best", 60),
        near: line("near", 54),
        far: line("far", 53),
        none: line("none", null),
        [part.hash]: line(part.hash, 20),
      },
    },
    { series: "KXETH15M", lines: { far: line("far", 12) } },
  ]

  it("holds each strategy against the best one on the same series", () => {
    const standing = standingsFrom(scored, null)
    const kindOf = (hash: string, series = part.market.series) =>
      standing(hash, series).kind
    expect(["best", "near", "far", "none"].map((one) => kindOf(one))).toEqual([
      "alone",
      "alone",
      "behind",
      "no_score",
    ])
    expect(kindOf("far", "KXETH15M")).toBe("alone")
    expect(kindOf(part.hash)).toBe("behind")
  })

  it("lets a strategy in that a passing setup is made of, and names the setup", () => {
    const sets = { sets: { [keyOfSet(set)]: setLine(40) } }
    expect(standingsFrom(scored, sets)(part.hash, part.market.series)).toEqual({
      kind: "in_setup",
      setups: [set.name],
    })
  })
})
