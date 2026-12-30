import { DOLLAR } from "@ktrader/core/units"
import { describe, expect, it } from "vitest"

import { plainMoney } from "./plain"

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
