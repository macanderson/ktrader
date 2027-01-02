import { expect, it } from "vitest"

import type { KScores } from "../account"
import { MIN_DAYS_TO_DRAW } from "../sim/account"
import { MIN_DAYS } from "../sim/stats"
import { byRank, type Ranked } from "./rank"

const each = (net: number, days: number): Ranked["each"] => ({
  ...{ net, days, trades: days * 10, margin: 50 },
})
const scored = (profit: number): Ranked => ({
  scores: { profit, safety: 1, start: 100, middle: 100 } as KScores,
  each: each(-900, MIN_DAYS),
})
const unscored = (net: number, days: number): Ranked => ({
  scores: null,
  each: each(net, days),
})

it("puts scores first, then averages of enough days, then the rest as they stood", () => {
  const [low, high] = [scored(1), scored(40)]
  const [lost, lostMore] = [unscored(-100, MIN_DAYS), unscored(-300, 46)]
  const [rare, never] = [
    unscored(2_700, MIN_DAYS - 1),
    { scores: null, each: null },
  ]
  expect([never, lostMore, rare, low, lost, high].sort(byRank)).toEqual([
    ...[high, low, lost, lostMore],
    ...[never, rare],
  ])
})

it("asks for as many days as a score does", () => {
  expect(MIN_DAYS).toBe(MIN_DAYS_TO_DRAW)
})
