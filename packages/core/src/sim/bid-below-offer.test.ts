/**
 * The first bid of a turn that stands one price step below the offer (`order.bidAt`): where
 * it stands, and what the turn does then. What it shares with a bid at the best bid is in
 * `rule-engine.test.ts`, "bidding first". How the orders travel to an exchange is in
 * `apps/bot/src/order-styles.test.ts`.
 */
import { describe, expect, it } from "vitest"

import type { Intent, MarketView } from "../engine"
import { applyFill, flatPosition } from "../risk/account"
import type { Order } from "../orders"
import type { Rule } from "../rule"
import { ABOVE_98_BID_FIRST } from "../rules/above-98"
import { onYesScale } from "../rules/side"
import { createRandom } from "../testing/random"
import { FINE_TAILS, tickDown, WHOLE_CENTS } from "../ticks"
import { bidOverTs, judgeTurn, NEW_RULE_STATE, stepRule } from "./rule-engine"
import type { RuleState } from "./rule-engine"
import { CLOSE, market, OPEN, orderWith, ruleWith, viewWith } from "./testing"

const START = OPEN + 60_000
const at = (seconds: number): number => START + seconds * 1_000

const AT_BEST_BID = { kind: "take", maxSlippage: 10, bidFirst: 5 } as const
const BELOW_OFFER = { ...AT_BEST_BID, bidAt: "below_offer" } as const
const BUYS_AT_ONCE = { kind: "take", maxSlippage: 10 } as const

const ruleFor = (
  side: "yes" | "no",
  order: Rule["order"] = BELOW_OFFER
): Rule =>
  ruleWith({
    every: 60,
    maxEntries: 13,
    entry: { kind: "always", side },
    filters: { price: { min: 0.1, max: 99.9 }, maxSpread: 100 },
    order,
  })
const YES = ruleFor("yes")

type Look = Partial<MarketView> & { after?: number }

/** Shows the rule one look after the other and returns what it did each time. */
function play(rule: Rule, looks: readonly Look[], start = NEW_RULE_STATE) {
  let state: RuleState = start
  const did = looks.map(({ after = 0, ...view }) => {
    const step = stepRule(rule, state, viewWith({ ts: at(after), ...view }))
    state = step.state
    return step.intents
  })
  return { state, did, last: did.at(-1) ?? [] }
}

const placed = (intents: readonly Intent[] = []) =>
  intents.flatMap((intent) => (intent.kind === "place" ? [intent.request] : []))
const cents = (price: number | null): number | null =>
  price === null ? null : Math.round(price * 100)
/** So many hundredths of a YES contract, bought at this price. */
const held = (qty: number, price: number) =>
  applyFill(flatPosition("TEST-1"), { book: "bid", price, qty, fee: 0 })

describe("where the bid stands", () => {
  // All in YES cents. A bid for NO is an offer of YES, one step above the best bid for YES.
  it.each<
    [side: "yes" | "no", bid: number | null, ask: number | null, at: number]
  >([
    // One step apart: that is the best bid itself.
    ["yes", 48, 49, 48],
    ["yes", 98.4, 98.5, 98.4],
    ["yes", 5.4, 5.5, 5.4],
    ["no", 48, 49, 49],
    ["no", 1.5, 1.6, 1.6],
    // Further apart: between the two.
    ["yes", 48, 52, 51],
    ["yes", 97.9, 98.5, 98.4],
    ["yes", 5, 5.5, 5.4],
    ["no", 48, 52, 49],
    ["no", 1.5, 2.1, 1.6],
    ["no", 94.5, 95, 94.6],
    // The step changes at 90 cents of the side that is bought.
    ["yes", 85, 90.1, 90],
    ["yes", 85, 90, 89],
    ["no", 9.9, 15, 10],
    ["no", 10, 15, 11],
    // And at 10 cents.
    ["yes", 8, 11, 10],
    ["yes", 8, 10, 9.9],
    ["no", 89, 92, 90],
    ["no", 90, 92, 90.1],
    // Nobody bids for that side.
    ["yes", null, 98.5, 98.4],
    ["yes", null, 52, 51],
    ["no", 1.5, null, 1.6],
  ])("%s with YES at %s to %s: %s", (side, bid, ask, price) => {
    const view = viewWith({ bid: cents(bid), ask: cents(ask) })
    expect(judgeTurn(ruleFor(side), view, START)).toMatchObject({
      request: {
        book: side === "yes" ? "bid" : "ask",
        price: cents(price),
        postOnly: true,
        expiresTs: at(5),
        reason:
          "The rule always wants this side. It waits one price step below the offer first.",
      },
      then: { postOnly: false },
    })
  })

  it("is a whole cent below the offer where the market takes whole cents only", () => {
    const spec = market({ bands: WHOLE_CENTS })
    const price = (side: "yes" | "no", bid: number, ask: number) =>
      judgeTurn(ruleFor(side), viewWith({ spec, bid, ask }), START).request
        ?.price
    expect(price("yes", 9_500, 9_900)).toBe(9_800)
    expect(price("yes", 9_800, 9_900)).toBe(9_800)
    expect(price("no", 100, 500)).toBe(200)
  })

  it("can be a step below the lowest price of the filter, because the offer is what is judged", () => {
    const rule = {
      ...YES,
      filters: { ...YES.filters, price: { min: 70, max: 98 } },
    }
    const judge = (bid: number, ask: number) =>
      judgeTurn(rule, viewWith({ bid, ask }), START)
    expect(judge(6_500, 7_000)).toMatchObject({ request: { price: 6_900 } })
    expect(judge(6_500, 6_900)).toMatchObject({ request: null, why: "price" })
    // At the highest price the order after the bid pays that price and no more.
    expect(judge(9_600, 9_800)).toMatchObject({
      request: { price: 9_790 },
      then: { price: 9_800 },
    })
    expect(judge(9_790, 9_810)).toMatchObject({ request: null, why: "price" })
  })
})

