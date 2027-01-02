import { describe, expect, it } from "vitest"

import { createRandom } from "../math/random"
import { bitcoinDays } from "../testing/bitcoin-days"
import { lateProblem } from "./columns"
import { leaksOf } from "./leaks"
import { looksOf } from "./looks"
import { MISSING_VARIABLES, SEARCH_VARIABLES, variableOf } from "./variables"
import type { SearchVariable } from "./variables"

const markets = bitcoinDays({ seed: 3, days: 1 })
  .flatMap(({ windows }) => windows)
  .slice(20, 50)
const looks = looksOf(markets, { learnFrom: markets })

describe("what a variable knows", () => {
  it.each(SEARCH_VARIABLES.map((one) => [one.id, one] as const))(
    "%s says the same whatever comes later",
    (_, variable) => {
      expect(leaksOf(variable, looks, createRandom(1))).toBe(0)
    }
  )

  it("is caught when it looks a minute ahead", () => {
    const ahead: SearchVariable = {
      ...variableOf("price@1"),
      id: "price-ahead@1",
      read: (bars, bar) => bars.ask[bar + 1] ?? 0,
    }
    expect(leaksOf(ahead, looks, createRandom(1))).toBeGreaterThan(0)
  })

  it("is caught when it reads the result", () => {
    const told: SearchVariable = {
      ...variableOf("price@1"),
      id: "result@1",
      read: ({ result }) => (result === "yes" ? 1 : 0),
    }
    expect(leaksOf(told, looks, createRandom(1))).toBeGreaterThan(0)
  })

  it("has a version in its name, a unit and a moment from which it is known", () => {
    for (const { id, unit, words, knownAfterMs } of SEARCH_VARIABLES) {
      expect(id).toMatch(/^[a-z-]+@\d+$/)
      expect(unit.length).toBeGreaterThan(0)
      expect(words.length).toBeGreaterThan(0)
      expect(knownAfterMs).toBeGreaterThanOrEqual(0)
    }
    expect(new Set(SEARCH_VARIABLES.map(({ id }) => id)).size).toBe(
      SEARCH_VARIABLES.length
    )
  })

  it("is there before the order leaves, or the variable is refused", () => {
    for (const one of SEARCH_VARIABLES)
      expect(lateProblem(one, looks)).toBe(null)
    const late = { id: "late@1", knownAfterMs: looks.delayMs + 1 }
    expect(lateProblem(late, looks)).toMatch(/late@1 is known 251 ms after/)
  })

  it("names what the bars cannot say, with what it would take", () => {
    for (const { id, needs } of MISSING_VARIABLES) {
      expect(() => variableOf(id)).toThrow()
      expect(needs.length).toBeGreaterThan(0)
    }
  })
})
