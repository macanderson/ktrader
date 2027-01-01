import { expect, it } from "vitest"

import { BOT_REACTION } from "../rule"
import { fairMarkets } from "../sim/testing"
import { readBatch } from "./batch"
import { canaryOn } from "./canary"
import { PROGRAM_BATCH } from "./settings"

const DAYS = 28
const markets = fairMarkets({
  seed: 5,
  count: DAYS * 96,
  bars: 15,
  stepMs: 60_000,
})
const run = {
  reaction: BOT_REACTION,
  resultWaitMs: 60_000,
  from: markets[0]!.openTs,
  days: DAYS,
}
/** The index of each minute stands under the one before. */
const early = markets.map((market) => ({
  ...market,
  index: market.index.map((value, bar) => market.index[bar + 1] ?? value),
}))

it("alarms in a lab that is one minute early, and keeps quiet in an honest one", () => {
  expect(canaryOn(markets, run)).toBeLessThan(0)
  expect(canaryOn(early, run)).toBeGreaterThan(5 * PROGRAM_BATCH.canaryBar)
})

it("alarms as loudly when the days do not follow each other", () => {
  const apart = early.map((one, at) => {
    const later = at < 2 * 96 ? 0 : 60 * 86_400_000
    return {
      ...one,
      openTs: one.openTs + later,
      closeTs: one.closeTs + later,
    }
  })
  expect(canaryOn(apart, run)).toBeGreaterThan(5 * PROGRAM_BATCH.canaryBar)
})

it("says that it has seen nothing where it buys too little", () => {
  const still = markets.map((one) => ({
    ...one,
    index: one.index.map(() => NaN),
  }))
  expect(canaryOn(still, run)).toBeNull()
})

it("ends the batch before a candidate has run", () => {
  const { words, check } = readBatch({
    ...{ ...run, ...PROGRAM_BATCH, trades: markets, earlier: 0 },
    ...{ share: 0.8, seed: 1, at: 1 },
    canaryBar: -Infinity,
    candidates: [
      {
        ...{ id: "a", orders: "take" },
        start: () => {
          throw new Error("It has run.")
        },
      },
    ],
  })
  expect(words.size).toBe(0)
  expect(check).toMatchObject({ canary: "alarm", fakes: 0 })
})
