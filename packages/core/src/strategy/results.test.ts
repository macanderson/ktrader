import { describe, expect, it } from "vitest"

import type { TradeTally } from "../records/bot-trades"
import { EVERY_MINUTE, LEARNED_ODDS } from "../rules/learned-odds"
import { CONTRACT, DOLLAR } from "../units"
import { bodyHash } from "./catalog"
import { runsByStrategy, tradesADay } from "./results"

const tally = (
  runId: string,
  ticker: string,
  result: "yes" | "no" | null
): TradeTally & { runId: string } => ({
  runId,
  ticker,
  ts: 1_000,
  result,
  yesQty: CONTRACT,
  yesValue: 6_000 * CONTRACT,
  noQty: 0,
  noValue: 0,
  fees: 0,
})

it("counts trades a day over every day that was followed, also the ones without a trade", () => {
  const day = 86_400_000
  expect(tradesADay(30, day, 11 * day)).toBe(3)
  expect(tradesADay(0, day, 2 * day)).toBe(0)
  expect(tradesADay(5, day, day)).toBeNull()
})

describe("the runs of each strategy", () => {
  it("count together whatever their size, the newest first", () => {
    const larger = {
      ...EVERY_MINUTE,
      size: { kind: "contracts", contracts: 100 },
    } as const
    const found = runsByStrategy(
      [
        { id: "a", rule: EVERY_MINUTE, startedTs: 1 },
        { id: "b", rule: LEARNED_ODDS, startedTs: 2 },
        { id: "c", rule: larger, startedTs: 3 },
      ],
      [
        tally("a", "ONE", "yes"),
        tally("c", "TWO", "no"),
        tally("c", "THREE", null),
        tally("b", "ONE", "yes"),
        // A run that is not in the list belongs to nobody.
        tally("d", "FOUR", "yes"),
      ]
    )
    expect(found.map(({ hash }) => hash)).toEqual([
      bodyHash(EVERY_MINUTE),
      bodyHash(LEARNED_ODDS),
    ])
    expect(found[0]).toMatchObject({
      rule: larger,
      runs: 2,
      newestRun: "c",
      newestTs: 3,
      stats: { settled: 2, wins: 1, losses: 1, waiting: 1 },
    })
    expect(found[0]?.stats.net).toBe(-0.2 * DOLLAR)
    expect(found[1]?.stats).toMatchObject({ settled: 1, net: 0.4 * DOLLAR })
  })

  it("leave out a run whose rule cannot be read", () => {
    const broken = { ...LEARNED_ODDS, maxEntries: -1 }
    expect(
      runsByStrategy([{ id: "a", rule: broken, startedTs: 1 }], [])
    ).toEqual([])
  })
})
