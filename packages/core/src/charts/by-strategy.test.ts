import { expect, it } from "vitest"

import type { SetPlan } from "../plan-legs"
import { mergeTallies, tradeOf } from "../records/bot-trades"
import { EVERY_MINUTE, LEARNED_ODDS } from "../rules/learned-odds"
import { bodyHash } from "../strategy/catalog"
import type { LegTally } from "../strategy/run-legs"
import { CENT, CONTRACT } from "../units"
import { splitByStrategy } from "./by-strategy"
import { measured, settledForChart } from "./trades"

const BITCOIN = "KXBTC15M-26DEC281215-15"
const plan: SetPlan = {
  kind: "set",
  legs: [
    {
      id: "a",
      rule: LEARNED_ODDS,
      markets: [{ series: "KXBTC15M", share: 1 }],
    },
    {
      id: "b",
      rule: EVERY_MINUTE,
      markets: [{ series: "KXBTC15M", share: 1 }],
    },
  ],
}
const run = { id: "r1", mode: "paper" as const, plan, startedTs: 1 }
const bought = (
  runId: string,
  leg: string | null,
  contracts: number,
  cents: number,
  ts: number
): LegTally => ({
  ...{ runId, leg, ticker: BITCOIN, ts, result: "yes" },
  yesQty: contracts * CONTRACT,
  yesValue: contracts * CONTRACT * cents * CENT,
  ...{ noQty: 0, noValue: 0, fees: contracts * CONTRACT * CENT },
})
const NAMES: Record<string, string> = {
  [bodyHash(LEARNED_ODDS)]: "First",
  [bodyHash(EVERY_MINUTE)]: "Second",
}
const split = (tallies: LegTally[]) => {
  const whole = settledForChart(mergeTallies(tallies).map(tradeOf), () => ({
    asset: "Bitcoin",
  }))
  return {
    whole,
    parts: splitByStrategy(
      whole,
      [run],
      tallies,
      (hash) => NAMES[hash] ?? hash
    ),
  }
}

it("gives each strategy its own trade, and together what the bot made", () => {
  const { whole, parts } = split([
    bought("r1", "a", 10, 40, 1_000),
    bought("r1", "b", 5, 80, 2_000),
  ])
  expect(whole).toHaveLength(1)
  expect(
    parts.map(({ names, ts, count }) => [
      names.strategy,
      names.asset,
      ts,
      count,
    ])
  ).toEqual([
    ["First", "Bitcoin", 2_000, 1],
    ["Second", "Bitcoin", 2_000, 1],
  ])
  expect(measured(parts, "profit")).toBeCloseTo(measured(whole, "profit") ?? 0)
})

it("keeps the trade of a run that is gone, without a strategy", () => {
  const { whole, parts } = split([bought("gone", "a", 10, 40, 1_000)])
  expect(parts).toEqual(whole)
  expect(parts[0]?.names.strategy).toBeUndefined()
})

it("keeps the money that such a run added to a market of a known one", () => {
  const { whole, parts } = split([
    bought("r1", "a", 10, 40, 1_000),
    bought("gone", "a", 3, 50, 900),
  ])
  expect(parts.map(({ names, count }) => [names.strategy, count])).toEqual([
    ["First", 1],
    [undefined, 0],
  ])
  expect(measured(parts, "profit")).toBe(measured(whole, "profit"))
})
