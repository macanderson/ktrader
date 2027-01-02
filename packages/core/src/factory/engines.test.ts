/** Which engine has the next ideas, and the one that needs no thought. */
import { describe, expect, it } from "vitest"

import { ANSWERS } from "./answers"
import { drawIdeas, seedOf } from "./dice"
import { DICE, ENGINES, nextEngine, scoreOf, sharesOf } from "./engines"
import { tidyKey } from "./ledger"
import type { RowOf } from "./ledger"
import { nextRows } from "./ledger-chain"
import { LOOP } from "./settings"
import { idea } from "./testing/rows"

type Idea = RowOf<"idea">
/** Ideas of an engine that ended, so many of them well. */
const ideasOf = (engine: string, passed: number, of: number, chance = 0.5) =>
  nextRows(
    null,
    Array.from({ length: of }, (_, n) =>
      idea(
        `${engine}-${n.toString()}`,
        { engine, chance },
        { state: n < passed ? "probation" : "dead" }
      )
    ),
    0
  ) as Idea[]

describe("the score of an engine", () => {
  it("comes once enough of its ideas have ended, and rises with what passed and with how true its chances were", () => {
    expect(scoreOf("a", ideasOf("a", 2, LOOP.engineIdeas - 1))).toBeNull()
    const score = (passed: number, chance: number) =>
      scoreOf("a", ideasOf("a", passed, 20, chance)) ?? NaN
    expect(score(10, 0.5)).toBeGreaterThan(score(2, 0.5))
    expect(score(2, 0.1)).toBeGreaterThan(score(2, 0.9))
  })

  it("leaves one that does no better than chance the least share", () => {
    const ideas = [
      ...ideasOf(DICE, 2, 20, 0.1),
      ...ideasOf("papers@1", 1, 20, 0.1),
      ...ideasOf("payer@1", 12, 20, 0.6),
    ]
    const shares = sharesOf(ENGINES, ideas)
    expect(shares.get("papers@1")).toBe(LOOP.engineLeast)
    expect(shares.get("payer@1")).toBeGreaterThan(shares.get(DICE) ?? 1)
    // Nobody knows yet what the others are worth, so they get their turn.
    expect(shares.get("losses@1")).toBeGreaterThan(LOOP.engineLeast)
    const sum = [...shares.values()].reduce((all, one) => all + one, 0)
    expect(sum).toBeCloseTo(1, 9)
  })
})

describe("the next engine", () => {
  const turns = (ideas: readonly Idea[], count: number): string[] => {
    const had: string[] = []
    for (let turn = 0; turn < count; turn++)
      had.push(nextEngine(ENGINES, ideas, had)?.name ?? "")
    return had
  }

  it("is each in turn while nobody knows better, and then the one that is furthest behind its share", () => {
    expect(new Set(turns([], ENGINES.length)).size).toBe(ENGINES.length)
    const ideas = [
      ...ideasOf(DICE, 1, 20, 0.05),
      ...ideasOf("papers@1", 0, 20, 0.5),
    ]
    const had = turns(ideas, 2 * LOOP.engineTickets)
    const papers = had.filter((name) => name === "papers@1").length
    expect(papers).toBeGreaterThan(0)
    expect(papers).toBeLessThanOrEqual(6)
    expect(nextEngine([], ideas, had)).toBeNull()
  })
})

describe("chance", () => {
  it("draws the same ideas from the same seed, in the form of every author", () => {
    const ideas = drawIdeas(seedOf("ideas:1"), 20)
    expect(drawIdeas(seedOf("ideas:1"), 20)).toEqual(ideas)
    expect(drawIdeas(seedOf("ideas:2"), 20)).not.toEqual(ideas)
    expect(ANSWERS.ideas.safeParse({ ideas }).error).toBeUndefined()
    expect(new Set(ideas.map(({ key }) => tidyKey(key))).size).toBeGreaterThan(
      15
    )
  })
})