it("never bids more than the turn would pay, at any price of either side and grid", () => {
  const random = createRandom(7)
  const orders: Rule["order"][] = [
    { ...BELOW_OFFER, maxSlippage: 0 },
    BELOW_OFFER,
    { ...BELOW_OFFER, maxSlippage: 0, upTo: "edge" },
  ]
  let bids = 0
  for (const bands of [FINE_TAILS, WHOLE_CENTS])
    for (let price = 10; price < 10_000; price += 10)
      for (const side of ["yes", "no"] as const)
        for (const order of orders) {
          const isEdge = order.kind === "take" && order.upTo === "edge"
          const max = 0.1 + Math.floor(random.uniform() * 999) / 10
          const rule = {
            ...ruleFor(side, order),
            // The odds are sometimes just enough for the offer, and mostly for more.
            ...(isEdge && {
              entry: { kind: "edge", minEdge: 0, odds: "model" } as const,
            }),
            filters: { ...YES.filters, price: { min: 0.1, max } },
          }
          const yes = random.uniform()
          const view = viewWith({
            spec: market({ bands }),
            bid: side === "no" ? price : null,
            ask: side === "yes" ? price : null,
            model: isEdge ? yes : null,
          })
          const judged = judgeTurn(rule, view, START)
          if (judged.request === null || judged.then === undefined) continue
          bids++
          const bid = onYesScale(side, judged.request.price)
          const limit = onYesScale(side, judged.then.price)
          expect(bid).toBeLessThan(onYesScale(side, price))
          expect(bid).toBeLessThanOrEqual(limit)
        }
  expect(bids).toBeGreaterThan(2_000)
})

describe("a market with one side only", () => {
  it("gets a bid when nobody bids, where a bid at the best bid has nowhere to stand", () => {
    const only = { bid: null, ask: 9_850 }
    expect(placed(play(YES, [only]).last)).toMatchObject([
      { price: 9_840, postOnly: true },
    ])
    const atBest = play(ruleFor("yes", AT_BEST_BID), [only])
    expect(placed(atBest.last)).toMatchObject([{ postOnly: false }])
  })

  it("gets nothing when nobody offers: the rule sees no price, and by its odds no signal", () => {
    const noOffer = viewWith({ bid: 9_800, ask: null, model: 0.999 })
    expect(judgeTurn(YES, noOffer, START)).toMatchObject({
      request: null,
      why: "price",
    })
    expect(judgeTurn(ABOVE_98_BID_FIRST, noOffer, START)).toMatchObject({
      request: null,
      why: "no signal",
    })
    const noOfferOfNo = viewWith({ bid: null, ask: 200 })
    expect(judgeTurn(ruleFor("no"), noOfferOfNo, START)).toMatchObject({
      request: null,
      why: "price",
    })
  })

  it("is bought from at once when the offer is the lowest price there is", () => {
    const { last, state } = play(YES, [{ bid: null, ask: 10 }])
    expect(placed(last)).toMatchObject([{ price: 1_000, postOnly: false }])
    expect(state.attempt).not.toHaveProperty("limit")
  })
})

