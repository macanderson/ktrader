import { planFor } from "@ktrader/core"
import { OLD_BOTS, putAway } from "@ktrader/core/bots/list"
import {
  findVersion,
  STRATEGY_VERSIONS,
  versionOf,
} from "@ktrader/core/strategy/catalog"
import { ENGINE_VERSION } from "@ktrader/core/strategy/version"
import { seriesOfMarket } from "@ktrader/live/strategies"
import { describe, expect, it } from "vitest"

import type { ListAnswer } from "./api"
import { makeBots, planOfAll, stillMissing, versionBots } from "./each-version"

const nothing = {
  ...{ bots: OLD_BOTS, plans: new Map(), gone: [] },
  status: { engine: ENGINE_VERSION },
}
const versionsOf = (found: ReturnType<typeof versionBots>) =>
  found.map(({ version }) => version)
// One with a pace of its own is a bot of a test, and that is set up in pairs.
const every = STRATEGY_VERSIONS.filter(
  ({ rule }) => rule.pace === undefined
).map(({ id }) => id)

describe("the paper bots that are missing", () => {
  it("are one for each version, on every contract type that it is tested on, with a whole stake", () => {
    const found = versionBots(nothing)
    expect(versionsOf(found)).toEqual(every)
    for (const { version, change } of found) {
      const { rule } = findVersion(version) ?? {}
      expect(change).toMatchObject({
        ...{ kind: "create", side: "paper", series: null, share: null },
        starts: true,
      })
      expect(change.name.length, change.name).toBeLessThanOrEqual(40)
      const [leg, ...more] = change.legs
      expect(more).toEqual([])
      expect(leg?.strategy).toBe(`version:${version}`)
      expect(leg?.markets.length).toBeGreaterThan(0)
      const tested = rule ? seriesOfMarket(rule.market) : []
      for (const { series, share } of leg?.markets ?? []) {
        expect(tested, version).toContain(series)
        expect(share).toBe(1)
      }
    }
    const names = found.map(({ change }) => change.name)
    expect(new Set(names).size).toBe(names.length)
  })

  it("leave out a version that the owner deleted, or that a paper bot trades alone", () => {
    const [first, second] = STRATEGY_VERSIONS
    if (!first || !second) throw new Error("The catalog is too short.")
    const plans = new Map([["paper", planFor(second.rule)]])
    const found = versionBots({ ...nothing, plans, gone: [first.hash] })
    expect(versionsOf(found)).toEqual(every.slice(2))
  })

  it("wait for a program that can trade the version", () => {
    const old = versionsOf(versionBots({ ...nothing, status: { engine: 1 } }))
    expect(old.length).toBeGreaterThan(0)
    expect(old.length).toBeLessThan(every.length)
  })

  it("get another name than a bot in use, and may have that of one that was put away", () => {
    const [first] = versionBots(nothing)
    if (!first) throw new Error("No bot is missing.")
    const { name } = first.change
    const paper = { side: "paper", series: null, share: null } as const
    const bots = [
      ...OLD_BOTS,
      {
        ...{ ...paper, id: "b00001", name, version: null },
        ...{ createdTs: 1, archivedTs: null },
      },
    ]
    const nameIn = (list: typeof nothing.bots) =>
      versionBots({ ...nothing, bots: list })[0]?.change.name
    expect(nameIn(bots)).toBe(`${name}, 2`)
    expect(nameIn(putAway(bots, "b00001", 2))).toBe(name)
  })

  it("are shown together before they are made, each strategy on its contracts", () => {
    const found = versionBots(nothing)
    const plan = planOfAll(found)
    if (plan.kind !== "set") throw new Error("It is no set.")
    expect(plan.legs.map(({ rule }) => versionOf(rule)?.id)).toEqual(every)
    expect(plan.legs.map(({ markets }) => markets)).toEqual(
      found.map(({ change }) => change.legs[0]?.markets)
    )
  })
})

describe("making the bots that are missing", () => {
  const asked = versionBots(nothing).slice(0, 4)
  const done = (problem: string | null = null) => ({
    ok: true as const,
    value: { bots: [], bot: null, problem } satisfies ListAnswer,
  })
  /** A server that answers `answer` for the bot at `at`, and what it was asked for. */
  const server = (
    at: number,
    answer: ReturnType<typeof done> | { ok: false; text: string }
  ) => {
    const names: string[] = []
    const failing = asked[at]?.change.name
    const make = ({ name }: { name: string }) => {
      names.push(name)
      return Promise.resolve(name === failing ? answer : done())
    }
    return { names, make }
  }
  const namesOf = (bots: typeof asked) => bots.map(({ change }) => change.name)

  it("goes through all of them, one after the other", async () => {
    const { names, make } = server(-1, done())
    const turns: number[] = []
    expect(await makeBots(asked, make, (at) => turns.push(at))).toEqual({
      ...{ left: [], problem: null, notYet: null },
    })
    expect(names).toEqual(namesOf(asked))
    expect(turns).toEqual([1, 2, 3, 4])
  })

  it("stops at the first that fails, and goes on behind it once that one is on the list", async () => {
    const text = "It may or may not have arrived."
    const { names, make } = server(1, { ok: false, text })
    const { left, problem } = await makeBots(asked, make, () => undefined)
    expect(problem).toBe(text)
    expect(names).toEqual(namesOf(asked.slice(0, 2)))
    expect(left).toEqual(asked.slice(1))
    // The bot was made after all, and the newest list knows it.
    const again = stillMissing(left, asked.slice(2))
    expect(await makeBots(again, make, () => undefined)).toMatchObject({
      ...{ left: [], problem: null },
    })
    expect(names).toEqual(namesOf(asked))
  })

  it("stops at a bot that was made and does not trade yet, and says why", async () => {
    const { names, make } = server(1, done("It could not start."))
    expect(await makeBots(asked, make, () => undefined)).toEqual({
      ...{ left: asked.slice(2), problem: null },
      notYet: "It could not start.",
    })
    expect(names).toHaveLength(2)
  })

  it("asks only for those of the question that are missing now, by the names of the newest list", () => {
    const [first, second, third, fourth] = asked
    if (!first || !second || !third || !fourth) throw new Error("Too few.")
    const renamed = { ...third, change: { ...third.change, name: "Third, 2" } }
    expect(stillMissing([second, third], [first, renamed, fourth])).toEqual([
      renamed,
    ])
    expect(stillMissing([second], [])).toEqual([])
    // Nobody can tell what is missing.
    expect(stillMissing([second, third], null)).toEqual([second, third])
  })
})
