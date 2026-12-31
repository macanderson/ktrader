import { describe, expect, it } from "vitest"

import type { Intent, Lookback, MarketView } from "../engine"
import type { Order, Position } from "../orders"
import { applyFill, flatPosition } from "../risk/account"
import { holdsToResult } from "../rule"
import type { Rule } from "../rule"
import { parseRule } from "../rules/schema"
import { engineNeeded } from "../strategy/version"
import { createRandom } from "../testing/random"
import {
  judgeTurn,
  NEW_RULE_STATE,
  stepRule,
  withoutFuture,
} from "./rule-engine"
import type { RuleState } from "./rule-engine"
import {
  CLOSE,
  market,
  NO_EXIT,
  OPEN,
  orderWith,
  ruleWith,
  viewWith,
} from "./testing"

const START = OPEN + 60_000
const at = (seconds: number): number => START + seconds * 1_000

/** What the rule sees after that many seconds. */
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

/** YES contracts bought at this price in cents, or NO contracts when the number is negative. */
const held = (contracts: number, cents = 50): Position =>
  applyFill(flatPosition("TEST-1"), {
    book: contracts > 0 ? "bid" : "ask",
    price: contracts > 0 ? cents * 100 : 10_000 - cents * 100,
    qty: Math.abs(contracts) * 100,
    fee: 0,
  })

const placed = (intents: readonly Intent[]) =>
  intents.flatMap((intent) => (intent.kind === "place" ? [intent.request] : []))
const canceled = (intents: readonly Intent[]) =>
  intents.flatMap((intent) => (intent.kind === "cancel" ? [intent] : []))

/** Bitcoin stands this many hundredths of a percent above 50,000, where it was before. */
const moved = (bps: number, before: number | null = null): Lookback => ({
  ...viewWith().past,
  index: (ago) => (ago === 0 ? 50_000 * (1 + bps / 10_000) : before),
})

const WAIT = {
  kind: "wait",
  offset: 0,
  cancelAfter: 60,
  cancelOnMove: 5,
} as const
const WAITING = ruleWith({ order: WAIT })
/** Resting where `WAITING` puts its orders. */
const resting = (changes: Partial<Order> = {}): Order =>
  orderWith({ price: 4_800, ...changes })

describe("getting in", () => {
  it("buys YES from the cheapest seller", () => {
    const { last, state } = play(ruleWith(), [{}])
    expect(last).toEqual([
      {
        kind: "place",
        request: {
          ticker: "TEST-1",
          book: "bid",
          price: 5_000,
          qty: 100,
          tif: "gtc",
          postOnly: false,
          reduceOnly: false,
          expiresTs: at(3),
          reason: "The rule always wants this side.",
        },
      },
    ])
    expect(state).toMatchObject({ entries: 0, sent: 1 })
  })

  it("buys NO by selling YES to the best bid", () => {
    const rule = ruleWith({ entry: { kind: "always", side: "no" } })
    const [order] = placed(play(rule, [{}]).last)
    expect(order).toMatchObject({ book: "ask", price: 4_800, qty: 100 })
  })

  it("pays a little more when it may, but never more than its price filter", () => {
    const order = { kind: "take", maxSlippage: 3 } as const
    const limitUpTo = (max: number) =>
      placed(
        play(ruleWith({ order, filters: { price: { min: 10, max } } }), [{}])
          .last
      )[0]?.price
    expect(limitUpTo(90)).toBe(5_300)
    expect(limitUpTo(51)).toBe(5_100)
  })

  it("pays up to ten cents more than the price it saw, and never more than its price filter", () => {
    const order = { kind: "take", maxSlippage: 10 } as const
    const limit = (rule: Rule, view: Look) => placed(play(rule, [view]).last)[0]
    const favorites = ruleWith({
      order,
      filters: { price: { min: 70, max: 98 } },
    })
    expect(limit(favorites, { bid: 7_800, ask: 8_000 })).toMatchObject({
      book: "bid",
      price: 9_000,
      postOnly: false,
      expiresTs: at(3),
    })
    expect(limit(favorites, { bid: 9_300, ask: 9_500 })?.price).toBe(9_800)
    // NO for 80 cents may cost up to 90, which is YES at 10.
    const no = {
      ...favorites,
      entry: { kind: "always", side: "no" },
    } as const
    expect(limit(no, { bid: 2_000, ask: 2_200 })).toMatchObject({
      book: "ask",
      price: 1_000,
    })
    expect(limit(no, { bid: 500, ask: 700 })?.price).toBe(200)
    // A filter ends at 99.9 cents at the latest, so no limit is above that.
    const all = ruleWith({ order, filters: { price: { min: 70, max: 99.9 } } })
    expect(limit(all, { bid: 9_500, ask: 9_550 })?.price).toBe(9_990)
    // On whole cents the limit is the last whole cent below it.
    const whole = market({ bands: [{ from: 100, to: 9_900, step: 100 }] })
    expect(limit(all, { bid: 9_400, ask: 9_500, spec: whole })?.price).toBe(
      9_900
    )
  })

  it("pays up to the highest price that still has its edge, when told to", () => {
    const rule = ruleWith({
      entry: { kind: "edge", minEdge: 1, odds: "model" },
      order: { kind: "take", maxSlippage: 0, upTo: "edge" },
    })
    const limit = (view: Look) => placed(play(rule, [view]).last)[0]
    // Worth 56 cents: 53 cents still leave a cent after the fee, 54 do not.
    expect(limit({ model: 0.56 })).toMatchObject({ book: "bid", price: 5_300 })
    // NO is worth 60 cents: 57 cents leave a cent, which is YES at 43.
    expect(limit({ model: 0.4 })).toMatchObject({ book: "ask", price: 4_300 })
    // Never above the price filter, which ends at 90 cents here.
    expect(limit({ model: 0.99, bid: 8_800, ask: 8_900 })?.price).toBe(9_000)
    // The same order in a rule that buys in turns.
    const turns = { ...rule, every: 60, maxEntries: 13 }
    expect(placed(play(turns, [{ model: 0.56 }]).last)).toMatchObject([
      { price: 5_300 },
    ])
  })

  it("waits at the best bid until the time is up", () => {
    const [order] = placed(play(WAITING, [{}]).last)
    expect(order).toMatchObject({
      book: "bid",
      price: 4_800,
      postOnly: true,
      expiresTs: at(60),
    })
  })

  it("does not leave an order in the market that could fill too late", () => {
    const filters = { secondsLeft: { min: 300, max: 900 } }
    const expiry = (rule: Rule, ts = START) =>
      placed(play(rule, [{ ts }]).last)[0]?.expiresTs
    const order = { ...WAIT, cancelAfter: 3_600 }
    expect(expiry(ruleWith({ order }))).toBe(CLOSE)
    expect(expiry(ruleWith({ order, filters }))).toBe(CLOSE - 300_000)
    // In the last moment there is time left to buy at once, but none to wait.
    const last = CLOSE - 300_000
    expect(expiry(ruleWith({ order, filters }), last - 1)).toBe(last)
    expect(expiry(ruleWith({ order, filters }), last)).toBeUndefined()
    expect(expiry(ruleWith({ filters }), last)).toBe(last + 3_000)
  })

  it("does nothing without a signal", () => {
    const rule = ruleWith({
      entry: { kind: "bitcoin_move", bps: 5, seconds: 10, stance: "follow" },
    })
    expect(play(rule, [{ past: moved(4.9, 50_000) }]).last).toEqual([])
    expect(play(rule, [{ past: moved(5.1, 50_000) }]).last).toHaveLength(1)
  })

  it("buys a part of a contract when its money does not pay for a whole one", () => {
    const rule = (dollars: number) =>
      ruleWith({
        size: { kind: "dollars", dollars },
        filters: { price: { min: 10, max: 99 } },
      })
    const view = { bid: 9_700, ask: 9_800 }
    const buys = (dollars: number) =>
      placed(play(rule(dollars), [view]).last).map(({ qty }) => qty)
    // 98.1372¢ each with the fee.
    expect(buys(1)).toEqual([101])
    expect(buys(0.9)).toEqual([91])
    expect(buys(0.01)).toEqual([1])
    // Only what does not pay for a hundredth buys nothing.
    expect(buys(0.009)).toEqual([])
  })

  it("does nothing when a number behind its size is broken", () => {
    const rule = ruleWith({
      size: { kind: "kelly", fraction: 0.5, maxDollars: 100 },
    })
    expect(play(rule, [{ blended: 0.7 }]).last).toHaveLength(1)
    expect(play(rule, [{ blended: NaN }]).last).toEqual([])
  })

  it("puts out both sides or none", () => {
    const both = { kind: "always", side: "both" } as const
    const quote = (view: Look, filters = {}) =>
      placed(
        play(ruleWith({ order: WAIT, entry: both, filters }), [view]).last
      ).map(({ book, price }) => [book, price])
    expect(quote({ bid: 4_800, ask: 5_100 })).toEqual([
      ["bid", 4_800],
      ["ask", 5_100],
    ])
    // YES at 48¢ would be fine, NO at 49¢ would not.
    const price = { min: 40, max: 48.5 }
    expect(quote({ bid: 4_800, ask: 5_100 }, { price })).toEqual([])
    expect(quote({ bid: null, ask: 500 })).toEqual([])
  })

  it("does not trade against itself when it improves both prices", () => {
    const rule = ruleWith({
      entry: { kind: "always", side: "both" },
      order: { ...WAIT, offset: 1 },
    })
    const prices = (bid: number, ask: number) =>
      placed(play(rule, [{ bid, ask }]).last).map(({ price }) => price)
    expect(prices(4_800, 5_100)).toEqual([4_900, 5_000])
    expect(prices(4_800, 5_000)).toEqual([])
  })

  it.each<[string, Look, Look, Partial<Rule["filters"]>]>([
    [
      "too much time is left",
      { ts: CLOSE - 300_000 },
      { ts: CLOSE - 300_001 },
      { secondsLeft: { min: 120, max: 300 } },
    ],
    [
      "too little time is left",
      { ts: CLOSE - 120_000 },
      { ts: CLOSE - 119_999 },
      { secondsLeft: { min: 120, max: 300 } },
    ],
    [
      "it is too expensive",
      {},
      { ask: 5_100 },
      { price: { min: 45, max: 50 } },
    ],
    [
      "it is too cheap",
      {},
      { ask: 4_900 },
      { price: { min: 50, max: 90 }, maxSpread: 5 },
    ],
    ["the spread is too wide", {}, { bid: 4_700 }, { maxSpread: 2 }],
    ["nobody bids", {}, { bid: null }, {}],
    ["nobody sells", {}, { ask: null }, {}],
    ["prices cross", {}, { bid: 5_000 }, {}],
    ["news is due", {}, { newsWindow: true }, { skipNews: true }],
    ["the market is paused", {}, { spec: market({ status: "paused" }) }, {}],
    ["the market is closed", {}, { ts: CLOSE }, {}],
  ])("does nothing when %s", (_why, good, bad, filters) => {
    const rule = ruleWith({ filters })
    expect(play(rule, [good]).last).toHaveLength(1)
    expect(play(rule, [bad]).last).toEqual([])
  })

  it("keeps to its hours in New York, also over midnight", () => {
    const trades = (from: number, to: number, hour: number): boolean => {
      const openTs = Date.UTC(2026, 11, 28, hour + 5)
      const spec = market({ openTs, closeTs: openTs + 900_000 })
      const rule = ruleWith({ filters: { hours: { from, to } } })
      return play(rule, [{ ts: openTs, spec }]).last.length > 0
    }
    expect([8, 9, 15, 16].map((hour) => trades(9, 16, hour))).toEqual([
      false,
      true,
      true,
      false,
    ])
    expect([21, 22, 23, 0, 1, 2].map((hour) => trades(22, 2, hour))).toEqual([
      false,
      true,
      true,
      true,
      true,
      false,
    ])
  })

  it.each(["pending", "unknown", "filled", "canceled"] as const)(
    "does not buy again while an order is %s and not yet settled in the books",
    (status) => {
      const orders = [orderWith({ status })]
      expect(play(ruleWith(), [{}, { orders }, { orders }]).did).toEqual([
        [expect.anything()],
        [],
        [],
      ])
    }
  )

  it("tries again a little later when an order found nothing, and that is no entry", () => {
    const { did, state } = play(ruleWith(), [
      {},
      { after: 1 },
      { after: 2 },
      { after: 3 },
    ])
    expect(did.map((intents) => intents.length)).toEqual([1, 0, 0, 1])
    expect(state).toMatchObject({ entries: 0, sent: 2 })
  })
})

