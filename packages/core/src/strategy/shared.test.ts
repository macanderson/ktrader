import { expect, it } from "vitest"

import { DOLLAR } from "../units"
import {
  CAREFUL_LOSS,
  carefulStart,
  howSure,
  lossProblem,
  type Made,
  madeOnTen,
} from "./shared"

const made = (more: Partial<Made> = {}): Made => ({
  ...{ trades: 300, days: 40, paid: 8_000, net: 160, margin: 80 },
  ...more,
})

it("tells a result on ten dollars, with what chance can make of it", () => {
  expect(madeOnTen(made())).toEqual({
    average: 200_000,
    low: 100_000,
    high: 300_000,
  })
  expect(madeOnTen(made({ net: -400, margin: 9_000 }))).toMatchObject({
    average: -500_000,
    low: -10 * DOLLAR,
  })
  expect(madeOnTen(made({ trades: 0 }))).toBeNull()
  expect(madeOnTen(made({ paid: 0 }))).toBeNull()
})

it("says how sure a result is, and calls no short one good", () => {
  expect(howSure(null)).toBe("none")
  expect(howSure(made({ trades: 0 }))).toBe("none")
  expect(howSure(made({ net: -1 }))).toBe("lost")
  expect(howSure(made({ days: 19 }))).toBe("too_few")
  expect(howSure(made({ margin: 160 }))).toBe("could_be_luck")
  expect(howSure(made())).toBe("beats_luck")
})

it("begins with limits that end at what somebody is willing to lose", () => {
  const { money, limits } = carefulStart(CAREFUL_LOSS, 7)
  expect(money).toMatchObject({
    ...{ bankroll: 100 * DOLLAR, openedTs: 7, maxTrade: 2 * DOLLAR },
  })
  expect(limits).toMatchObject({
    ...{ maxTotalLoss: CAREFUL_LOSS, maxDrawdown: CAREFUL_LOSS },
    ...{ maxDailyLoss: 10 * DOLLAR, maxOpenLoss: 10 * DOLLAR },
    maxMarketLoss: 4 * DOLLAR,
  })
  // Every sum is a whole one, or the bot could not read its commands.
  for (const dollars of [5, 7, 33, 100]) {
    const all = carefulStart(dollars * DOLLAR, 0)
    const sums: (number | null)[] = [
      all.money.maxTrade,
      ...Object.values<number | null>({ ...all.limits }),
    ]
    for (const sum of sums)
      if (sum !== null) expect(Number.isSafeInteger(sum)).toBe(true)
  }
})

it("takes no other sum", () => {
  for (const sum of [0, -DOLLAR, 4 * DOLLAR, 101 * DOLLAR, 5.5 * DOLLAR, NaN]) {
    expect(lossProblem(sum)).toMatch(/whole number of dollars from 5 to 100/)
    expect(() => carefulStart(sum, 0)).toThrow()
  }
})
