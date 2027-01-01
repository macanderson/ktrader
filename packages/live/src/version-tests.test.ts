import { type BotPlan, planFor } from "@ktrader/core"
import { bodyHash, findVersion } from "@ktrader/core/strategy/catalog"
import { memoryStore, type Viewer } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import { sampleDays, saveStrategies } from "./testing/strategies"
import { readVersionTests, testedParts } from "./version-tests"

const DAY = 86_400_000
const NOW = Date.UTC(2026, 10, 20, 12)
const viewer: Viewer = { userId: "owner", role: "owner" }
const ruleOf = (id: string) => {
  const rule = findVersion(id)?.rule
  if (!rule) throw new Error(`The catalog has no ${id}.`)
  return rule
}
const ABOVE = ruleOf("above-98@1")
const ODDS = ruleOf("learned-odds@1")

async function saved() {
  const store = memoryStore()
  const days = sampleDays(NOW, 10, 4, 9_300, () => 4)
  await saveStrategies(store, viewer, "KXETH15M", {
    through: NOW,
    versions: [{ hash: bodyHash(ABOVE), from: NOW - 10 * DAY, days }],
  })
  return { store, days }
}

describe("the tests of versions", () => {
  it("are those of one rule on one series", async () => {
    const { store, days } = await saved()
    const testOn = await readVersionTests(
      store,
      viewer,
      ["KXETH15M", "KXBTC15M", "KXETH15M"],
      "person"
    )
    expect(testOn(bodyHash(ABOVE), "KXETH15M")).toEqual({
      ...{ from: NOW - 10 * DAY, through: NOW, days },
    })
    expect(testOn(bodyHash(ABOVE), "KXBTC15M")).toBe(null)
    expect(testOn(bodyHash(ODDS), "KXETH15M")).toBe(null)
  })

  it("are none for a series that no test covers", async () => {
    const { store } = await saved()
    const testOn = await readVersionTests(
      store,
      viewer,
      ["KXNOTHING"],
      "person"
    )
    expect(testOn(bodyHash(ABOVE), "KXNOTHING")).toBe(null)
  })

  it("belong to each strategy of a plan on each series that it trades", async () => {
    const { store } = await saved()
    const markets = [{ series: "KXETH15M", share: 0.5 }]
    const plan: BotPlan = {
      ...{ kind: "set", rule: ABOVE, counted: false, checksum: null },
      legs: [
        { id: "a", rule: ABOVE, markets },
        { id: "b", rule: ODDS, markets },
      ],
    }
    const testOn = await readVersionTests(store, viewer, ["KXETH15M"], "person")
    const parts = testedParts(plan, testOn)
    expect(
      parts.map(({ leg, series, test }) => [leg, series, test !== null])
    ).toEqual([
      ["a", "KXETH15M", true],
      ["b", "KXETH15M", false],
    ])
    // A plan of one rule names no series: it trades Bitcoin.
    expect(testedParts(planFor(ABOVE), testOn)).toMatchObject([
      { leg: null, series: "KXBTC15M", market: "updown", test: null },
    ])
  })
})