describe("an order that waits", () => {
  const pulls = (rule: Rule, look: Look, order = resting()) =>
    canceled(play(rule, [{}, { orders: [order], ...look }]).last)

  it("stays while its reasons hold", () => {
    expect(pulls(WAITING, { after: 59 })).toEqual([])
    expect(pulls(WAITING, { after: 30, past: moved(-4.9) })).toEqual([])
    // Bitcoin rises: that is good for YES.
    expect(pulls(WAITING, { after: 30, past: moved(50) })).toEqual([])
    expect(pulls(WAITING, { newsWindow: true })).toEqual([])
    const patient = ruleWith({ order: { ...WAIT, cancelOnMove: null } })
    expect(pulls(patient, { past: moved(-50) })).toEqual([])
  })

  it("goes, or never comes, when a move of Bitcoin would have to pull it and nobody can see one", () => {
    const past = { ...viewWith().past, index: () => null }
    expect(pulls(WAITING, { past })).toMatchObject([
      { reason: "Nobody can say how Bitcoin moves." },
    ])
    expect(pulls(WAITING, { past: moved(NaN) })).toHaveLength(1)
    expect(play(WAITING, [{ past }]).last).toEqual([])

    const patient = ruleWith({ order: { ...WAIT, cancelOnMove: null } })
    const { did } = play(patient, [{ past }, { past, orders: [resting()] }])
    expect(did.map((intents) => intents.length)).toEqual([1, 0])
  })

  it("goes when it has waited long enough", () => {
    expect(pulls(WAITING, { after: 59.999 })).toEqual([])
    expect(pulls(WAITING, { after: 60 })).toEqual([
      {
        kind: "cancel",
        clientId: "run-1",
        reason: "It has waited long enough.",
      },
    ])
  })

  it("goes when Bitcoin moves against it, on either side", () => {
    expect(pulls(WAITING, { past: moved(-5.1) })).toHaveLength(1)
    const no = ruleWith({ order: WAIT, entry: { kind: "always", side: "no" } })
    const offer = resting({ book: "ask", price: 5_000 })
    expect(pulls(no, { past: moved(5.1) }, offer)).toHaveLength(1)
    expect(pulls(no, { past: moved(-50) }, offer)).toEqual([])
  })

  it("goes from a range when Bitcoin moves either way", () => {
    const rule = ruleWith({ market: "range", order: WAIT })
    const spec = market({ kind: "range" })
    for (const bps of [-5.1, 5.1])
      expect(pulls(rule, { spec, past: moved(bps) })).toHaveLength(1)
  })

  it("goes when news is due, if the rule keeps away from news", () => {
    const rule = ruleWith({ order: WAIT, filters: { skipNews: true } })
    expect(pulls(rule, { newsWindow: true })).toHaveLength(1)
  })

  it("goes when the signal turns around, but not when it only fades", () => {
    const rule = ruleWith({
      order: WAIT,
      entry: { kind: "leader", pick: "leader" },
    })
    const seen = (bid: number, ask: number) =>
      canceled(
        play(rule, [
          { bid: 5_000, ask: 5_200 },
          { bid, ask, orders: [resting({ price: 5_000 })] },
        ]).last
      )
    expect(seen(4_900, 5_100)).toEqual([])
    expect(seen(4_800, 5_000)).toHaveLength(1)
  })

  it("goes when the odds no longer beat its price", () => {
    const rule = ruleWith({
      order: WAIT,
      entry: { kind: "edge", minEdge: 5, odds: "model" },
    })
    const seen = (model: number | null) =>
      canceled(
        play(rule, [{ model: 0.6 }, { model, orders: [resting()] }]).last
      ).map(({ reason }) => reason)
    expect(seen(0.4801)).toEqual([])
    expect(seen(0.48)).toEqual(["The odds no longer beat its price."])
    expect(seen(NaN)).toEqual(["The odds no longer beat its price."])
    expect(seen(null)).toEqual(["The odds are not known."])
  })

  it("goes at once if it was meant to trade at once", () => {
    const left = orderWith({ filledQty: 40 })
    expect(pulls(ruleWith(), {}, left)).toMatchObject([
      { reason: "It did not trade at once." },
    ])
  })

  it("is asked to go once, and again when nothing happens", () => {
    const orders = [resting()]
    const { did } = play(
      WAITING,
      [0, 60, 61, 61.9, 62, 63].map((after) => ({
        after,
        orders: after === 0 ? [] : orders,
      }))
    )
    expect(did.map((intents) => canceled(intents).length)).toEqual([
      0, 1, 0, 0, 1, 0,
    ])
  })

  it("is forgotten once it is gone", () => {
    const orders = [resting(), resting({ clientId: "run-2" })]
    const asked = play(WAITING, [{}, { after: 60, orders }])
    expect(Object.keys(asked.state.canceled)).toEqual(["run-1", "run-2"])
    const one = play(WAITING, [{ after: 61, orders: [resting()] }], asked.state)
    expect(Object.keys(one.state.canceled)).toEqual(["run-1"])
    expect(play(WAITING, [{ after: 62 }], one.state).state.canceled).toEqual({})
  })
})

