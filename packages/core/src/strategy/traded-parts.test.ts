import { describe, expect, it } from "vitest"

import { planFor } from "../bot"
import type { BotPlan } from "../bot"
import type { DefaultSeries, SetPlan } from "../plan-legs"
import { mergeTallies, tradeOf, tradeStats } from "../records/bot-trades"
import type { TradeTally } from "../records/bot-trades"
import { EVERY_MINUTE, LEARNED_ODDS } from "../rules/learned-odds"
import { CENT, CONTRACT } from "../units"
import { bodyHash } from "./catalog"
import type { LegTally } from "./run-legs"
import { tradedParts } from "./traded-parts"

const DEFAULTS: DefaultSeries = { updown: "KXBTC15M" }
const seriesOf = (ticker: string): string => ticker.split("-")[0] ?? ""

/** One rule on Bitcoin and on the euro, and another on Bitcoin alone. */
const SET: SetPlan = {
  kind: "set",
  legs: [
    {
      id: "a",
      rule: LEARNED_ODDS,
      markets: [
        { series: "KXBTC15M", share: 0.5 },
        { series: "KXEURUSD15M", share: 0.25 },
      ],
    },
    {
      id: "b",
      rule: EVERY_MINUTE,
      markets: [{ series: "KXBTC15M", share: 0.4 }],
    },
  ],
}

interface Fills {
  yes?: [number, number]
  no?: [number, number]
  result?: TradeTally["result"]
  fees?: number
  ts?: number
}
/** Contracts of YES bought and sold, at a price in cents. */
const tally = (
  runId: string,
  leg: string | null,
  ticker: string,
  { yes = [0, 0], no = [0, 0], result = "yes", fees = 7, ts = 1_000 }: Fills
): LegTally => ({
  ...{ runId, leg, ticker, ts, result, fees },
  ...{ yesQty: yes[0] * CONTRACT, yesValue: yes[0] * CONTRACT * yes[1] * CENT },
  ...{ noQty: no[0] * CONTRACT, noValue: no[0] * CONTRACT * no[1] * CENT },
})
const partsOf = (
  tallies: readonly LegTally[],
  runs: { id: string; plan: BotPlan }[] = [{ id: "r1", plan: SET }],
  plan: BotPlan | null = SET
) =>
  tradedParts({
    plan,
    defaults: DEFAULTS,
    runs: runs.map((run, at) => ({
      ...run,
      mode: "paper" as const,
      startedTs: 100 - at,
    })),
    tallies,
    seriesOf,
  })
/** The whole that the parts have to make: every trade, whoever made it. */
const wholeOf = (tallies: readonly LegTally[]) =>
  tradeStats(mergeTallies(tallies).map(tradeOf))
const sum = (
  parts: ReturnType<typeof partsOf>,
  key: "net" | "fees" | "trades"
): number => parts.reduce((total, one) => total + one[key], 0)

