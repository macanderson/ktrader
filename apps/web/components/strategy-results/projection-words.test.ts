import type { KScores, TestBasis } from "@ktrader/core/account"
import { DOLLAR } from "@ktrader/core/units"
import { describe, expect, it } from "vitest"

import { endsWords, projectionWords } from "./projection-words"

const ends = (low: number, middle: number, high: number) => ({
  low: low * DOLLAR,
  middle: middle * DOLLAR,
  high: high * DOLLAR,
  profitable: 0.5,
})
const basis: TestBasis = {
  from: Date.UTC(2026, 9, 3, 12),
  to: Date.UTC(2026, 11, 5, 12),
  trades: 1_412,
  tradingDays: 44,
  net: 230,
  margin: 110,
  tradesADay: 20,
  lately: 12.5,
  isLocked: false,
  looks: 500,
}
const scores: KScores = {
  ...ends(80, 190, 840),
  ...{ profit: 14, safety: 48, days: 90, paths: 2_000 },
  ...{ start: 100 * DOLLAR, dead: 0, fall: 0.3 },
  basis,
  weaker: { half: ends(70, 130, 400), none: ends(52, 71, 140) },
}
const sourceOf = (more: Partial<TestBasis>) =>
  projectionWords({ ...scores, basis: { ...basis, ...more } }).source

describe("the words of a projection", () => {
  it("lead with the range from no edge to all of it, and say what is in the middle", () => {
    expect(projectionWords(scores)).toMatchObject({
      range:
        "In 90 days $100 became between $52 and $840, at 375 trades a month, as in the last four weeks of the test",
      inside:
        "The low end is with no edge left, the high end with all the edge of the test, each from 2,000 replays, without the worst and the best 5 of 100. In the middle it was $71 with no edge, $130 with half of it and $190 with all of it.",
    })
    expect(endsWords(scores)).toBe(
      "$52 to $840 in 90 days, at 375 trades a month, as in the last four weeks of the test"
    )
  })

  it("name the count of the whole test where the last weeks were no quieter", () => {
    const busier = { ...scores, basis: { ...basis, lately: 31 } }
    expect(projectionWords(busier).range).toContain(
      ", at 600 trades a month, as in the whole test"
    )
  })

  it("name the days, the trades, the margin, the pace and the order books behind it", () => {
    expect(projectionWords(scores).source).toBe(
      "It rests on 1,412 trades on 44 days, from Oct 3 to Dec 5. They made $0.023 on each contract after fees, and the true average is most likely between $0.012 and $0.034. The rule was chosen with some of these weeks in view, so new weeks can bring less. It trades as often as in the last four weeks of the test: 12.5 times a day, not 20.0. No order buys more than the order books offered at 500 signals of your bots."
    )
  })

  it("say of the locked weeks only that the rule was final before, not that nobody knew them", () => {
    const words = sourceOf({ isLocked: true })
    expect(words).toContain(
      "These are the locked weeks, and the rule was final before it was tested on them. The results of other rules on the same weeks can have shaped it, so new weeks can bring less."
    )
    expect(words).not.toContain("in view")
    expect(words).not.toMatch(/nobody/i)
  })

  it("leave out a pace that did not slow down", () => {
    expect(sourceOf({ lately: 19 })).not.toContain("times a day")
  })

  it("say when an order was not held to what a book offered", () => {
    expect(sourceOf({ looks: null })).toContain(
      "Not every order of this test was held to what an order book offered, so large sums can be too high."
    )
  })

  it("speak of no weaker edge for a test that lost money", () => {
    const lost = { ...scores, basis: { ...basis, net: -50 } }
    const { range, inside, source } = projectionWords(lost)
    expect(range).toMatch(/^In 90 days \$100 became between \$80 and \$840, at/)
    expect(inside).toBe(
      "That is the range of 2,000 replays, without the worst and the best 5 of 100. In the middle $100 became $190."
    )
    expect(source).toContain("They lost $0.005 on each contract after fees")
  })

  it("still read scores from before they said what they rest on", () => {
    const { basis: _basis, weaker: _weaker, ...older } = scores
    expect(projectionWords(older)).toEqual({
      range: "In 90 days $100 became between $80 and $840",
      inside:
        "That is the range of 2,000 replays, without the worst and the best 5 of 100. In the middle $100 became $190.",
      source: null,
      mark: "From an older test that does not say what it rests on",
    })
  })
})

describe("the mark beside a range", () => {
  it("says at a glance whether the rule was chosen on these weeks", () => {
    const markOf = (isLocked: boolean) =>
      projectionWords({ ...scores, basis: { ...basis, isLocked } }).mark
    expect(markOf(false)).toBe("From weeks that the rule was chosen on")
    expect(markOf(true)).toBe(
      "From the locked weeks, tested once the rule was final"
    )
  })
})
