import { describe, expect, it } from "vitest"

import { behaviourChecksum, planProblem, ruleChecksum } from "../bot"
import { DEFAULT_MONEY } from "../money"
import { EVERY_MINUTE, LEARNED_ODDS } from "../rules/learned-odds"
import { DOLLAR } from "../units"
import {
  hasOldLines,
  PAPER_RUN_LIMITS,
  PAPER_RUN_PLAN,
  paperRunMoney,
  paperRunStart,
} from "./paper-run"

const START = Date.UTC(2027, 0, 4, 15)

describe("the plan of the paper run", () => {
  it("is the rule on duty with 100 contracts in every order, frozen", () => {
    expect(PAPER_RUN_PLAN.rule).toEqual({
      ...EVERY_MINUTE,
      size: { kind: "contracts", contracts: 100 },
    })
    expect(PAPER_RUN_PLAN.counted).toBe(true)
    // When one of these fails, the code trades the rule in another way than the run was started with.
    // The books of the run go on over a new version of the bot, so its verdicts would mix the two.
    expect(PAPER_RUN_PLAN.checksum).toBe(ruleChecksum(PAPER_RUN_PLAN.rule))
    expect(behaviourChecksum(PAPER_RUN_PLAN.rule)).toBe(
      "r2-0c29a9f912de3202464da2dce105"
    )
    expect(planProblem(PAPER_RUN_PLAN)).toBe(null)
  })

  it("leaves the names of the rules it comes from as they were", () => {
    expect(ruleChecksum(EVERY_MINUTE)).toBe("r1-0847eec978deb71d3b1611a67156")
    expect(ruleChecksum(LEARNED_ODDS)).toBe("r1-1b6d588ca912fe0f84f8644cd82d")
    expect(behaviourChecksum(PAPER_RUN_PLAN.rule)).not.toBe(
      behaviourChecksum(EVERY_MINUTE)
    )
  })

  it("has room for every turn of a window, and no loss that ends it", () => {
    const { maxEntries, filters } = PAPER_RUN_PLAN.rule
    expect(maxEntries).toBe(
      (filters.secondsLeft.max - filters.secondsLeft.min) / 60 + 1
    )
    expect(PAPER_RUN_LIMITS).toMatchObject({
      maxOrderContracts: 100,
      maxMarketLoss: 1_300 * DOLLAR,
      maxOpenLoss: null,
      maxDailyLoss: null,
      maxTotalLoss: null,
      maxDrawdown: null,
    })
  })

  it("knows a run that began with the lines of before", () => {
    expect(hasOldLines({ limits: PAPER_RUN_LIMITS })).toBe(false)
    const maxDrawdown = 3_609 * DOLLAR
    expect(hasOldLines({ limits: { ...PAPER_RUN_LIMITS, maxDrawdown } })).toBe(
      true
    )
  })
})

describe("the paper run in the bot's commands", () => {
  const plan = PAPER_RUN_PLAN
  const money = paperRunMoney(START)

  it("begins when its account was asked for", () => {
    expect(money).toMatchObject({ bankroll: 10_000 * DOLLAR, openedTs: START })
    expect(paperRunStart({ mode: "paper", plan, money })).toBe(START)
  })

  it("is not there with another plan, place or account", () => {
    const rule = EVERY_MINUTE
    const other = { ...plan, rule, checksum: ruleChecksum(rule) }
    for (const changes of [
      { plan: null },
      { plan: other },
      { plan: { ...plan, counted: false } },
      { mode: "demo" } as const,
      { money: null },
      { money: DEFAULT_MONEY },
    ])
      expect(paperRunStart({ mode: "paper", plan, money, ...changes })).toBe(
        null
      )
  })
})