describe("getting out", () => {
  const outs = (exit: Partial<Rule["exit"]>, changes = {}) =>
    ruleWith({ exit, ...changes })

  it("offers everything it holds at the target, and nothing twice", () => {
    const rule = outs({ target: 4 })
    const { did } = play(rule, [
      {},
      { after: 1, position: held(1) },
      {
        after: 2,
        position: held(1),
        orders: [resting({ book: "ask", price: 5_400 })],
      },
    ])
    expect(did[1]).toEqual([
      {
        kind: "place",
        request: {
          ticker: "TEST-1",
          book: "ask",
          price: 5_400,
          qty: 100,
          tif: "gtc",
          postOnly: true,
          reduceOnly: false,
          expiresTs: CLOSE,
          reason: "Waiting at the profit target.",
        },
      },
    ])
    expect(did[2]).toEqual([])
  })

  it("takes the offer back in time to sell before the close", () => {
    const rule = outs(
      { target: 4, beforeClose: 30 },
      { filters: { secondsLeft: { min: 60, max: 900 } } }
    )
    const [order] = placed(play(rule, [{}, { position: held(1) }]).last)
    expect(order?.expiresTs).toBe(CLOSE - 30_000)
  })

  it("offers again a second later when an offer was turned away", () => {
    const looks = [0, 1, 1.999, 2].map((after) => ({
      after,
      ...(after > 0 ? { position: held(1) } : {}),
    }))
    const { did } = play(outs({ target: 4 }), looks)
    expect(did.map((one) => one.length)).toEqual([1, 1, 0, 1])
  })

  it("looks after the smallest part of a contract as well", () => {
    const rule = outs({ target: 4 })
    const tiny = { ...held(1), qty: 1, cost: 5_000 }
    expect(
      placed(play(rule, [{}, { after: 1, position: tiny }]).last)
    ).toMatchObject([{ book: "ask", price: 5_400, qty: 1 }])
  })

  it("does the same for NO, where the prices run the other way", () => {
    const rule = outs({ target: 4 }, { entry: { kind: "always", side: "no" } })
    // NO bought at 52¢, to be sold at 56¢: a bid for YES at 44¢.
    const [order] = placed(
      play(rule, [{}, { after: 1, position: held(-1, 52) }]).last
    )
    expect(order).toMatchObject({ book: "bid", price: 4_400, postOnly: true })
  })

  it("offers the rest as more contracts come in", () => {
    const rule = outs({ target: 4 }, { order: WAIT })
    const bid = resting({ price: 5_000, qty: 500, filledQty: 200 })
    const offer = resting({
      clientId: "run-2",
      book: "ask",
      price: 5_400,
      qty: 200,
    })
    const { did } = play(rule, [
      {},
      { after: 1, position: held(2), orders: [bid] },
      {
        after: 3,
        position: held(3),
        orders: [{ ...bid, filledQty: 300 }, offer],
      },
    ])
    expect(placed(did[1] ?? []).map(({ qty }) => qty)).toEqual([200])
    expect(placed(did[2] ?? []).map(({ qty }) => qty)).toEqual([100])
  })

  it("takes back offers that no longer match what is held", () => {
    const rule = outs({ target: 4 })
    const offer = resting({ book: "ask", price: 5_400, qty: 200 })
    const why = (changes: Partial<Order>, position = held(2)) =>
      canceled(
        play(rule, [
          {},
          { after: 1, position },
          { after: 2, position, orders: [{ ...offer, ...changes }] },
        ]).last
      )
    expect(why({})).toEqual([])
    expect(why({ price: 5_300 })).toHaveLength(1)
    expect(why({ qty: 300 })).toHaveLength(1)
    // Two of three were sold and one is still held.
    expect(why({ qty: 300, filledQty: 200 }, held(1))).toEqual([])
  })

  it("sells at once when the bid is at the target already", () => {
    for (const targetStyle of ["wait", "take"] as const) {
      const rule = outs({ target: 4, targetStyle })
      const seen = (bid: number) =>
        placed(
          play(rule, [{}, { after: 1, position: held(1), bid, ask: 9_000 }])
            .last
        )[0]
      expect(seen(5_400)).toMatchObject({
        book: "ask",
        price: 5_400,
        tif: "ioc",
        reduceOnly: true,
        expiresTs: null,
        reason: "The target is reached.",
      })
      expect(seen(5_300)?.tif).toBe(targetStyle === "wait" ? "gtc" : undefined)
    }
  })

  it("sells at the stop, a little below the bid to be sure", () => {
    const rule = outs({ stop: 5 })
    const seen = (bid: number) =>
      placed(
        play(rule, [{}, { after: 1, position: held(1), bid, ask: 5_300 }]).last
      )
    expect(seen(4_600)).toEqual([])
    expect(seen(4_500)).toEqual([
      {
        ticker: "TEST-1",
        book: "ask",
        price: 4_000,
        qty: 100,
        tif: "ioc",
        postOnly: false,
        reduceOnly: true,
        expiresTs: null,
        reason: "The stop is reached.",
      },
    ])
  })

  it("clears its own orders away before it sells", () => {
    const rule = outs({ target: 4, stop: 5 })
    const orders = [
      resting({ clientId: "entry" }),
      resting({ clientId: "target", book: "ask", price: 5_400 }),
      // Nobody knows whether this one exists, so it cannot be canceled.
      resting({ clientId: "lost", status: "unknown" }),
    ]
    const view = { position: held(1), orders }
    const { last } = play(rule, [{}, { after: 1, ...view, bid: 4_500 }])
    expect(
      last.map((intent) =>
        intent.kind === "cancel" ? intent.clientId : intent.request.tif
      )
    ).toEqual(["entry", "target", "ioc"])
  })

  it("goes on selling every second until nothing is left, even if the price comes back", () => {
    const rule = outs({ stop: 5 })
    const { did } = play(rule, [
      {},
      { after: 1, position: held(3), bid: 4_500 },
      { after: 1.5, position: held(2), bid: 5_600, ask: 5_700 },
      { after: 2, position: held(2), bid: 5_600, ask: 5_700 },
      { after: 3 },
      { after: 4 },
    ])
    expect(did.map((one) => placed(one).map(({ qty }) => qty))).toEqual([
      [100],
      [300],
      [],
      [200],
      [],
      [],
    ])
  })

  it("waits for a buyer when there is none", () => {
    const rule = outs({ target: 4, after: 10 })
    const orders = [resting({ book: "ask", price: 5_400 })]
    const { did } = play(rule, [
      {},
      { after: 1, position: held(1) },
      { after: 10, position: held(1), orders, bid: null },
      { after: 11, position: held(1), bid: null },
      { after: 12, position: held(1), bid: 10, ask: 100 },
    ])
    expect(did[2]).toMatchObject([{ kind: "cancel" }])
    expect(did[3]).toEqual([])
    // Nobody can sell for less than a tenth of a cent.
    expect(placed(did[4] ?? [])).toMatchObject([{ price: 10, tif: "ioc" }])
  })

  it("counts the holding time from the order that bought at once, or from the fill of one that waited", () => {
    const seconds = (rule: Rule): number | undefined => {
      const times = [0, 1, 4, 5, 19.999, 20, 24.999, 25]
      const looks = times.map((after) => ({
        after,
        ...(after > 0 && after < 5 ? { orders: [resting()] } : {}),
        ...(after >= 5 ? { position: held(1) } : {}),
      }))
      const { did } = play(rule, looks)
      return times[did.findIndex((one) => placed(one)[0]?.tif === "ioc")]
    }
    expect(seconds(outs({ after: 20 }))).toBe(20)
    expect(seconds(outs({ after: 20 }, { order: WAIT }))).toBe(25)
  })

  it("gets out before the close", () => {
    const rule = outs(
      { beforeClose: 30 },
      { filters: { secondsLeft: { min: 60, max: 900 } } }
    )
    const seen = (left: number) =>
      play(rule, [{}, { ts: CLOSE - left * 1_000, position: held(1) }]).last
    expect(seen(30.001)).toEqual([])
    expect(placed(seen(30))).toMatchObject([{ reason: "The close is near." }])
  })

  it("gets out when the signal turns around, not when it only fades", () => {
    const rule = outs(
      { onReversal: true },
      {
        entry: { kind: "bitcoin_move", bps: 5, seconds: 10, stance: "follow" },
      }
    )
    const seen = (bps: number) =>
      play(rule, [
        { past: moved(6, 50_000) },
        { after: 1, position: held(1), past: moved(bps, 50_000) },
      ]).last
    expect(seen(0)).toEqual([])
    expect(seen(-4)).toEqual([])
    expect(placed(seen(-6))).toMatchObject([
      { tif: "ioc", reason: "The signal turned around." },
    ])
  })

  it("holds still while an order is lost, but still gets out when it has to", () => {
    const rule = outs({ target: 4, stop: 5 })
    const orders = [resting({ status: "unknown" })]
    const seen = (bid: number) =>
      play(rule, [{}, { after: 1, position: held(2), orders, bid }]).last
    expect(seen(4_800)).toEqual([])
    expect(placed(seen(4_500))).toMatchObject([{ qty: 200, reduceOnly: true }])
  })
})

