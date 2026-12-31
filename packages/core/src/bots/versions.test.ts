import { describe, expect, it } from "vitest"

import { type BotPlan, planFor } from "../bot"
import type { PlanLeg } from "../plan-legs"
import { findVersion } from "../strategy/catalog"
import { addBot, type BotList, OLD_BOTS, putAway } from "./list"
import { onlyVersionOf, versionsWithoutBot } from "./versions"

const ruleOf = (id: string) => {
  const rule = findVersion(id)?.rule
  if (!rule) throw new Error(`The catalog has no ${id}.`)
  return rule
}
const leg = (id: string, version: string, series: string): PlanLeg => ({
  ...{ id, rule: ruleOf(version) },
  markets: [{ series, share: 0.5 }],
})
const set = (...legs: PlanLeg[]): BotPlan => ({ kind: "set", legs })

const [ONE, TWO] = ["above-98@1", "learned-odds@1"] as const
const made = (id: string, version: string | null, bots: BotList = OLD_BOTS) =>
  addBot(bots, {
    ...{ id, name: `Bot ${id}`, side: "paper", series: null, share: null },
    ...{ version, createdTs: 1 },
  })

describe("the version of a plan", () => {
  it("is the one that all of its strategies are, on any contracts and at any size", () => {
    expect(onlyVersionOf(planFor(ruleOf(ONE)))).toBe(ONE)
    expect(
      onlyVersionOf(
        set(leg("a", ONE, "KXBTC15M"), {
          ...leg("b", ONE, "KXETH15M"),
          rule: { ...ruleOf(ONE), size: { kind: "contracts", contracts: 7 } },
        })
      )
    ).toBe(ONE)
  })

  it("is none for two versions, for a rule of the owner's own, and without a plan", () => {
    const one = leg("a", ONE, "KXBTC15M")
    const other = leg("b", TWO, "KXBTC15M")
    expect(onlyVersionOf(set(one, other))).toBe(null)
    const own = { ...ruleOf(ONE), maxEntries: 9 }
    expect(onlyVersionOf(planFor(own))).toBe(null)
    expect(onlyVersionOf(set(one, { ...other, rule: own }))).toBe(null)
    expect(onlyVersionOf(null)).toBe(null)
  })
})

describe("the versions without a paper bot", () => {
  const without = (
    bots: BotList,
    plans: Record<string, BotPlan | null> = {}
  ): string[] =>
    versionsWithoutBot([ONE, TWO], bots, new Map(Object.entries(plans)))

  it("are all of them for somebody who has only the first two bots", () => {
    expect(without(OLD_BOTS)).toEqual([ONE, TWO])
  })

  it("leave out what a paper bot trades alone, whoever made the bot", () => {
    const plan = planFor(ruleOf(ONE))
    expect(without(OLD_BOTS, { paper: plan })).toEqual([TWO])
    expect(without(made("b00001", null), { b00001: plan })).toEqual([TWO])
  })

  it("keep one that is traded with real money only, or beside another strategy", () => {
    const legs = [leg("a", ONE, "KXBTC15M"), leg("b", TWO, "KXBTC15M")]
    expect(
      without(OLD_BOTS, { real: planFor(ruleOf(ONE)), paper: set(...legs) })
    ).toEqual([ONE, TWO])
  })

  it("leave out one whose own bot was put away, and keep one whose bot trades something else now", () => {
    const bots = made("b00001", ONE)
    const other = { b00001: planFor(ruleOf(TWO)) }
    expect(without(bots, other)).toEqual([ONE])
    expect(without(putAway(bots, "b00001", 2))).toEqual([TWO])
    // It was made and did not get its strategy.
    expect(without(bots, { b00001: null })).toEqual([TWO])
    // What it traded last counts, whatever it was made for.
    for (const madeFor of [null, ONE])
      expect(
        without(putAway(made("b00001", madeFor), "b00001", 2, TWO))
      ).toEqual([ONE])
    // One that never was that of a version says nothing about a version.
    const mixed = putAway(made("b00001", null), "b00001", 2)
    expect(without(mixed)).toEqual([ONE, TWO])
  })
})
