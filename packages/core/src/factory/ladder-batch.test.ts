import { expect, it } from "vitest"

import type { MarketBars } from "../backtest"
import { BOT_REACTION } from "../rule"
import { fairMarkets, ruleWith } from "../sim/testing"
import { ThinDays, plantsFor, readBatch } from "./batch"
import { ruleProgram } from "./rule-program"
import { PROGRAM_BATCH } from "./settings"

/**
 * How long a test here may take. The first one is about 45 seconds of sums alone, and it
 * ran out of 60 on a CI machine that ran the other files beside it (2 January 2027).
 */
const SLOW = 180_000
const DAY = 86_400_000
const DAYS = 28
const FIRST = Date.UTC(2026, 0, 1)
/** Six ladders a day, each open for four days, with a settlement every four hours and eight strikes. */
const ladders = fairMarkets({
  ...{ seed: 7, count: DAYS * 48, bars: 384, stepMs: 900_000 },
}).map((one, n): MarketBars => {
  const openTs = FIRST + Math.floor(n / 8) * 4 * 3_600_000
  return {
    ...one,
    ...{ ticker: `LADDER-${n.toString()}`, kind: "above", openTs },
    closeTs: openTs + 4 * DAY,
  }
})

const rule = ruleWith({
  market: "above",
  entry: { kind: "leader", pick: "leader" },
  filters: {
    secondsLeft: { min: 600, max: 3_000 },
    price: { min: 55, max: 95 },
  },
})
const readOn = (trades: readonly MarketBars[]) =>
  readBatch({
    ...{ ...PROGRAM_BATCH, trades, days: DAYS, from: 0, earlier: 0 },
    ...{ reaction: BOT_REACTION, resultWaitMs: 60_000, share: 0.8 },
    ...{ seed: 1, at: 1 },
    candidates: [
      {
        ...{ id: "late", orders: "take", most: 8 },
        start: () => ruleProgram(rule, BOT_REACTION),
      },
    ],
  })

it(
  "reads a program on ladders that overlap for days, and finds its plants there",
  () => {
    const { words, check, numbers } = readOn(ladders)
    expect(words.get("late")).toBe("not passed")
    expect(numbers["candidate: late"]?.stats?.days).toBeGreaterThan(20)
    expect(check).toMatchObject({
      ...{
        canary: "quiet",
        fakesPassed: [],
        fakesBroken: [],
        plantsMissed: [],
      },
    })
  },
  SLOW
)

it("refuses one ladder a day before anybody has run: four weeks of it hold 28 results", () => {
  const one = ladders.filter(({ openTs }) => openTs % DAY === 0)
  expect(() => readOn(one)).toThrow(ThinDays)
})

/** When the first plant buys, in seconds before the close, where each ladder settles `gap` after the one before. */
const firstPlantAt = (life: number, gapOf: (ladder: number) => number) => {
  const trades = ladders.map((one, n): MarketBars => {
    const closeTs = FIRST + 2 * DAY + gapOf(Math.floor(n / 8))
    return { ...one, openTs: closeTs - life, closeTs, stepMs: life / 384 }
  })
  const input = {
    ...{ ...PROGRAM_BATCH, trades, days: DAYS, from: 0 },
    ...{ reaction: BOT_REACTION, resultWaitMs: 60_000 },
  }
  return plantsFor(input, 1, () => 1)[0]?.rule.filters.secondsLeft.max
}
const HOUR = 3_600_000

it(
  "plants in the time since the settlement before, whether a contract lives for 12 hours or for exactly a day",
  () => {
    for (const life of [12 * HOUR, DAY])
      expect(firstPlantAt(life, (ladder) => ladder * 4 * HOUR)).toBe(3_240)
    expect(firstPlantAt(DAY, (ladder) => ladder * HOUR * 0.5)).toBe(1_620)
    // Two ladders within ten minutes are one settlement.
    const pairs = (ladder: number): number =>
      Math.floor(ladder / 2) * 8 * HOUR + (ladder % 2) * 300_000
    expect(firstPlantAt(DAY, pairs)).toBe(3_240)
  },
  SLOW
)