describe("the two sides of a market", () => {
  type Priced = Pick<Order, "book" | "price">
  const turnOrder = <T extends Priced>(order: T): T => ({
    ...order,
    book: order.book === "bid" ? "ask" : "bid",
    price: 10_000 - order.price,
  })
  const turn = (price: number | null) =>
    price === null ? null : 10_000 - price
  /** The same moment for somebody who says NO where we say YES. */
  const turnView = (view: MarketView): MarketView => ({
    ...view,
    bid: turn(view.ask),
    ask: turn(view.bid),
    model: 1 - (view.model ?? 0),
    past: {
      ...view.past,
      index: (ago) => 100_000 - (view.past.index(ago) ?? 0),
    },
    position: { ...view.position, qty: -view.position.qty },
    orders: view.orders.map(turnOrder),
  })

  const always = (side: "yes" | "no") => ({ kind: "always", side }) as const
  const busy = { maxEntries: 100, size: { kind: "contracts", contracts: 4 } }
  it.each<[string, Partial<Rule>, Partial<Rule>?]>([
    [
      "buys at once and waits to sell",
      {
        entry: always("yes"),
        exit: { ...NO_EXIT, target: 3, stop: 4, after: 40 },
      },
      { entry: always("no") },
    ],
    [
      "waits to buy and sells at once",
      {
        entry: always("yes"),
        order: { ...WAIT, offset: 1 },
        exit: { ...NO_EXIT, target: 3, stop: 4, targetStyle: "take" },
      },
      { entry: always("no") },
    ],
    [
      "follows the leader",
      {
        entry: { kind: "leader", pick: "leader" },
        order: WAIT,
        exit: { ...NO_EXIT, target: 2, onReversal: true },
      },
    ],
    [
      "follows Bitcoin",
      {
        entry: { kind: "bitcoin_move", bps: 5, seconds: 10, stance: "follow" },
        order: { kind: "take", maxSlippage: 2 },
        exit: { ...NO_EXIT, stop: 3, onReversal: true },
      },
    ],
    [
      "goes by its own odds",
      {
        entry: { kind: "edge", minEdge: 1, odds: "model" },
        order: WAIT,
        size: { kind: "kelly", fraction: 0.5, maxDollars: 20 },
        exit: { ...NO_EXIT, target: 4, onReversal: true, targetStyle: "take" },
      },
    ],
  ])("are treated alike by a rule that %s", (_what, forYes, forNo = {}) => {
    const random = createRandom(5)
    const chance = (p: number): boolean => random.uniform() < p
    const pick = (from: number, to: number): number =>
      from + Math.floor(random.uniform() * (to - from + 1))
    const rule = ruleWith({ ...busy, ...forYes } as Partial<Rule>)
    const other = { ...rule, ...forNo }
    let [state, otherState] = [NEW_RULE_STATE, NEW_RULE_STATE]
    let position = flatPosition("TEST-1")
    let orders: Order[] = []
    let bid = 4_900
    let bitcoin = 0
    const counts = { place: 0, cancel: 0 }

    for (let second = 0; second < 600; second++) {
      bid = Math.min(7_500, Math.max(2_500, bid + 100 * pick(-2, 2)))
      const ask = bid + 100 * pick(1, 3)
      bitcoin = Math.min(12, Math.max(-12, bitcoin + 4 * pick(-1, 1)))
      const trade = (order: Order, price: number): void => {
        const qty = chance(0.5) ? order.qty - order.filledQty : 100
        order.filledQty += qty
        position = applyFill(position, { book: order.book, price, qty, fee: 0 })
      }
      for (const order of orders) if (chance(0.2)) trade(order, order.price)
      orders = orders.filter((one) => one.filledQty < one.qty && !chance(0.02))

      const view = viewWith({
        ts: OPEN + second * 1_000,
        bid,
        ask,
        // Never right in the middle, where both sides are worth the same.
        model: (bid + 37 + 100 * pick(-6, 6)) / 10_000,
        past: moved(bitcoin, 50_000),
        position,
        orders,
      })
      const step = stepRule(rule, state, view)
      const turned = stepRule(other, otherState, turnView(view))
      expect(
        turned.intents.map((intent) =>
          intent.kind === "place"
            ? { ...intent, request: turnOrder(intent.request) }
            : intent
        )
      ).toEqual(step.intents)
      state = step.state
      otherState = turned.state

      for (const intent of step.intents) {
        counts[intent.kind]++
        if (intent.kind === "cancel") {
          orders = orders.filter((one) => one.clientId !== intent.clientId)
          continue
        }
        const { request } = intent
        const clientId = `run-${counts.place}`
        const order = orderWith({ ...request, clientId, createdTs: view.ts })
        const best = request.book === "bid" ? ask : bid
        if (request.postOnly) orders.push(order)
        else if (chance(0.8)) trade(order, best)
      }
    }
    expect(counts.place).toBeGreaterThan(50)
    expect(state.entries).toBeGreaterThan(20)
  })
})

describe("one trade after the other", () => {
  const again = (changes: Partial<Rule>) =>
    ruleWith({ maxEntries: 2, cooldown: 30, ...changes })
  const lost = { ...flatPosition("TEST-1"), realized: -50_000 }

  it("waits after a trade and stops after the last one", () => {
    const { did, state } = play(again({}), [
      {},
      { after: 1, position: held(1) },
      { after: 10, position: lost },
      { after: 39.999, position: lost },
      { after: 40, position: lost },
      { after: 41, position: { ...held(1), realized: -50_000 } },
      { after: 50, position: { ...lost, realized: -90_000 } },
      { after: 200, position: { ...lost, realized: -90_000 } },
    ])
    expect(did.map((one) => one.length)).toEqual([1, 0, 0, 0, 1, 0, 0, 0])
    expect(state).toMatchObject({ entries: 2, sent: 2, trade: null })
  })

  it("notices a trade that came and went between two looks", () => {
    const { did, state } = play(again({ maxEntries: 1 }), [
      {},
      { after: 1, position: lost },
      { after: 60, position: lost },
    ])
    expect(did.map((one) => one.length)).toEqual([1, 0, 0])
    expect(state.entries).toBe(1)
  })

  it("pulls the other quote once both sides have met", () => {
    const rule = ruleWith({
      entry: { kind: "always", side: "both" },
      order: WAIT,
      maxEntries: 5,
      size: { kind: "contracts", contracts: 2 },
    })
    const offer = resting({
      clientId: "run-2",
      book: "ask",
      price: 5_000,
      qty: 200,
    })
    const { did } = play(rule, [
      {},
      { after: 1, position: held(1, 48), orders: [offer] },
      { after: 2, position: { ...lost, realized: 20_000 }, orders: [offer] },
    ])
    // While one side is held, its offer closes the trade. It asks for more than is held.
    expect(did[1]).toMatchObject([{ kind: "cancel", clientId: "run-2" }])
    expect(did[2]).toEqual([])
  })

  it("turns around with its position", () => {
    const rule = ruleWith({ exit: { target: 4 }, maxEntries: 5 })
    const { state, last } = play(rule, [
      {},
      { after: 1, position: held(1) },
      { after: 5, position: held(-1, 50) },
    ])
    expect(state.trade?.side).toBe("no")
    expect(state.entries).toBe(2)
    expect(placed(last)).toMatchObject([{ book: "bid", price: 4_600 }])
  })

  it("can be saved and picked up again at any moment", () => {
    const rule = again({ exit: { ...ruleWith().exit, target: 4, stop: 5 } })
    const looks: Look[] = [
      {},
      { after: 1, position: held(1) },
      { after: 2, position: held(1), bid: 4_400 },
      { after: 3, position: held(1), bid: 4_400 },
      { after: 4, position: lost },
      { after: 40, position: lost },
    ]
    const whole = play(rule, looks)
    let state = NEW_RULE_STATE
    const did = looks.map((look) => {
      const saved = JSON.parse(JSON.stringify(state)) as RuleState
      const one = play(rule, [look], saved)
      state = one.state
      return one.last
    })
    expect(did).toEqual(whole.did)
    expect(did.map((one) => one.length)).toEqual([1, 1, 1, 1, 0, 1])
  })

  it("leaves everything alone once the market is closed", () => {
    const rule = ruleWith({ exit: { stop: 5 } })
    const view = { position: held(1), bid: 100, ask: 200, orders: [resting()] }
    expect(play(rule, [{}, { ...view, ts: CLOSE }]).last).toEqual([])
  })
})

