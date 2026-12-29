import { describe, expect, it } from "vitest"

import { behaviourChecksum, planProblem, ruleChecksum } from "../bot"
import { DEFAULT_MONEY } from "../money"
import { EVERY_MINUTE, LEARNED_ODDS } from "../rules/every-minute"
import { DOLLAR } from "../units"
import {
  judgePaperRun,
  PAPER_RUN,
  PAPER_RUN_LIMITS,
  PAPER_RUN_PLAN,
  paperRunMoney,
  paperRunStart,
} from "./paper-run"

const DAY = 24 * 3_600_000
const START = Date.UTC(2027, 0, 4, 15)
const END = START + 90 * DAY

const judge = (
  day: number,
  profit: number,
  fall = 0
): ReturnType<typeof judgePaperRun> =>
  judgePaperRun({
    startedTs: START,
    now: START + day * DAY,
    profit: profit * DOLLAR,
    fall: fall * DOLLAR,
  })

describe("the plan of the 90-day run", () => {
  it("is the rule on duty with 100 contracts in every order, frozen", () => {
    expect(PAPER_RUN_PLAN.rule).toEqual({
      ...EVERY_MINUTE.rule,
      size: { kind: "contracts", contracts: 100 },
    })
    expect(PAPER_RUN_PLAN.counted).toBe(true)
    // When this fails, the code trades the rule in another way than the run was started with.
    expect(PAPER_RUN_PLAN.checksum).toBe(ruleChecksum(PAPER_RUN_PLAN.rule))
    expect(planProblem(PAPER_RUN_PLAN)).toBe(null)
  })

  it("leaves the names of the rules it comes from as they were", () => {
    expect(ruleChecksum(EVERY_MINUTE.rule)).toBe(
      "r1-0847eec978deb71d3b1611a67156"
    )
    expect(ruleChecksum(LEARNED_ODDS)).toBe("r1-1b6d588ca912fe0f84f8644cd82d")
    expect(behaviourChecksum(PAPER_RUN_PLAN.rule)).not.toBe(
      behaviourChecksum(EVERY_MINUTE.rule)
    )
  })

  it("has room for every turn of a window, and one loss that ends it", () => {
    const { maxEntries, filters } = PAPER_RUN_PLAN.rule
    expect(maxEntries).toBe(
      (filters.secondsLeft.max - filters.secondsLeft.min) / 60 + 1
    )
    expect(PAPER_RUN_LIMITS).toMatchObject({
      maxOrderContracts: 100,
      maxMarketLoss: 1_300 * DOLLAR,
      maxDrawdown: 3_609 * DOLLAR,
    })
    // The whole account cannot be lost before the fall ends the run, so none of these comes first.
    const { maxOpenLoss, maxDailyLoss, maxTotalLoss } = PAPER_RUN_LIMITS
    for (const limit of [maxOpenLoss, maxDailyLoss, maxTotalLoss])
      expect(limit).toBe(PAPER_RUN.bankroll)
    // Nor does cash: two windows can be open for a moment, after the largest fall.
    expect(PAPER_RUN.bankroll - PAPER_RUN.stopFall).toBeGreaterThan(
      2 * PAPER_RUN_LIMITS.maxMarketLoss
    )
  })
})

describe("the 90-day run in the bot's commands", () => {
  const plan = PAPER_RUN_PLAN
  const money = paperRunMoney(START)

  it("begins when its account was asked for", () => {
    expect(money).toMatchObject({ bankroll: 10_000 * DOLLAR, openedTs: START })
    expect(paperRunStart({ mode: "paper", plan, money })).toBe(START)
  })

  it("is not there with another plan, place or account", () => {
    const { rule } = EVERY_MINUTE
    const other = { ...plan, rule, checksum: ruleChecksum(rule) }
    for (const changes of [
      { plan: null },
      { plan: { kind: "playbook" } as const },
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

describe("how the 90-day run stands", () => {
  it("runs for 90 days and counts them down", () => {
    expect(judge(0, 0)).toEqual({
      state: "running",
      endsTs: END,
      daysLeft: 90,
      toPass: 2_554 * DOLLAR,
      toStop: 3_609 * DOLLAR,
    })
    expect(judge(0.5, 0).daysLeft).toBe(90)
    expect(judge(1, 0).daysLeft).toBe(89)
    expect(judge(89.99, 0)).toMatchObject({ state: "running", daysLeft: 1 })
    expect(judge(90, 0).daysLeft).toBe(0)
    expect(judge(200, 0).daysLeft).toBe(0)
  })

  it("does not pass before the end, however much it has made", () => {
    expect(judge(89.99, 9_000)).toMatchObject({ state: "running", toPass: 0 })
  })

  it("passes at the end with the profit it needs, and misses a cent below", () => {
    expect(judge(90, 2_554)).toMatchObject({ state: "passed", toPass: 0 })
    expect(judge(90, 2_553.99)).toMatchObject({
      state: "missed",
      toPass: DOLLAR / 100,
    })
    expect(judge(90, -500).state).toBe("missed")
  })

  it("stops at the line, on any day and with any profit", () => {
    expect(judge(3, -3_609, 3_609)).toMatchObject({
      state: "stopped",
      toStop: 0,
    })
    expect(judge(60, 5_000, 4_000)).toMatchObject({
      state: "stopped",
      toStop: 0,
    })
    expect(judge(90, 5_000, 3_609).state).toBe("stopped")
  })

  it("has stopped once not even the smallest order fits above the line", () => {
    // 100 contracts at 2 cents.
    expect(judge(3, 0, 3_607)).toMatchObject({
      state: "running",
      toStop: 2 * DOLLAR,
    })
    expect(judge(3, 0, 3_607.01).state).toBe("stopped")
  })

  it("never passes on a number that is broken", () => {
    expect(judge(90, NaN).state).toBe("missed")
    expect(judge(90, 5_000, NaN).state).toBe("stopped")
  })
})
