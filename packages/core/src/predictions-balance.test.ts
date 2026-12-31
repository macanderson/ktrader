import { describe, expect, it } from "vitest"

import {
  predictionsBalance,
  predictionsCash,
  sharedCapital,
} from "./predictions-balance"
import { DOLLAR } from "./units"

const accounts = {
  used: 0,
  usable: [{ subaccount: 0, cash: 304_342_900, cashElsewhere: 194_427_300 }],
  isBound: false,
}
const told = {
  cash: 304_342_900,
  cashElsewhere: 194_427_300,
  positions: [],
  accounts,
}
const held = {
  ...{ ticker: "A", qty: 1_000, cost: 6 * DOLLAR },
  ...{ realized: 0, fees: 0 },
}

describe("the predictions balance", () => {
  it("is the cash on all of Kalshi's exchanges together", () => {
    expect(predictionsBalance(told)).toBe(498_770_200)
    expect(predictionsCash(told)).toBe(498_770_200)
  })

  it("stays the same while the bot brings cash from one exchange to another", () => {
    const { cashElsewhere: _, ...rest } = told
    const moved = { ...rest, cash: 498_770_200 }
    expect(predictionsBalance(moved)).toBe(predictionsBalance(told))
  })

  it("has what is open at what it cost, and the cash has not", () => {
    const open = { ...told, positions: [held] }
    expect(predictionsBalance(open)).toBe(504_770_200)
    expect(predictionsCash(open)).toBe(498_770_200)
  })

  it("does not count a second time what the bot adds to its worth because it is on its way", () => {
    const coming = { ...told, worth: 498_770_200 }
    expect(predictionsBalance(coming)).toBe(498_770_200)
  })

  it("is the whole account for a bot that has a part of it", () => {
    const capital = { all: 300 * DOLLAR, of: 40, whole: 100 }
    const part = {
      ...{ cash: 120 * DOLLAR, cashElsewhere: 50 * DOLLAR, positions: [] },
      ...{ capital, accounts },
    }
    expect(sharedCapital(part)).toBe(capital)
    expect(predictionsBalance(part)).toBe(350 * DOLLAR)
    expect(sharedCapital({ capital: { ...capital, of: 100 } })).toBeNull()
    expect(sharedCapital({})).toBeNull()
  })

  it("is not known before Kalshi has said what lies on the other exchanges", () => {
    const early = {
      ...{ cash: 304_342_900, positions: [] },
      accounts: { ...accounts, usable: null },
    }
    expect(predictionsBalance(early)).toBeNull()
    expect(predictionsCash(early)).toBeNull()
  })

  it("is what the books hold on paper, where there are no exchanges", () => {
    const paper = { cash: 40 * DOLLAR, positions: [held] }
    expect(predictionsBalance(paper)).toBe(46 * DOLLAR)
    expect(predictionsCash(paper)).toBe(40 * DOLLAR)
  })
})