describe("buying in turns", () => {
  /** One look at 14 minutes left, then one a minute until 2 minutes are left. */
  const TURNS = ruleWith({
    every: 60,
    maxEntries: 13,
    filters: { secondsLeft: { min: 120, max: 840 } },
  })
  const count = (did: (readonly Intent[])[]) => did.map((one) => one.length)

  it("buys once in every minute, whatever it holds", () => {
    const looks = Array.from({ length: 900 }, (_, after): Look => {
      const bought = Math.min(13, Math.floor((after + 58) / 60))
      return {
        after,
        position: bought > 0 ? held(bought) : viewWith().position,
      }
    }).slice(0, 838)
    const { did, state } = play(TURNS, looks)
    const when = did.flatMap((one, after) => (one.length > 0 ? [after] : []))
    expect(when).toEqual(Array.from({ length: 13 }, (_, n) => n * 60))
    expect(state).toMatchObject({ entries: 13, sent: 13, trade: null })
  })

  it("buys 120 times in an hour with a turn every 30 seconds, when its owner wants that", () => {
    const often = (maxEntries: number): Rule =>
      ruleWith({
        market: "above",
        every: 30,
        maxEntries,
        filters: { secondsLeft: { min: 0, max: 3_600 } },
      })
    const spec = market({ kind: "above", closeTs: OPEN + 3_600_000 })
    // At every turn, from the open to half a minute before the close.
    const looks = Array.from({ length: 120 }, (_, turn): Look => ({
      after: turn * 30 - (START - OPEN) / 1_000,
      spec,
    }))
    const bought = (most: number) => play(often(most), looks).did.flat().length
    expect(parseRule(often(120)).ok).toBe(true)
    expect(bought(120)).toBe(120)
    expect(bought(100)).toBe(100)
  })

  it("leaves out the turns within the pause after the last order", () => {
    const looks = Array.from({ length: 13 }, (_, n): Look => ({
      after: n * 60 + (n % 3),
    }))
    const turnsWith = (cooldown: number): number[] =>
      play({ ...TURNS, cooldown }, looks).did.flatMap((one, turn) =>
        one.length > 0 ? [turn] : []
      )
    const all = looks.map((_, turn) => turn)
    expect(turnsWith(0)).toEqual(all)
    expect(turnsWith(60)).toEqual(all)
    // A pause that ends between two turns lasts until the next one, also when the look came late.
    expect(turnsWith(90)).toEqual([0, 2, 4, 6, 8, 10, 12])
    expect(turnsWith(120)).toEqual([0, 2, 4, 6, 8, 10, 12])
    expect(turnsWith(300)).toEqual([0, 5, 10])
  })

  it("pauses after an order alone, not after a turn that sent none", () => {
    const rule = {
      ...TURNS,
      cooldown: 180,
      entry: { kind: "edge", minEdge: 1, odds: "model" },
    } as const
    const { did } = play(
      rule,
      [0.5, 0.9, 0.9, 0.9, 0.9].map((model, n) => ({ after: n * 60, model }))
    )
    expect(count(did)).toEqual([0, 1, 0, 0, 1])
  })

  it("buys the other side when that is the cheap one", () => {
    const rule = {
      ...TURNS,
      entry: { kind: "leader", pick: "leader" },
    } as const
    const { did } = play(rule, [
      { bid: 5_800, ask: 6_000 },
      { after: 60, position: held(1, 60), bid: 3_800, ask: 4_000 },
    ])
    expect(placed(did[0] ?? [])).toMatchObject([{ book: "bid", price: 6_000 }])
    // Not limited to closing: more than what is held may be bought.
    expect(placed(did[1] ?? [])).toMatchObject([
      { book: "ask", price: 3_800, qty: 100, reduceOnly: false },
    ])
  })

  it("takes a turn up to five seconds late and leaves it out after that", () => {
    const first = (after: number) => play(TURNS, [{ after }]).last.length
    expect([0, 4.9, 5, 5.1, 30, 59.9, 60].map(first)).toEqual([
      1, 1, 1, 0, 0, 0, 1,
    ])
    // The last turn is the one with two minutes left, also when it is seen a second later.
    expect([721, 780].map(first)).toEqual([1, 0])
    // The one with 15 minutes left does not count, however late it is seen.
    expect(play(TURNS, [{ ts: OPEN + 3_000 }]).last).toEqual([])
  })

  it("decides a turn once", () => {
    const rule = {
      ...TURNS,
      entry: { kind: "edge", minEdge: 1, odds: "model" },
    } as const
    const { did } = play(rule, [
      // Without odds and without a price nothing is decided yet.
      { model: null },
      { after: 1, model: 0.9, bid: null, ask: null },
      { after: 2, model: 0.5 },
      // Now it is, and a better price a second later changes nothing.
      { after: 3, model: 0.9 },
      { after: 60, model: 0.9 },
      { after: 61, model: 0.9 },
    ])
    expect(count(did)).toEqual([0, 0, 0, 0, 1, 0])
  })

  it("does nothing while an order is on its way or nobody can account for one", () => {
    for (const status of ["pending", "unknown"] as const) {
      const orders = [orderWith({ status })]
      const { did } = play(TURNS, [
        {},
        { after: 60, orders },
        { after: 63, orders: [] },
      ])
      expect(count(did)).toEqual([1, 0, 1])
    }
    const { last } = play(TURNS, [{}, { after: 1, orders: [orderWith()] }])
    expect(canceled(last)).toMatchObject([{ clientId: "run-1" }])
  })

  it("does not try again in the same minute when an order did not fill", () => {
    const { did, state } = play(TURNS, [{}, { after: 3 }, { after: 5 }])
    expect(count(did)).toEqual([1, 0, 0])
    expect(state.entries).toBe(1)
  })

  it("stops after its last entry and when the market is closed", () => {
    const { did } = play({ ...TURNS, maxEntries: 2 }, [
      {},
      { after: 60 },
      { after: 120 },
    ])
    expect(count(did)).toEqual([1, 1, 0])
    expect(play(TURNS, [{ ts: CLOSE }]).last).toEqual([])
  })
})

