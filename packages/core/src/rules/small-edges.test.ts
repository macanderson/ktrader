/**
 * `learned-odds@13`: the favorites that look half a cent to 1 cent too cheap. The main rule
 * buys from 1 cent on. What the two do in one account is in `sim/set-account.test.ts` and, for the bot, in
 * `apps/bot/src/small-edges.test.ts`.
 *
 * YES is offered at 80 cents and costs 81.12 with its fee, unless a test says otherwise.
 */
import { describe, expect, it } from "vitest"

import type { MarketView } from "../engine"
import type { Rule } from "../rule"
import { judgeTurn } from "../sim/rule-engine"
import { OPEN, viewWith } from "../sim/testing"
import { createRandom } from "../testing/random"
import { findVersion } from "../strategy/catalog"
import { priceFromCents } from "../units"
import { edgeAt, entryCost, hasTurned } from "./signal"

const ruleOf = (id: string): Rule => {
  const version = findVersion(id)
  if (!version) throw new Error(`There is no ${id} in the catalog.`)
  return version.rule
}
const SMALL = ruleOf("learned-odds@13")
const MAIN = ruleOf("learned-odds@12")

const TURN = OPEN + 5 * 60_000
/** The blended odds of YES in percent, and what it is offered at in cents. */
const look = (odds: number, ask = 80) =>
  viewWith({
    ts: TURN,
    bid: priceFromCents(ask - 2),
    ask: priceFromCents(ask),
    blended: odds / 100,
  })
const turn = (rule: Rule, ...asked: Parameters<typeof look>) =>
  judgeTurn(rule, look(...asked), TURN)
/** Whether the rule for small edges buys, and whether the main rule does. */
const buyers = (view: MarketView) =>
  [SMALL, MAIN].map((rule) => judgeTurn(rule, view, TURN).request !== null)

describe("the edges that it buys", () => {
  it.each<[edge: number, small: boolean, main: boolean]>([
    [0.4, false, false],
    [0.6, true, false],
    [0.9, true, false],
    [1.1, false, true],
    [5, false, true],
  ])("at %s cents: it buys %s, the main rule %s", (edge, small, main) => {
    expect(buyers(look(81.12 + edge))).toEqual([small, main])
  })

  it("meet those of the main rule at 1 cent: one of the two wants each edge above half a cent, and never both", () => {
    const random = createRandom(13)
    const counts = { none: 0, small: 0, main: 0 }
    for (let i = 0; i < 4_000; i++) {
      const ask = 70 + Math.floor(random.uniform() * 29)
      const cost = entryCost(MAIN, priceFromCents(ask), look(50, ask))
      // Every fourth look lies as close to 1 cent as a number can say.
      const cents = i % 4 === 0 ? 1 : 2 * random.uniform()
      const view = look((cost + cents * 100) / 100, ask)
      const edge =
        edgeAt(MAIN, "yes", priceFromCents(ask), view, "blended") ?? 0
      const wants = edge >= 100 ? "main" : edge >= 50 ? "small" : "none"
      counts[wants]++
      expect(buyers(view)).toEqual([wants === "small", wants === "main"])
    }
    for (const count of Object.values(counts))
      expect(count).toBeGreaterThan(500)
  })
})

describe("what it pays", () => {
  it("bids just below the offer, and then no more than the offer", () => {
    // 81 cents cost 82.08 with the fee, so 0.6 cents of edge at 80 are gone there.
    expect(turn(SMALL, 81.72)).toMatchObject({
      request: { price: 7_900, postOnly: true },
      then: { price: 8_000, postOnly: false },
    })
  })

  it("never lies past the price where its edge is gone, whatever is offered", () => {
    const random = createRandom(13)
    let bought = 0
    for (let i = 0; i < 4_000; i++) {
      const ask = 70 + Math.floor(random.uniform() * 29)
      const view = look(ask + 4 * random.uniform(), ask)
      const { then } = judgeTurn(SMALL, view, TURN) as {
        then?: { price: number }
      }
      if (then === undefined) continue
      bought++
      const edge = edgeAt(SMALL, "yes", then.price, view, "blended") ?? 0
      expect(edge / 100).toBeGreaterThanOrEqual(0.5 - 1e-9)
    }
    expect(bought).toBeGreaterThan(300)
  })
})

describe("a highest edge", () => {
  it("buys neither side when the better one is past it, as the other one costs more than it is worth", () => {
    // NO costs 22 cents and is worth 10.
    expect(judgeTurn(SMALL, look(90), TURN)).toMatchObject({
      side: null,
      why: "no signal",
    })
  })

  it("does not hide that the signal turned to the other side", () => {
    const view = look(90)
    expect(hasTurned(SMALL, "no", view)).toBe(true)
    expect(hasTurned(SMALL, "yes", view)).toBe(false)
    expect(hasTurned(SMALL, "no", look(80))).toBe(false)
  })
})
