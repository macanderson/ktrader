import { describe, expect, it } from "vitest"

import { type BotPlan, planFor } from "./bot"
import { assignStep, isForAnother, planKey, tradesAlready } from "./plan-key"
import type { PlanLeg } from "./plan-legs"
import { FAVORITES } from "./rules/favorites"
import { EVERY_MINUTE } from "./rules/learned-odds"

const ONE = planFor(EVERY_MINUTE)
const OTHER = planFor(FAVORITES)
const COUNTED: BotPlan = { ...ONE, counted: true }
const leg = (share: number): PlanLeg => ({
  id: "s1",
  rule: EVERY_MINUTE,
  markets: [{ series: "BTC15", share }],
})
const set = (share: number): BotPlan => ({ kind: "set", legs: [leg(share)] })

describe("the name of a plan", () => {
  it("is another one for every other plan, and for the paper run on the same rule", () => {
    const plans = [null, ONE, OTHER, COUNTED, set(1), set(0.5)]
    expect(new Set(plans.map(planKey)).size).toBe(plans.length)
    expect(planKey(JSON.parse(JSON.stringify(set(1))) as BotPlan)).toBe(
      planKey(set(1))
    )
  })

  it("stays what it is, because the page and the bot can be of different versions", () => {
    expect([null, ONE, COUNTED, set(1)].map(planKey)).toMatchInlineSnapshot(`
      [
        "none",
        "rule-r1-0847eec978deb71d3b1611a67156",
        "counted-r1-0847eec978deb71d3b1611a67156",
        "set-0196094096f159",
      ]
    `)
  })
})

describe("a change that was made for one plan", () => {
  it("is for another one once the bot has another, and never without a name", () => {
    expect(isForAnother(planKey(ONE), { plan: ONE })).toBe(false)
    expect(isForAnother(planKey(ONE), { plan: OTHER })).toBe(true)
    expect(isForAnother(planKey(ONE), { plan: COUNTED })).toBe(true)
    expect(isForAnother(planKey(null), { plan: ONE })).toBe(true)
    expect(isForAnother(undefined, { plan: ONE })).toBe(false)
  })

  it("is made, done already, or refused", () => {
    expect(assignStep(planKey(ONE), { plan: ONE }, OTHER)).toBe("assign")
    expect(assignStep(undefined, { plan: set(1) }, OTHER)).toBe("assign")
    expect(assignStep(planKey(ONE), { plan: OTHER }, OTHER)).toBe("done")
    expect(assignStep(planKey(ONE), { plan: set(1) }, OTHER)).toBe("refuse")
    // A paper run that began on the wanted rule since goes on.
    expect(tradesAlready(COUNTED, ONE)).toBe(true)
    expect(assignStep(planKey(OTHER), { plan: COUNTED }, ONE)).toBe("done")
  })
})