describe("the stop line", () => {
  /** A turn a minute, one purchase a window, and out once the bid for what it holds is at 65 cents or less. */
  const LINE = ruleWith({
    every: 60,
    filters: {
      secondsLeft: { min: 60, max: 840 },
      price: { min: 90, max: 99 },
    },
    exit: { stopLine: 65 },
  })
  const high = { bid: 9_700, ask: 9_800 }
  const sale = (changes = {}) => ({
    kind: "place",
    request: {
      ticker: "TEST-1",
      book: "ask",
      price: 6_000,
      qty: 300,
      tif: "ioc",
      postOnly: false,
      reduceOnly: true,
      expiresTs: null,
      reason: "The stop is reached.",
      ...changes,
    },
  })

  it("is a rule that the schema takes, and one that needs engine 9", () => {
    expect(parseRule(LINE)).toEqual({ ok: true, rule: LINE })
    expect(holdsToResult(LINE)).toBe(false)
    expect(engineNeeded(LINE)).toBe(9)
    expect(engineNeeded(ruleWith({ every: 60 }))).toBe(1)
  })

  it("holds above the line and sells everything at the first look at or below it", () => {
    const position = held(3, 98)
    const { did, state } = play(LINE, [
      { ...high },
      { after: 1, ...high, position },
      { after: 30, bid: 6_600, ask: 7_000, position },
      { after: 31, bid: 6_500, ask: 7_000, position },
    ])
    expect(did.map((one) => one.length)).toEqual([1, 0, 0, 1])
    // 5 cents below the bid, so that it trades although the price is falling.
    expect(did[3]).toEqual([sale()])
    expect(state.trade).toMatchObject({ side: "yes", leaving: "stop" })
  })

  it("asks again a second later for what is left, and no sooner", () => {
    const { did } = play(LINE, [
      { bid: 6_500, ask: 7_000, position: held(3, 98) },
      { after: 0.5, bid: 6_000, ask: 7_000, position: held(1, 98) },
      { after: 1, bid: 5_000, ask: 7_000, position: held(1, 98) },
    ])
    expect(did[1]).toEqual([])
    expect(did[2]).toEqual([sale({ price: 4_500, qty: 100 })])
  })

  it("goes on selling when the price is back above the line, and never buys there again", () => {
    const often = { ...LINE, maxEntries: 14 }
    const { did, state } = play(often, [
      { bid: 6_500, ask: 6_600, position: held(2, 98) },
      { after: 2, ...high, position: held(1, 98) },
      // Flat, at every turn that is left, with a price that the rule buys at.
      ...Array.from({ length: 13 }, (_, n) => ({
        after: 60 * (n + 1),
        ...high,
      })),
    ])
    expect(did[1]).toEqual([sale({ price: 9_200, qty: 100 })])
    expect(did.slice(2).flat()).toEqual([])
    expect(state.entries).toBe(14)
  })

  it("sells what it holds of NO by the bid for NO", () => {
    const position = held(-2, 98)
    const { did } = play(LINE, [
      // NO is bid at 66 cents: above the line.
      { bid: 100, ask: 3_400, position },
      // NO is bid at 65 cents. It is sold down to 60, which is a bid for YES at 40.
      { after: 1, bid: 100, ask: 3_500, position },
    ])
    expect(did[0]).toEqual([])
    expect(did[1]).toEqual([sale({ book: "bid", price: 4_000, qty: 200 })])
  })

  it("pulls the bid of its turn before it sells, and buys nothing of what that bid left", () => {
    const rule: Rule = {
      ...LINE,
      order: { kind: "take", maxSlippage: 0, bidFirst: 5 },
    }
    const waiting = orderWith({ price: 9_700, expiresTs: at(5) })
    const { did, state } = play(rule, [
      { ...high },
      // The bid bought one of two contracts, and then the price fell through the line.
      {
        after: 2,
        bid: 6_000,
        ask: 6_400,
        position: held(1, 97),
        orders: [waiting],
      },
      { after: 6, bid: 6_000, ask: 6_400 },
    ])
    expect(did[1]).toEqual([
      { kind: "cancel", clientId: "run-1", reason: "The stop is reached." },
      sale({ price: 5_500, qty: 100 }),
    ])
    expect(did[2]).toEqual([])
    expect(state.attempt).toBeNull()
  })

  it("remembers that it has to get out while nobody bids", () => {
    const position = held(1, 98)
    const { did } = play(LINE, [
      { bid: 6_500, ask: 6_600, position },
      { after: 1, bid: null, ask: 6_600, position },
      { after: 2, bid: 9_000, ask: 9_100, position },
    ])
    expect(did[1]).toEqual([])
    expect(did[2]).toEqual([sale({ price: 8_500, qty: 100 })])
  })

  it("changes nothing for a rule in turns that has no line", () => {
    const plain = { ...LINE, exit: NO_EXIT }
    const { did, state } = play(plain, [
      { bid: 500, ask: 600, position: held(3, 98) },
      { after: 60, bid: 500, ask: 600, position: held(3, 98) },
    ])
    expect(did.flat()).toEqual([])
    expect(state.trade).toBeNull()
  })

  it("sells at the line for a rule that makes one trade after the other, whatever it paid", () => {
    const rule = ruleWith({
      filters: { price: { min: 70, max: 99 } },
      exit: { stopLine: 65 },
    })
    const position = held(1, 70)
    const { did } = play(rule, [
      { bid: 6_900, ask: 7_000 },
      { after: 1, bid: 6_600, ask: 6_700, position },
      { after: 2, bid: 6_500, ask: 6_600, position },
    ])
    expect(did[1]).toEqual([])
    expect(did[2]).toEqual([sale({ qty: 100 })])
  })

  it("refuses a line that the lowest price it buys at has reached already, and any other way out for a rule in turns", () => {
    const atLine = parseRule({ ...LINE, exit: { ...NO_EXIT, stopLine: 90 } })
    expect(atLine).toMatchObject({
      ok: false,
      problems: [{ field: "exit.stopLine" }],
    })
    const withStop = parseRule({ ...LINE, exit: { ...LINE.exit, stop: 20 } })
    expect(withStop).toMatchObject({
      ok: false,
      problems: [{ field: "every" }],
    })
  })
})