describe("what each strategy made on each series", () => {
  const tallies = [
    tally("r1", "a", "KXBTC15M-1", { yes: [3, 60] }),
    tally("r1", "a", "KXBTC15M-2", { yes: [2, 55], result: "no" }),
    tally("r1", "a", "KXEURUSD15M-1", { yes: [5, 40], fees: 11 }),
    tally("r1", "a", "KXEURUSD15M-2", { no: [1, 30], result: null }),
    tally("r1", "b", "KXBTC15M-3", { no: [4, 20], result: "no" }),
  ]

  it("has a part for each, with its share of the stake, its trades and its money", () => {
    const parts = partsOf(tallies)
    expect(
      parts.map(({ strategy, series, market }) => [
        strategy,
        series,
        market?.share,
      ])
    ).toEqual([
      [bodyHash(LEARNED_ODDS), "KXBTC15M", 0.5],
      [bodyHash(LEARNED_ODDS), "KXEURUSD15M", 0.25],
      [bodyHash(EVERY_MINUTE), "KXBTC15M", 0.4],
    ])
    expect(parts[0]).toMatchObject({
      ...{ trades: 2, waiting: 0, wins: 1, winRate: 0.5, fees: 14 },
      net: (3 * 40 - 2 * 55) * CONTRACT * CENT - 14,
    })
    expect(parts[1]).toMatchObject({
      ...{ trades: 1, waiting: 1, wins: 1, winRate: 1, fees: 11 },
      net: 5 * 60 * CONTRACT * CENT - 11,
    })
  })

  it("adds up to the whole", () => {
    const parts = partsOf(tallies)
    const whole = wholeOf(tallies)
    expect(sum(parts, "net")).toBe(whole.net)
    expect(sum(parts, "fees")).toBe(whole.fees)
    expect(sum(parts, "trades")).toBe(whole.settled)
  })

  it("has a part of the plan before its first trade", () => {
    const parts = partsOf([])
    expect(parts).toHaveLength(3)
    expect(parts[1]).toMatchObject({
      ...{ series: "KXEURUSD15M", trades: 0, winRate: null, net: 0, fees: 0 },
    })
  })

  it("gives one rule the series that a plan without series trades, with the whole stake", () => {
    const [only, ...others] = partsOf(
      [tally("r1", null, "KXBTC15M-1", { yes: [1, 50] })],
      [{ id: "r1", plan: planFor(EVERY_MINUTE) }],
      planFor(EVERY_MINUTE)
    )
    expect(others).toEqual([])
    expect(only).toMatchObject({
      ...{ series: "KXBTC15M", market: { share: 1 }, trades: 1 },
    })
  })
})

describe("trades of what the bot does not trade any more", () => {
  it("stand after the plan, the strategy that traded last first, without a share", () => {
    const tallies = [
      tally("r1", "a", "KXETH15M-1", { yes: [1, 50], ts: 5 }),
      tally("r1", "b", "KXETH15M-2", { yes: [1, 50], ts: 9 }),
    ]
    const parts = partsOf(tallies, undefined, planFor(LEARNED_ODDS))
    expect(
      parts.map(({ strategy, series, market }) => [strategy, series, market])
    ).toEqual([
      [bodyHash(LEARNED_ODDS), "KXBTC15M", { series: "KXBTC15M", share: 1 }],
      [bodyHash(EVERY_MINUTE), "KXETH15M", null],
      [bodyHash(LEARNED_ODDS), "KXETH15M", null],
    ])
    expect(sum(parts, "net")).toBe(wholeOf(tallies).net)
  })

  it("have no strategy when their run or their leg is not known, and still count", () => {
    const tallies = [
      tally("r1", "a", "KXBTC15M-1", { yes: [3, 60] }),
      tally("r1", "z", "KXBTC15M-2", { yes: [2, 30], result: "no" }),
      tally("gone", "a", "KXEURUSD15M-1", { yes: [2, 30] }),
    ]
    const parts = partsOf(tallies)
    const rest = parts.filter(({ strategy }) => strategy === null)
    expect(rest).toMatchObject([
      { series: "KXBTC15M", trades: 1, wins: 0, winRate: 0, rule: null },
      { series: "KXEURUSD15M", trades: 1, wins: 1 },
    ])
    expect(sum(parts, "net")).toBe(wholeOf(tallies).net)
    expect(sum(parts, "fees")).toBe(wholeOf(tallies).fees)
    expect(sum(parts, "trades")).toBe(wholeOf(tallies).settled)
  })

  it("lose no cent of a sale that is shared out among strategies", () => {
    // One order sold what both held and one contract more, at a price and a fee that do not divide.
    const tallies = [
      tally("r1", "a", "KXBTC15M-1", { yes: [3, 61], fees: 13 }),
      tally("r1", "b", "KXBTC15M-1", { yes: [4, 59], fees: 17 }),
      tally("r1", null, "KXBTC15M-1", { no: [8, 33], fees: 101, ts: 2_000 }),
    ]
    const parts = partsOf(tallies)
    const rest = parts.find(({ strategy }) => strategy === null)
    // It is money without a trade of its own: the market is one trade of each strategy already.
    expect(rest).toMatchObject({ trades: 0, winRate: null })
    expect(rest?.net).not.toBe(0)
    expect(sum(parts, "net")).toBe(wholeOf(tallies).net)
    expect(sum(parts, "fees")).toBe(wholeOf(tallies).fees)
  })
})
