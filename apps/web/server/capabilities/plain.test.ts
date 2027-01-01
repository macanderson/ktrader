import { LADDER_ABOVE_98 } from "@ktrader/core/rules/ladder-above-98"
import { DOLLAR } from "@ktrader/core/units"
import { describe, expect, it } from "vitest"

import { legMarkets, plainEnding, plainMoney } from "./plain"

const money = { start: 100 * DOLLAR, end: 250 * DOLLAR, days: 30 }

/** A dataset whose sums have nothing said beside them. */
const ETHER = "eth-15m"

describe("the K scores of a backtest", () => {
  it("come with what they are read from, in dollars and percent", () => {
    const { kScores } = plainMoney(
      {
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
      },
      ETHER
    )
    expect(kScores).toEqual({
      kProfitScore: 20,
      kSafetyScore: 61,
      outOf: 100,
      replays: 1000,
      daysOfEachReplay: 90,
      startDollars: 100,
      inWords: {
        range: "In 90 days $100 became between $40 and $900",
        inside:
          "That is the range of 1,000 replays, without the worst and the best 5 of 100. In the middle $100 became $251.",
        source: null,
        mark: "From an older test that does not say what it rests on",
      },
      worstTwentiethDollars: 40,
      middleDollars: 251,
      bestTwentiethDollars: 900,
      // From before the scores said what they rest on.
      withHalfOfTheEdge: null,
      withNoEdge: null,
      restsOn: null,
      endedAboveTheStartPercent: 80,
      lostNearlyEverythingPercent: 1,
      typicalFallFromAHighPercent: 25,
    })
  })

  it("say what they rest on, and what is left with half the edge and with none", () => {
    const ends = (low: number, middle: number, high: number) => ({
      low: low * DOLLAR,
      middle: middle * DOLLAR,
      high: high * DOLLAR,
      profitable: 0.5,
    })
    const { kScores } = plainMoney(
      {
        ...money,
        kScores: {
          ...ends(40, 251, 900),
          ...{ profit: 20, safety: 61, days: 90, paths: 1000 },
          ...{ start: 100 * DOLLAR, dead: 0.01, fall: 0.25 },
          weaker: { half: ends(30, 150, 500), none: ends(10, 60, 120) },
          basis: {
            from: Date.UTC(2026, 8, 1),
            to: Date.UTC(2026, 9, 1),
            trades: 300,
            tradingDays: 29,
            net: 230,
            margin: 110,
            tradesADay: 10,
            lately: 6.5,
            isLocked: false,
            looks: 500,
          },
        },
      },
      ETHER
    )
    expect(kScores).toMatchObject({
      inWords: {
        range:
          "In 90 days $100 became between $10 and $900, at 195 trades a month, as in the last four weeks of the test",
        source: expect.stringContaining(
          "It rests on 300 trades on 29 days"
        ) as string,
      },
      withHalfOfTheEdge: {
        worstTwentiethDollars: 30,
        middleDollars: 150,
        bestTwentiethDollars: 500,
      },
      withNoEdge: {
        worstTwentiethDollars: 10,
        middleDollars: 60,
        bestTwentiethDollars: 120,
      },
      restsOn: {
        from: "2026-09-01T00:00:00.000Z",
        to: "2026-10-01T00:00:00.000Z",
        trades: 300,
        daysWithATrade: 29,
        centsAContractAfterFees: 2.3,
        plusOrMinusCents: 1.1,
        tradesADay: 10,
        tradesADayInTheLastFourWeeks: 6.5,
        areTheLockedWeeks: false,
        looksAtOrderBooks: 500,
      },
    })
  })

  it("say why there are none", () => {
    expect(plainMoney({ ...money, kScores: null }, ETHER).kScores).toEqual({
      none: "Too few days to score",
    })
    expect(plainMoney(money, ETHER).kScores).toEqual({ none: "Not scored yet" })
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