describe("bidding first", () => {
  /** Buys one contract a minute. Each turn waits at the best bid for 5 seconds, then buys what is left at once for up to 10 cents more. */
  const BID_FIRST = ruleWith({
    every: 60,
    maxEntries: 13,
    filters: { secondsLeft: { min: 120, max: 840 } },
    order: { kind: "take", maxSlippage: 10, bidFirst: 5 },
  })
  const count = (did: (readonly Intent[])[]) => did.map((one) => one.length)
  /** The bid of the first turn, as the exchange lists it. */
  const bid = (changes: Partial<Order> = {}): Order =>
    orderWith({ price: 4_800, expiresTs: at(5), ...changes })
  /** The order that buys what the bid left, as the exchange lists it. */
  const rest = (changes: Partial<Order> = {}): Order =>
    orderWith({ clientId: "run-2", price: 6_000, postOnly: false, ...changes })
  const pulled = {
    kind: "cancel",
    clientId: "run-1",
    reason: "The wait at the bid is over.",
  }

  it("bids at the best bid and remembers the order that follows", () => {
    const { last, state } = play(BID_FIRST, [{}])
    expect(last).toEqual([
      {
        kind: "place",
        request: {
          ticker: "TEST-1",
          book: "bid",
          price: 4_800,
          qty: 100,
          tif: "gtc",
          postOnly: true,
          reduceOnly: false,
          expiresTs: at(5),
          reason:
            "The rule always wants this side. It waits at the best bid first.",
        },
      },
    ])
    // Nothing is bought yet, so the turn does not count yet.
    expect(state).toEqual({
      ...NEW_RULE_STATE,
      sent: 1,
      pausedUntil: at(60),
      attempt: {
        side: "yes",
        ts: at(0),
        index: 50_000,
        from: 0,
        goal: 100,
        limit: 6_000,
      },
    })
  })

  it("says both orders when the turn is judged", () => {
    expect(judgeTurn(BID_FIRST, viewWith(), START)).toMatchObject({
      side: "yes",
      why: null,
      request: { price: 4_800, postOnly: true, expiresTs: at(5) },
      then: {
        price: 6_000,
        postOnly: false,
        expiresTs: at(3),
        reason: "The rule always wants this side.",
      },
    })
    // Without the bid there is one order, and it is the one that would follow.
    const order = { kind: "take", maxSlippage: 10 } as const
    const plain = judgeTurn({ ...BID_FIRST, order }, viewWith(), START)
    expect(plain).toMatchObject({ request: { price: 6_000, postOnly: false } })
    expect(plain).not.toHaveProperty("then")
  })

  it("leaves the bid alone for its time, wherever the price goes, and pulls it then", () => {
    const { did } = play(BID_FIRST, [
      {},
      { after: 1, orders: [bid()] },
      { after: 4.9, orders: [bid()], bid: 6_000, ask: 6_200 },
      { after: 5, orders: [bid()] },
      { after: 6, orders: [bid()] },
      { after: 7, orders: [bid()] },
    ])
    expect(count(did)).toEqual([1, 0, 0, 1, 0, 1])
    expect(did[3]).toEqual([pulled])
    // A cancel without an answer is asked again two seconds later, and nothing is bought before it.
    expect(did[5]).toEqual([pulled])
  })

  it("counts the time of the bid from the look that sent it", () => {
    const { did } = play(BID_FIRST, [
      { after: 0.4 },
      { after: 5.3, orders: [bid()] },
      { after: 5.4, orders: [bid()] },
    ])
    expect(placed(did[0] ?? [])).toMatchObject([{ expiresTs: at(6) }])
    expect(count(did)).toEqual([1, 0, 1])
  })

  it("buys what the bid left with the order of the start, whatever the market shows by then", () => {
    const rule = {
      ...BID_FIRST,
      entry: { kind: "edge", minEdge: 1, odds: "model" },
    } as const
    const now: Look[] = [
      { model: 0.9 },
      // The price ran to the limit, and beyond it.
      { model: 0.9, bid: 5_800, ask: 6_000 },
      { model: 0.9, bid: 7_000, ask: 7_200 },
      // The odds say the other side, or nothing at all.
      { model: 0.1 },
      { model: null, bid: null, ask: null },
    ]
    for (const view of now) {
      const { last, state } = play(rule, [
        { model: 0.9 },
        { after: 5, orders: [bid()] },
        { after: 5.5, ...view },
      ])
      expect(last).toEqual([
        {
          kind: "place",
          request: {
            ticker: "TEST-1",
            book: "bid",
            price: 6_000,
            qty: 100,
            tif: "gtc",
            postOnly: false,
            reduceOnly: false,
            expiresTs: at(9),
            reason:
              "The odds beat the price. This is what the bid did not buy.",
          },
        },
      ])
      expect(state).toMatchObject({ entries: 0, sent: 2 })
      // The limit is used up: the order that is out now is the last of this turn.
      expect(state.attempt).toEqual({
        side: "yes",
        ts: at(0),
        index: 50_000,
        from: 0,
        goal: 100,
      })
    }
  })

  it("buys the rest for five seconds after the bid is over, and not later", () => {
    const looksAgain = (after: number) =>
      play(BID_FIRST, [{}, { after: 5, orders: [bid()] }, { after }])
    expect(placed(looksAgain(10).last)).toMatchObject([
      { price: 6_000, qty: 100, postOnly: false },
    ])
    // The limit was for the moment the bid was over. The turn is, too, and it has bought nothing.
    const { last, state } = looksAgain(10.1)
    expect(last).toEqual([])
    expect(state).toMatchObject({
      attempt: null,
      entries: 0,
      sent: 1,
      pausedUntil: at(60),
    })
  })

  it("does not count the time that an order takes to get there as late", () => {
    // By hand the bid is gone 6 seconds after it was over. A replay asks for the rest at that moment.
    const { state } = play(BID_FIRST, [{}])
    const looksAgain = (after: number) =>
      stepRule(BID_FIRST, state, viewWith({ ts: at(after) }), undefined, 6_000)
    expect(placed(looksAgain(16).intents)).toMatchObject([{ price: 6_000 }])
    expect(looksAgain(16.1)).toMatchObject({
      intents: [],
      state: { attempt: null, entries: 0 },
    })
  })

  it("buys nothing more when nobody looked until long after the bid", () => {
    const { did, state } = play(BID_FIRST, [{}, { after: 35 }, { after: 36 }])
    expect(count(did)).toEqual([1, 0, 0])
    expect(state).toMatchObject({ attempt: null, entries: 0 })
  })

  it("counts a turn whose bid bought a part when it is too late for the rest", () => {
    const rule = {
      ...BID_FIRST,
      size: { kind: "contracts", contracts: 5 },
    } as const
    const { last, state } = play(rule, [
      {},
      { after: 35, position: held(2, 48) },
    ])
    expect(last).toEqual([])
    expect(state).toMatchObject({ attempt: null, entries: 1 })
  })

  it("buys only what the bid did not", () => {
    const rule = {
      ...BID_FIRST,
      size: { kind: "contracts", contracts: 5 },
    } as const
    const part = bid({ qty: 500, filledQty: 200 })
    const { did } = play(rule, [
      {},
      { after: 2, orders: [part], position: held(2, 48) },
      { after: 5, orders: [part], position: held(2, 48) },
      { after: 6, position: held(2, 48) },
    ])
    expect(count(did)).toEqual([1, 0, 1, 1])
    expect(placed(did[3] ?? [])).toMatchObject([
      { book: "bid", price: 6_000, qty: 300, postOnly: false },
    ])
  })

  it("bids for a part of a contract, and buys what the bid left of it to the hundredth", () => {
    const rule = {
      ...BID_FIRST,
      size: { kind: "dollars", dollars: 0.09 },
    } as const
    const owns = (qty: number) => ({
      ...held(1, 48),
      qty,
      cost: qty * 4_800,
    })
    const part = bid({ qty: 17, filledQty: 6 })
    const { did, state } = play(rule, [
      {},
      { after: 5, orders: [part], position: owns(6) },
      { after: 6, position: owns(6) },
      { after: 7, position: owns(17) },
    ])
    expect(count(did)).toEqual([1, 1, 1, 0])
    // 9 cents pay for 0.17 of a contract at 51.75¢.
    expect(placed(did[0] ?? [])).toMatchObject([
      { price: 4_800, qty: 17, postOnly: true },
    ])
    expect(placed(did[2] ?? [])).toMatchObject([
      { price: 6_000, qty: 11, postOnly: false },
    ])
    expect(state).toMatchObject({ entries: 1, attempt: null })
    // One hundredth that is left is bought too.
    const almost = play(rule, [
      {},
      { after: 5, orders: [bid({ qty: 17, filledQty: 16 })] },
      { after: 6, position: owns(16) },
    ])
    expect(placed(almost.last)).toMatchObject([{ qty: 1, postOnly: false }])
  })

  it("bids for NO at the best bid for NO, and buys the rest of it on that side", () => {
    const rule = {
      ...BID_FIRST,
      entry: { kind: "always", side: "no" },
      size: { kind: "contracts", contracts: 5 },
    } as const
    const part = bid({ book: "ask", price: 5_000, qty: 500, filledQty: 200 })
    const { did, state } = play(rule, [
      {},
      { after: 5, orders: [part], position: held(-2, 50) },
      { after: 6, position: held(-2, 50) },
    ])
    // NO is bid at 50 cents and offered at 52. Both orders are offers of YES.
    expect(placed(did[0] ?? [])).toMatchObject([
      { book: "ask", price: 5_000, qty: 500, postOnly: true },
    ])
    // Up to 62 cents for NO is YES down to 38.
    expect(placed(did[2] ?? [])).toMatchObject([
      { book: "ask", price: 3_800, qty: 300, postOnly: false },
    ])
    expect(state.attempt).toMatchObject({ side: "no", from: 0, goal: -500 })
  })

  it("adds to what the market holds already", () => {
    const { did, state } = play(BID_FIRST, [
      { position: held(3) },
      { after: 5, orders: [bid()], position: held(3) },
      { after: 6, position: held(3) },
      { after: 7, position: held(4) },
    ])
    expect(count(did)).toEqual([1, 1, 1, 0])
    expect(placed(did[2] ?? [])).toMatchObject([{ qty: 100 }])
    expect(state).toMatchObject({ entries: 1, attempt: null })
  })

  it("is over once the bid has bought everything", () => {
    const { did, state } = play(BID_FIRST, [
      {},
      { after: 3, position: held(1, 48) },
      { after: 4, position: held(1, 48) },
    ])
    expect(count(did)).toEqual([1, 0, 0])
    expect(state).toMatchObject({
      entries: 1,
      sent: 1,
      attempt: null,
      pausedUntil: at(60),
    })
  })

  it("counts a turn once it has bought something, and pauses only after that", () => {
    const rule = { ...BID_FIRST, cooldown: 180 }
    const start: Look[] = [{}, { after: 5, orders: [bid()] }, { after: 6 }]
    // The second order fills: the turn counts, and the pause of three minutes begins.
    const bought = { position: held(1) }
    const filled = play(rule, [
      ...start,
      { after: 7, ...bought },
      { after: 60, ...bought },
      { after: 120, ...bought },
      { after: 180, ...bought },
    ])
    expect(count(filled.did)).toEqual([1, 1, 1, 0, 0, 0, 1])
    expect(filled.state).toMatchObject({ entries: 1, sent: 3 })
    // It does not: it is pulled, the turn does not count, and the next turn buys again.
    const missed = play(rule, [
      ...start,
      { after: 7, orders: [rest()] },
      { after: 8 },
      { after: 60 },
    ])
    expect(count(missed.did)).toEqual([1, 1, 1, 1, 0, 1])
    expect(missed.did[3]).toEqual([
      {
        kind: "cancel",
        clientId: "run-2",
        reason: "It did not trade at once.",
      },
    ])
    expect(missed.state).toMatchObject({
      entries: 0,
      sent: 3,
      attempt: { ts: at(60), limit: 6_000 },
    })
  })

  it("stops after its last entry, counted by what was bought", () => {
    const rule = { ...BID_FIRST, maxEntries: 1 }
    const missed = play(rule, [{}, { after: 60 }, { after: 120 }])
    expect(count(missed.did)).toEqual([1, 1, 1])
    const bought = play(rule, [
      {},
      { after: 3, position: held(1, 48) },
      { after: 60, position: held(1, 48) },
    ])
    expect(count(bought.did)).toEqual([1, 0, 0])
  })

  it("buys at once when nobody bids for that side", () => {
    const rule = ruleWith({
      ...BID_FIRST,
      filters: { ...BID_FIRST.filters, maxSpread: 100 },
    })
    const { did, state } = play(rule, [
      { bid: null },
      { after: 1, bid: null, orders: [rest({ clientId: "run-1" })] },
      { after: 2, bid: null, position: held(1) },
    ])
    expect(placed(did[0] ?? [])).toMatchObject([
      {
        price: 6_000,
        postOnly: false,
        expiresTs: at(3),
        reason: "The rule always wants this side.",
      },
    ])
    // It is the only order of the turn, so it is pulled like any order that did not trade at once.
    expect(did[1]).toMatchObject([{ reason: "It did not trade at once." }])
    expect(state).toMatchObject({ entries: 1, sent: 1, attempt: null })
  })

  it("gives the turn up when it is too late for another order", () => {
    // A bid for most of the turn.
    const order = { kind: "take", maxSlippage: 10, bidFirst: 52 } as const
    const answer = (after: number) =>
      play({ ...BID_FIRST, order }, [
        {},
        { after: 52, orders: [bid()] },
        { after },
      ])
    // Five seconds before the next turn is the last moment.
    expect(placed(answer(55).last)).toMatchObject([{ expiresTs: at(58) }])
    const late = answer(55.1)
    expect(late.last).toEqual([])
    expect(late.state).toMatchObject({
      entries: 0,
      attempt: null,
      pausedUntil: at(60),
    })
  })

  it("ends one turn and decides the next in the same look", () => {
    const { last, state } = play(BID_FIRST, [
      {},
      { after: 5, orders: [bid()] },
      { after: 60, bid: 5_000, ask: 5_200 },
    ])
    expect(placed(last)).toMatchObject([
      { price: 5_000, postOnly: true, expiresTs: at(65) },
    ])
    expect(state).toMatchObject({
      entries: 0,
      sent: 2,
      pausedUntil: at(120),
      attempt: { ts: at(60), from: 0, goal: 100, limit: 6_200 },
    })
  })

  it("waits while an order is on its way or nobody can account for it", () => {
    for (const status of ["pending", "unknown"] as const) {
      const { did } = play(BID_FIRST, [
        {},
        { after: 5, orders: [bid({ status })] },
        { after: 8, orders: [bid({ status })] },
        { after: 9 },
        { after: 10, orders: [rest({ status })] },
        { after: 40, orders: [rest({ status })] },
      ])
      expect(count(did)).toEqual([1, 0, 0, 1, 0, 0])
    }
  })

  it("keeps the limit of the start, also when that is the edge", () => {
    const entry = { kind: "edge", minEdge: 1, odds: "model" } as const
    const order = { kind: "take", maxSlippage: 0, upTo: "edge" } as const
    const first = { ...BID_FIRST, entry, order: { ...order, bidFirst: 5 } }
    const { last } = play(first, [
      { model: 0.56 },
      { after: 5, orders: [bid()] },
      { after: 6, model: 0.5 },
    ])
    // Worth 56 cents at the start: 53 cents still left a cent after the fee.
    expect(placed(last)).toMatchObject([{ price: 5_300, qty: 100 }])
  })

  it("can be saved and picked up again at any moment", () => {
    const looks: Look[] = [
      {},
      { after: 2, orders: [bid()] },
      { after: 5, orders: [bid()] },
      { after: 6 },
      { after: 7, position: held(1) },
      { after: 60, position: held(1) },
    ]
    const whole = play(BID_FIRST, looks)
    let state = NEW_RULE_STATE
    const did = looks.map((look) => {
      const saved = JSON.parse(JSON.stringify(state)) as RuleState
      const one = play(BID_FIRST, [look], saved)
      state = one.state
      return one.last
    })
    expect(did).toEqual(whole.did)
    expect(count(did)).toEqual([1, 0, 1, 1, 0, 1])
    expect(state).toEqual(whole.state)
  })

  it("does not bid twice for a turn when the clock goes back over its start, and buys what the bid left", () => {
    const bidding = play(BID_FIRST, [{ after: 61 }]).state
    const start = withoutFuture(BID_FIRST, bidding, viewWith({ ts: at(57) }))
    const waits = { orders: [bid({ expiresTs: at(67) })] }
    const { did } = play(
      BID_FIRST,
      [
        { after: 57, ...waits },
        { after: 62, ...waits },
        { after: 66, ...waits },
        { after: 67 },
        { after: 68, position: held(1) },
        { after: 100, position: held(1) },
        { after: 120, position: held(1) },
      ],
      start
    )
    expect(count(did)).toEqual([0, 0, 1, 1, 0, 0, 1])
  })

  it("leaves everything alone once the market is closed", () => {
    const { last } = play(BID_FIRST, [{}, { ts: CLOSE, orders: [bid()] }])
    expect(last).toEqual([])
  })
})