describe("the turn around the bid", () => {
  /** 48 to 52 cents: the bid stands alone at 51. */
  const wide = { bid: 4_800, ask: 5_200 }
  const five = { ...YES, size: { kind: "contracts", contracts: 5 } } as const
  const bid = (changes: Partial<Order> = {}): Order =>
    orderWith({ price: 5_100, qty: 500, expiresTs: at(5), ...changes })

  it("waits for its time, buys what is left with the order of the start, and counts once", () => {
    const part = bid({ filledQty: 200 })
    const two = held(200, 5_100)
    const { did, state } = play(five, [
      wide,
      { after: 2, orders: [part], position: two },
      { after: 5, orders: [part], position: two },
      { after: 5.5, bid: 5_600, ask: 5_800, position: two },
      { after: 6, position: held(500, 5_500) },
    ])
    expect(did.map((one) => one.length)).toEqual([1, 0, 1, 1, 0])
    expect(did[2]).toMatchObject([
      { kind: "cancel", reason: "The wait at the bid is over." },
    ])
    expect(placed(did[3])).toMatchObject([
      { price: 6_200, qty: 300, postOnly: false },
    ])
    expect(state).toMatchObject({ entries: 1, attempt: null })
  })

  it("is over as long after its start as with a bid at the best bid", () => {
    const { state } = play(YES, [{ after: 0.4, ...wide }])
    expect(state.attempt).toMatchObject({ from: 0, goal: 100, limit: 6_200 })
    expect(bidOverTs(YES, state)).toBe(at(5.4))
    expect(bidOverTs(ruleFor("yes", AT_BEST_BID), state)).toBe(at(5.4))
  })

  it("buys at once when the exchange refused the bid because the offer came down to it", () => {
    // The refused order is no longer listed at the next look, long before the wait is over.
    const { did, state } = play(YES, [
      wide,
      { after: 0.5, bid: 4_800, ask: 5_100 },
      { after: 1, position: held(100, 5_100) },
    ])
    expect(placed(did[1])).toMatchObject([
      { price: 6_200, qty: 100, postOnly: false, expiresTs: at(4) },
    ])
    expect(state).toMatchObject({ entries: 1, sent: 2, attempt: null })
  })

  it("goes on from what was saved while the bid waits", () => {
    const looks: Look[] = [
      wide,
      { after: 2, orders: [bid({ qty: 100 })] },
      { after: 5, orders: [bid({ qty: 100 })] },
      { after: 6 },
      { after: 7, position: held(100, 5_200) },
    ]
    const whole = play(YES, looks)
    let state = NEW_RULE_STATE
    const did = looks.map((look) => {
      const saved = JSON.parse(JSON.stringify(state)) as RuleState
      const one = play(YES, [look], saved)
      state = one.state
      return one.last
    })
    expect(did).toEqual(whole.did)
    expect(did.map((one) => one.length)).toEqual([1, 0, 1, 1, 0])
    expect(state).toEqual(whole.state)
  })

  it("does the same as with a bid at the best bid, but for one sentence, where the two stand at one price", () => {
    const narrow = { bid: 5_100, ask: 5_200 }
    const looks: Look[] = [
      narrow,
      { after: 2, ...narrow, orders: [bid()] },
      { after: 5, ...narrow, orders: [bid()] },
      { after: 6, bid: 5_500, ask: 5_600 },
      { after: 60, ...narrow, position: held(300, 5_600) },
    ]
    const below = play(five, looks)
    const atBest = play({ ...five, order: AT_BEST_BID }, looks)
    const words = JSON.stringify(below.did).replaceAll(
      "It waits one price step below the offer first.",
      "It waits at the best bid first."
    )
    expect(JSON.parse(words)).toEqual(atBest.did)
    expect(below.state).toEqual(atBest.state)
    expect(placed(below.did[0])).toHaveLength(1)
    expect(placed(below.did[4])).toHaveLength(1)
  })

  it("asks for the same order after the bid as the rule that sends no bid", () => {
    for (const side of ["yes", "no"] as const) {
      const judged = judgeTurn(ruleFor(side), viewWith(wide), START)
      const plain = judgeTurn(
        ruleFor(side, BUYS_AT_ONCE),
        viewWith(wide),
        START
      )
      expect(judged).toMatchObject({ then: plain.request })
      expect(judged.request?.price).toBe(
        side === "yes" ? tickDown(5_200, FINE_TAILS) : 4_900
      )
    }
  })
})

describe("the favorites above 98¢ with one purchase in a window", () => {
  /** With so many seconds left: YES at 98.0 to 98.6 cents, worth 99.5. */
  const look = (left: number, changes: Partial<MarketView> = {}) =>
    viewWith({
      ts: CLOSE - left * 1_000,
      bid: 9_800,
      ask: 9_860,
      model: 0.995,
      ...changes,
    })
  const run = (views: readonly MarketView[]) => {
    let state = NEW_RULE_STATE
    const did = views.map((view) => {
      const step = stepRule(ABOVE_98_BID_FIRST, state, view)
      state = step.state
      return placed(step.intents)
    })
    return { did, state }
  }

  it("bids 98.5¢ first, and then pays up to the highest price that had the edge", () => {
    const { did } = run([look(600), look(594)])
    expect(did).toMatchObject([
      [{ price: 9_850, postOnly: true }],
      [{ price: 9_910, postOnly: false }],
    ])
  })

  it("tries again a minute later when a turn bought nothing", () => {
    const { did, state } = run([look(600), look(594), look(590), look(540)])
    expect(did.map((one) => one.length)).toEqual([1, 1, 0, 1])
    expect(state.entries).toBe(0)
  })

  it("buys nothing more in the window once a turn bought a part", () => {
    const part = { position: held(40, 9_850) }
    const { did, state } = run([
      look(600),
      look(594, part),
      look(590, part),
      ...[540, 480, 60].map((left) => look(left, part)),
    ])
    expect(did.map((one) => one.length)).toEqual([1, 1, 0, 0, 0, 0])
    expect(did[1]).toMatchObject([{ qty: 60 }])
    expect(state.entries).toBe(1)
  })
})
