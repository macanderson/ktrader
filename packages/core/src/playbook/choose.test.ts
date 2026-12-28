import { describe, expect, it } from "vitest"
import { learn, newBelief } from "./belief"
import type { Belief } from "./belief"
import { choose } from "./choose"
import type { PlaybookSettings } from "./choose"

const MINUTE = 60_000
/** The second part says what changes when the market is wild. */
const set: PlaybookSettings = {
  start: [-200, 0],
  spread: [100, 100],
  halfLife: 60,
  noise: 1_000,
  noiseWorth: 1e12,
  trust: 0.9,
}
const CALM = [1, 0]
const WILD = [1, 1]
const LATER = 3_000 * 15 * MINUTE

/** A rule that made exactly `calm` or `wild` per contract in every one of its windows. */
function record(count: number, calm: number, wild = calm): Belief {
  let belief = newBelief(set)
  for (let i = 0; i < count; i++) {
    const isWild = i % 2 === 1
    belief = learn(belief, set, {
      ts: LATER - (count - i) * 15 * MINUTE,
      inputs: isWild ? WILD : CALM,
      net: isWild ? wild : calm,
    })
  }
  return belief
}

/** What is known when a rule makes `edge` per contract, give or take `doubt`. */
const known = (edge: number, doubt: number): Belief => ({
  ts: LATER,
  results: 1_000,
  mean: [edge, 0],
  cov: [doubt ** 2, 0, 0, 0],
  noise: 1_000 ** 2,
})

const pick = (rules: Record<string, Belief>, inputs = CALM) =>
  choose(new Map(Object.entries(rules)), set, LATER, inputs)

describe("choose", () => {
  it("trusts nobody at the start, and nobody who only loses", () => {
    const fresh = newBelief(set)
    const { ruleId, share, standings } = pick({
      fresh,
      loser: record(1_000, -300),
    })
    expect(ruleId).toBeNull()
    expect(share).toBe(0)
    expect(standings.map((one) => one.ruleId)).toEqual(["fresh", "loser"])
    expect(standings.map((one) => one.results)).toEqual([0, 1_000])
  })

  it("does not fall for a few good results", () => {
    expect(pick({ lucky: record(5, 900) }).ruleId).toBeNull()
    expect(pick({ proven: record(500, 200) }).ruleId).toBe("proven")
  })

  it("lets a rule trade more as the evidence grows", () => {
    const shares = [600, 1_200, 2_400].map(
      (count) => pick({ good: record(count, 200) }).share
    )
    expect(shares[0]).toBeGreaterThan(0.5)
    expect(shares[1]).toBeGreaterThan(shares[0] ?? 1)
    expect(shares[2]).toBeGreaterThan(shares[1] ?? 1)
    expect(shares[2]).toBeLessThan(1)
  })

  it("picks who earns most at the size earned by then", () => {
    const steady = record(1_500, 150)
    const better = record(1_500, 300)
    expect(pick({ steady, better }).ruleId).toBe("better")
    expect(pick({ steady, better: record(200, 300) }).ruleId).toBe("steady")
  })

  it("prefers the surer of two, and passes over one that is not sure enough", () => {
    const sure = known(100, 10)
    const bold = known(110, 60)
    expect(pick({ bold, sure }).ruleId).toBe("sure")
    // The best outlook of all, but one time in nine such a rule loses money.
    const { ruleId, standings } = pick({ sure, vague: known(200, 160) })
    expect(standings[0]).toMatchObject({ ruleId: "vague", edge: 200 })
    expect(standings[0]?.chance).toBeCloseTo(0.894, 3)
    expect(ruleId).toBe("sure")
  })

  it("gives a rule that is expected to lose no share, however low the bar", () => {
    const beliefs = new Map([["loser", known(-100, 50)]])
    const { share } = choose(beliefs, { ...set, trust: 0 }, LATER, CALM)
    expect(share).toBe(0)
  })

  it("shifts with the market when the rules do", () => {
    const rules = {
      calm: record(1_500, 300, -400),
      wild: record(1_500, -400, 300),
    }
    expect(pick(rules, CALM).ruleId).toBe("calm")
    expect(pick(rules, WILD).ruleId).toBe("wild")
  })
})
