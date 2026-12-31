import { describe, expect, it } from "vitest"

import { byKProfit, type KScores, profitPoints, scoreTone } from "./account"
import { DOLLAR } from "./units"

const scored = (profit: number, safety: number, middle: number): KScores => ({
  ...{ profit, safety, days: 90, paths: 2_000, start: 100 * DOLLAR },
  ...{ low: 0, middle: middle * DOLLAR, high: middle * 2 * DOLLAR },
  ...{ profitable: 0.7, dead: 0, fall: 0.2 },
})

describe("the order by K Profit Score", () => {
  const order = (...scores: KScores[]): number[] =>
    [...scores].sort(byKProfit).map((one) => scores.indexOf(one))

  it("puts the higher score first, whatever the safety", () => {
    expect(order(scored(40, 90, 631), scored(41, 10, 661))).toEqual([1, 0])
  })

  it("puts the one that made more first where both are past the highest score", () => {
    const [much, more] = [scored(100, 60, 20_000), scored(100, 30, 90_000)]
    expect(profitPoints(much)).toBeGreaterThan(100)
    expect(order(much, more)).toEqual([1, 0])
  })

  it("puts the one that lost less first where both are below the lowest score", () => {
    expect(order(scored(1, 9, 20), scored(1, 2, 90))).toEqual([1, 0])
  })

  it("puts the safer one first where both made about the same", () => {
    // Both are 115 points: the difference is less than the test can tell.
    expect(order(scored(100, 30, 20_100), scored(100, 60, 20_000))).toEqual([
      1, 0,
    ])
    expect(order(scored(1, 1, 0), scored(1, 2, 0))).toEqual([1, 0])
  })
})

it("lights a third of the scale each in red, amber and green", () => {
  const tones = [1, 33, 34, 66, 67, 100].map(scoreTone)
  expect(tones).toEqual(["bad", "bad", "fair", "fair", "good", "good"])
})
