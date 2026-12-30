/**
 * `learned-odds@13`: the favorites that look half a cent too cheap or more. What two such
 * strategies do in one account is in `sim/set-account.test.ts` and, for the bot, in
 * `apps/bot/src/small-edges.test.ts`.
 *
 * YES is offered at 80 cents and costs 81.12 with its fee, unless a test says otherwise.
 */
import { describe, expect, it } from "vitest"

import type { Rule } from "../rule"
import { judgeTurn } from "../sim/rule-engine"
import { OPEN, viewWith } from "../sim/testing"
import { createRandom } from "../testing/random"
import { findVersion } from "../strategy/catalog"
import { priceFromCents } from "../units"
import { edgeAt } from "./signal"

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

describe("the least edge", () => {
  it.each<[edge: number, small: boolean, main: boolean]>([
    [0.4, false, false],
    [0.6, true, false],
    [0.9, true, false],
    [1.1, true, true],
  ])("at %s cents: it buys %s, the main rule %s", (edge, small, main) => {
    const buys = (rule: Rule) => turn(rule, 81.12 + edge).request !== null
    expect([buys(SMALL), buys(MAIN)]).toEqual([small, main])
  })
})

describe("what it pays", () => {
  it("bids just below the offer, and then no more than leaves half a cent", () => {
    // 81 cents cost 82.08 with the fee, so 0.6 cents of edge at 80 are gone there.
    expect(turn(SMALL, 81.72)).toMatchObject({
      request: { price: 7_900, postOnly: true },
      then: { price: 8_000, postOnly: false },
    })
    // Odds of 84%: 0.97 cents of edge at 82, and 0.01 at 83. The main rule would pay 90.
    expect(turn(SMALL, 84)).toMatchObject({ then: { price: 8_200 } })
    expect(turn(MAIN, 84)).toMatchObject({ then: { price: 9_000 } })
  })

  it("never lies past the price where its edge is gone, whatever is offered", () => {
    const random = createRandom(13)
    let bought = 0
    for (let i = 0; i < 2_000; i++) {
      const ask = 70 + Math.floor(random.uniform() * 29)
      const view = look(ask + 6 * random.uniform(), ask)
      const { then } = judgeTurn(SMALL, view, TURN) as {
        then?: { price: number }
      }
      if (then === undefined) continue
      bought++
      const edge = edgeAt(SMALL, "yes", then.price, view, "blended") ?? 0
      expect(edge / 100).toBeGreaterThanOrEqual(0.5 - 1e-9)
    }
    expect(bought).toBeGreaterThan(500)
  })
})