describe("a clock that ran ahead and was put right", () => {
  const TURNS = ruleWith({
    every: 60,
    maxEntries: 13,
    filters: { secondsLeft: { min: 120, max: 840 } },
  })
  /** Ten minutes. Everything the rule did is dated by a clock that was so far ahead. */
  const AHEAD = 600
  const view = (after: number) => viewWith({ ts: at(after) })

  it.each([
    [0, [60, 120, 180, 240]],
    [60, [60, 120, 180, 240]],
    [150, [180]],
  ])(
    "does not keep a rule that buys in turns from its next one after a pause of %i seconds",
    (cooldown, turns) => {
      const rule = { ...TURNS, cooldown }
      const ahead = play(rule, [{ after: AHEAD + 1 }]).state
      expect(ahead).toMatchObject({ entries: 1 })
      const start = withoutFuture(rule, ahead, view(2))
      const looks = Array.from({ length: 298 }, (_, n) => ({ after: n + 2 }))
      const { did } = play(rule, looks, start)
      const when = did.flatMap((one, n) => (one.length > 0 ? [n + 2] : []))
      // The turn that was under way is the one it bought in.
      expect(when).toEqual(turns)
      // Left as it was, it would have bought nothing in these five minutes.
      expect(play(rule, looks, ahead).did.flat()).toEqual([])
    }
  )

  it.each([3, 5, 20, 59])(
    "does not buy a turn twice when the clock goes back over its start by %i seconds right after it",
    (back) => {
      for (const cooldown of [0, 150]) {
        const rule = { ...TURNS, cooldown }
        const bought = play(rule, [{ after: 61 }]).state
        expect(bought).toMatchObject({ entries: 1 })
        const from = 62 - back
        const start = withoutFuture(rule, bought, view(from))
        const looks = Array.from({ length: 300 - from }, (_, n) => ({
          after: n + from,
        }))
        const { did } = play(rule, looks, start)
        const when = did.flatMap((one, n) => (one.length > 0 ? [n + from] : []))
        expect(when).toEqual(cooldown === 0 ? [120, 180, 240] : [240])
      }
    }
  )

  it("lets the pause after a trade begin now, and not when the old time comes round again", () => {
    const rule = ruleWith({ maxEntries: 5, cooldown: 30 })
    const sold = play(rule, [
      { after: AHEAD, position: held(1) },
      { after: AHEAD + 5, position: { ...held(1), qty: 0, realized: 100 } },
    ]).state
    const state = withoutFuture(rule, sold, view(0))
    expect(state.pausedUntil).toBe(at(30))
  })

  it("counts the holding time from now", () => {
    const rule = ruleWith({ exit: { after: 20 } })
    const holding = play(rule, [{ after: AHEAD, position: held(1) }]).state
    const start = withoutFuture(rule, holding, view(0))
    const looks = [19, 20].map((after) => ({ after, position: held(1) }))
    expect(play(rule, looks, start).did.map((one) => one.length)).toEqual([
      0, 1,
    ])
  })

  it("asks again for a cancel that was asked for then", () => {
    const state = {
      ...NEW_RULE_STATE,
      attempt: { side: "yes", ts: at(AHEAD), index: 50_000 } as const,
      canceled: { "c-1": at(AHEAD) },
    }
    expect(withoutFuture(WAITING, state, view(0))).toMatchObject({
      attempt: { ts: at(0) },
      canceled: { "c-1": at(0) },
    })
  })

  it("leaves a state alone that has no such time, right after every kind of step too", () => {
    const states: [Rule, RuleState, number][] = [
      [TURNS, NEW_RULE_STATE, 0],
      ...[0, 3, 59, 61, 700].map((after): [Rule, RuleState, number] => [
        TURNS,
        play(TURNS, [{ after }]).state,
        after,
      ]),
      ...[0, 30].flatMap((cooldown): [Rule, RuleState, number][] => {
        const rule = ruleWith({ cooldown, maxEntries: 3 })
        const looks = [{}, { after: 1, position: held(1) }, { after: 4 }]
        return looks.map((_, n) => [
          rule,
          play(rule, looks.slice(0, n + 1)).state,
          looks[n]?.after ?? 0,
        ])
      }),
    ]
    for (const [rule, state, after] of states)
      expect(withoutFuture(rule, state, view(after))).toBe(state)
  })
})
