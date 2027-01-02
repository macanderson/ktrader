/** Where the stake of a leg stands. Every number is made up. */
import { expect, it } from "vitest"

import type { EdgeStatus } from "../bot"
import type { PlanMarket } from "../plan-legs"
import { benchStakeOf, isResting, sharePercent, stakePercent } from "./stake"

const edge = (share: number, more: Partial<EdgeStatus> = {}): EdgeStatus => ({
  ...{ share, measured: share, orders: 12, contracts: 1_200 },
  ...{ expected: 10, made: 4, follows: true, sentence: "As the bot says." },
  ...more,
})
const fixed: PlanMarket = { series: "KXONE", share: 0.5 }
const growing: PlanMarket = { series: "KXTWO", share: 0.25, grows: true }

it("takes the share of a market that stays off what its results leave", () => {
  const told = { markets: [fixed], edge: edge(0.3) }
  expect(benchStakeOf(fixed, told)).toEqual({
    ...{ now: 0.15, began: 0.5, why: "As the bot says." },
  })
})

it("takes what a growing market reads as its whole share", () => {
  const told = { markets: [growing], edge: edge(0.6) }
  expect(benchStakeOf(growing, told)).toMatchObject({ now: 0.6, began: 0.25 })
})

it("stays where it began while nothing moves it", () => {
  const still = edge(0.1, { follows: false })
  for (const market of [fixed, growing]) {
    const now = (told: EdgeStatus | null) =>
      benchStakeOf(market, { markets: [market], edge: told }).now
    expect(now(still)).toBe(market.share)
    expect(now(null)).toBe(market.share)
  }
})

it("is not known without a reading that is about this market, and never zero", () => {
  const unknown = { now: null, began: 0.5, why: null }
  expect(benchStakeOf(fixed, null)).toEqual(unknown)
  // A bot that does not say.
  expect(benchStakeOf(fixed, { markets: [fixed] })).toEqual(unknown)
  // The run has another share than the plan.
  const other = { ...fixed, share: 0.4 }
  expect(benchStakeOf(fixed, { markets: [other], edge: edge(1) })).toEqual(
    unknown
  )
  // The one reading of the strategy is about its market that grows.
  expect(
    benchStakeOf(fixed, { markets: [fixed, growing], edge: edge(0.6) })
  ).toEqual(unknown)
})

it("is zero when the bot says that nothing is left", () => {
  expect(benchStakeOf(fixed, { markets: [fixed], edge: edge(0) }).now).toBe(0)
})

it("reads to a tenth of a percent, and below its line never as the line", () => {
  const at = (now: number | null, began = 1) => {
    const stake = { now, began, why: null }
    return [isResting(stake), stakePercent(stake)]
  }
  expect(at(0.3512)).toEqual([false, 35.1])
  expect(at(0.1)).toEqual([false, 10])
  expect(at(0.0998)).toEqual([true, 9.9])
  expect(at(0.0999999)).toEqual([true, 9.9])
  expect(at(0.0941)).toEqual([true, 9.4])
  // The owner set it at 5%, so its line is there.
  expect(at(0.0998, 0.05)).toEqual([false, 10])
  expect(at(0.0499, 0.05)).toEqual([true, 4.9])
  expect(at(0.05, 0.05)).toEqual([false, 5])
  expect(at(0)).toEqual([true, 0])
  expect(at(null)).toEqual([false, null])
  expect(sharePercent(0.1234)).toBe(12.3)
})
