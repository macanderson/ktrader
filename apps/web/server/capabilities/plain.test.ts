import { LADDER_ABOVE_98 } from "@ktrader/core/rules/ladder-above-98"
import { DOLLAR } from "@ktrader/core/units"
import { describe, expect, it } from "vitest"

import { legMarkets, plainEnding, plainMoney } from "./plain"

const money = { start: 100 * DOLLAR, end: 250 * DOLLAR, days: 30 }

describe("the K scores of a backtest", () => {
  it("come with what they are read from, in dollars and percent", () => {
    const { kScores } = plainMoney({
      ...money,
      kScores: {
        profit: 20,
        safety: 61,
        days: 90,
        paths: 1000,
        start: 100 * DOLLAR,
        low: 40 * DOLLAR,
        middle: 251 * DOLLAR,
        high: 900 * DOLLAR,
        profitable: 0.8,
        dead: 0.01,
        fall: 0.25,
      },
    })
    expect(kScores).toEqual({
      kProfitScore: 20,
      kSafetyScore: 61,
      outOf: 100,
      replays: 1000,
      daysOfEachReplay: 90,
      startDollars: 100,
      worstTwentiethDollars: 40,
      middleDollars: 251,
      bestTwentiethDollars: 900,
      endedAboveTheStartPercent: 80,
      lostNearlyEverythingPercent: 1,
      typicalFallFromAHighPercent: 25,
    })
  })

  it("say why there are none", () => {
    expect(plainMoney({ ...money, kScores: null }).kScores).toEqual({
      none: "Too few days to score",
    })
    expect(plainMoney(money).kScores).toEqual({ none: "Not scored yet" })
  })
})

it("says how a market ended: the side that won, or what a YES paid in cents", () => {
  expect(["yes" as const, "no" as const, null, 5_000].map(plainEnding)).toEqual(
    ["yes", "no", null, { yesPaidCents: 50 }]
  )
})

it("says which part of the hour a strategy of a plan trades, with its share", () => {
  expect(
    legMarkets({
      rule: LADDER_ABOVE_98,
      markets: [{ series: "KXBTCD", share: 0.25, grows: true }],
    })
  ).toBe(
    "Bitcoin (hourly levels, last 15 minutes): 25% of the stake to start, then up or down with what it earns"
  )
})
