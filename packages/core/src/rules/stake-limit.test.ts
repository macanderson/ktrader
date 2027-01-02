/**
 * How far a Kelly stake by a model goes: no contract at a price much dearer than the one it was
 * sized at, no smallest trade on top of a stake that is reached, and no buy shown without its odds.
 */
import { describe, expect, it } from "vitest"

import type { MarketView } from "../engine"
import type { Book } from "../market"
import { askedTrade, DEFAULT_MONEY, moneySizer, stakeBeside } from "../money"
import type { BotMoney } from "../money"
import type { Rule } from "../rule"
import { NEW_RULE_STATE, stepRule } from "../sim/rule-engine"
import type { RuleState } from "../sim/rule-engine"
import { orderWith, ruleWith, viewWith } from "../sim/testing"
import { readingNow } from "../sim/turn-reading"
import { noTradeWords, turnWords } from "../sim/turn-words"
import { judgeTurn } from "../sim/rule-engine"
import { CONTRACT, DOLLAR, PRICE_ONE } from "../units"
import { entryCost, inWholeContracts, stakeLimit } from "./signal"
import type { EntrySizer } from "./signal"
import { withinBook } from "./within-book"

const HASH = "3f2a9c1b".repeat(8)
const by = (odds: number, modelVersion = HASH) => ({ modelVersion, odds })

const leader = ruleWith({
  entry: { kind: "leader", pick: "leader" },
  stakeModelVersion: HASH,
})
/** The same whose own size is a Kelly stake, as a page reads it. */
const kelly: Rule = {
  ...leader,
  size: { kind: "kelly", fraction: 0.5, bankroll: 100, cap: null },
}
/** YES at 60 to 62 cents. */
const seen = (changes: Partial<MarketView> = {}): MarketView =>
  viewWith({ bid: 6_000, ask: 6_200, model: 0.99, blended: 0.99, ...changes })

const money = (minTrade = 0): BotMoney => ({
  ...DEFAULT_MONEY,
  sizing: { kind: "kelly", fraction: 0.5 },
  minTrade,
})
const WORTH = 100 * DOLLAR
const byKelly = moneySizer(money(), WORTH)
const fixed: EntrySizer = () => 300

const placed = (
  rule: Rule,
  view: MarketView,
  sizeOf = byKelly,
  state: RuleState = NEW_RULE_STATE
) => {
  const step = stepRule(rule, state, view, sizeOf)
  const [order] = step.intents.flatMap((intent) =>
    intent.kind === "place" ? [intent.request] : []
  )
  return { step, order }
}

describe("no contract at a price much dearer than the one a stake was sized at", () => {
  const slip = {
    ...leader,
    order: { kind: "take", maxSlippage: 5 },
  } as const

  it("caps the limit of an order that buys at once, on both sides", () => {
    const view = seen({ stakeOdds: by(0.645) })
    expect(placed(slip, view).order?.price).toBe(6_200)
    expect(stakeLimit(slip, "yes", 6_200, view)).toBe(6_200)
    // A fixed stake does not ask the model.
    expect(placed(slip, view, fixed).order?.price).toBe(6_700)
    const no = { ...slip, entry: { kind: "always", side: "no" } } as const
    // NO costs 40 cents, and the model gives it 42.4%: on the YES scale the limit stays 60.
    expect(placed(no, seen({ stakeOdds: by(0.576) })).order?.price).toBe(6_000)
  })

  it("pays up to where the share per cost is 0.8 of that at the offer", () => {
    // The model gives 80%: an edge far above 66 cents, and 0.8 of the share per cost up to 66.
    expect(placed(slip, seen({ stakeOdds: by(0.8) })).order?.price).toBe(6_600)
    // A small edge at 62 cents leaves no dearer price at all.
    expect(placed(slip, seen({ stakeOdds: by(0.66) })).order?.price).toBe(6_200)
    const no = { ...slip, entry: { kind: "always", side: "no" } } as const
    const cheap = seen({ bid: 3_800, ask: 4_000, stakeOdds: by(0.3) })
    expect(placed(no, cheap).order?.price).toBe(3_700)
    // Tenths of a cent above 90 cents, on both sides.
    const filters = { ...slip.filters, price: { min: 5, max: 98 } }
    const high = seen({ bid: 9_100, ask: 9_200, stakeOdds: by(0.96) })
    expect(placed({ ...slip, filters }, high).order?.price).toBe(9_310)
    const low = seen({ bid: 800, ask: 900, stakeOdds: by(0.04) })
    expect(placed({ ...no, filters }, low).order?.price).toBe(690)
    // Without a share at the price it is sized at there is no limit to go by.
    const none = seen({ stakeOdds: by(0.63) })
    expect(stakeLimit(slip, "yes", 6_200, none)).toBeNull()
  })

  it.each([
    // Of the price alone the cap would be a tenth of a cent lower: the fee grows slower than it.
    [200, 0.95, 250],
    [400, 0.36, 490],
    [400, 0.95, 500],
  ])(
    "goes by the cost of a contract with its fee: offer %i, odds %f",
    (ask, odds, most) => {
      const filters = { ...slip.filters, price: { min: 1, max: 99 } }
      const view = seen({ bid: ask - 100, ask, stakeOdds: by(odds) })
      expect(stakeLimit({ ...slip, filters }, "yes", ask, view)).toBe(most)
    }
  )

  it("never makes an order that loses growth when all of it is paid at its limit", () => {
    const filters = { price: { min: 1, max: 99 } }
    const orders = [
      { kind: "take", maxSlippage: 10 },
      { kind: "take", maxSlippage: 99 },
    ] as const
    let checked = 0
    let worst = Infinity
    for (const side of ["yes", "no"] as const)
      for (const order of orders)
        for (const fraction of [0.25, 0.5, 0.8])
          for (let offer = 2; offer <= 90; offer += 4)
            for (let odds = offer + 2; odds <= 98; odds += 3) {
              const entry = { kind: "always", side } as const
              const rule = ruleWith({
                ...{ entry, order, filters },
                stakeModelVersion: HASH,
              })
              const yes = (own: number) => (side === "yes" ? own : 100 - own)
              const view = viewWith({
                bid: 100 * (side === "yes" ? offer - 1 : 100 - offer),
                ask: 100 * (side === "yes" ? offer : 101 - offer),
                stakeOdds: by(yes(odds) / 100),
              })
              const sizing = { kind: "kelly", fraction } as const
              const sizer = moneySizer({ ...money(), sizing }, WORTH)
              const sent = placed(rule, view, sizer).order
              if (!sent) continue
              const limit = side === "yes" ? sent.price : PRICE_ONE - sent.price
              const qty = sent.qty / CONTRACT
              const paid = (qty * entryCost(rule, limit, view)) / PRICE_ONE
              const worth = WORTH / DOLLAR
              const p = odds / 100
              const growth =
                p * Math.log(1 + (qty - paid) / worth) +
                (1 - p) * Math.log(1 - paid / worth)
              worst = Math.min(worst, growth)
              checked++
            }
    expect(checked).toBeGreaterThan(4_000)
    expect(worst).toBeGreaterThanOrEqual(0)
  })

  it("caps an order up to the edge of the entry, and what it counts in the book", () => {
    const up = ruleWith({
      entry: { kind: "edge", minEdge: 1, odds: "model" },
      order: { kind: "take", maxSlippage: 0, upTo: "edge" },
      stakeModelVersion: HASH,
    })
    const view = seen({ model: 0.9, blended: 0.9, stakeOdds: by(0.66) })
    const book: Book = {
      ticker: "TEST-1",
      ts: 0,
      bids: [],
      asks: [
        { price: 6_200, qty: 100 },
        { price: 8_700, qty: 100_000 },
      ],
    }
    for (const sizeOf of [
      withinBook(byKelly, book),
      inWholeContracts(withinBook(byKelly, book)),
    ]) {
      const { order } = placed(up, view, sizeOf)
      expect(order?.qty).toBe(100)
      expect(order?.price).toBe(stakeLimit(up, "yes", 6_200, view))
      expect(order?.price).toBeLessThan(6_600)
    }
    // With a fixed stake the edge of the entry is still the measure.
    expect(placed(up, view, fixed).order?.price).toBeGreaterThan(8_000)
  })

  const first = {
    ...leader,
    order: { kind: "take", maxSlippage: 5, bidFirst: 5 },
    every: 60,
    maxEntries: 5,
  } as const
  const start = seen({ stakeOdds: by(0.9) })
  /** The look after the bid is over, with nothing of it listed. */
  const later = (stakeOdds: MarketView["stakeOdds"], sizeOf = byKelly) =>
    placed(
      first,
      seen({ ts: start.ts + 6_000, stakeOdds }),
      sizeOf,
      placed(first, start, sizeOf).step.state
    )

  it("asks the model again for what the bid of a turn left", () => {
    expect(later(by(0.9)).order?.price).toBe(6_700)
    expect(later(by(0.645)).order?.price).toBe(6_200)
    const blind = later(null)
    expect(blind.order).toBeUndefined()
    expect(blind.step.state.attempt?.limit).toBe(6_700)
    // No price has an edge by the model any more.
    expect(later(by(0)).order).toBeUndefined()
    expect(later(by(0)).step.state.attempt).toBeNull()
    expect(later(null, fixed).order?.price).toBe(6_700)
  })

  it("asks it for the size of what the bid left too, and ends the turn without an edge at the offer", () => {
    const bid = placed(first, start).order?.qty ?? 0
    const fresh = byKelly(first, "yes", 6_200, seen({ stakeOdds: by(0.645) }))
    expect(later(by(0.9)).order?.qty).toBe(bid)
    expect(later(by(0.645)).order?.qty).toBe(fresh)
    expect(fresh).toBeLessThan(bid / 10)
    // An edge at 61 cents and none at the 62 on offer: an order there would rest below it.
    const below = later(by(0.63))
    expect(below.order).toBeUndefined()
    expect(below.step.state.attempt).toBeNull()
    // Nor below the lowest price of the rule.
    const filtered = {
      ...first,
      filters: { ...first.filters, price: { min: 64, max: 95 } },
    }
    const turn = seen({ bid: 6_600, ask: 6_800, stakeOdds: by(0.9) })
    const after = seen({
      ts: turn.ts + 6_000,
      bid: 6_000,
      stakeOdds: by(0.645),
    })
    const started = placed(filtered, turn).step.state
    expect(placed(filtered, after, byKelly, started).order).toBeUndefined()
  })

  it("measures the limit of what the bid left from the offer of that look", () => {
    const moved = (ask: number) =>
      placed(
        first,
        seen({
          ts: start.ts + 6_000,
          bid: ask - 200,
          ask,
          stakeOdds: by(0.66),
        }),
        byKelly,
        placed(first, start).step.state
      ).order?.price
    // Sized at 58 cents now: 59, not the 62 of the offer that the turn saw.
    expect(moved(5_800)).toBe(5_900)
    // An offer above what the model still pays buys nothing.
    expect(moved(6_600)).toBeUndefined()
  })

  it("buys nothing above the price filter, and keeps the model's mark on the rest", () => {
    const filters = { ...first.filters, price: { min: 5, max: 64 } }
    const narrow = { ...first, filters }
    const turn = placed(narrow, start).step.state
    const rest = (ask: number) => {
      const after = { ts: start.ts + 6_000, bid: ask - 200, ask }
      const view = seen({ ...after, stakeOdds: by(0.9) })
      return placed(narrow, view, byKelly, turn)
    }
    expect(rest(6_600).order).toBeUndefined()
    expect(rest(6_200).step.state.attempt).toMatchObject({ byModel: true })
  })

  const NO = { ...first, entry: { kind: "always", side: "no" } } as const

  it("caps what the bid left of NO on the side of NO", () => {
    // NO costs 40 cents. Its first limit is 45.
    const turn = placed(NO, seen({ stakeOdds: by(0.1) }))
    const rest = (yes: number) =>
      placed(
        NO,
        seen({ ts: start.ts + 6_000, stakeOdds: by(yes) }),
        byKelly,
        turn.step.state
      ).order
    expect(rest(0.1)).toMatchObject({ book: "ask", price: 5_500 })
    // The model gives NO 45%: a small edge at 40 cents, and no dearer price.
    expect(rest(0.55)).toMatchObject({ book: "ask", price: 6_000 })
    expect(rest(0.55)?.qty).toBeLessThan(rest(0.1)?.qty ?? 0)
  })

  const NO_EDGE = /less than half of the edge at its price now/

  it("takes back a bid of a turn that the model has no edge for now", () => {
    const { order, step } = placed(first, start)
    const bid = orderWith({ price: order?.price, createdTs: start.ts })
    const look = (stakeOdds: MarketView["stakeOdds"]) =>
      stepRule(
        first,
        step.state,
        seen({ ts: start.ts + 1_000, stakeOdds, orders: [bid] }),
        byKelly
      )
    expect(look(by(0.5)).intents).toMatchObject([
      { kind: "cancel", reason: expect.stringMatching(NO_EDGE) as string },
    ])
    expect(look(by(0.5)).state.attempt?.limit).toBe(6_700)
    expect(look(by(0.9)).intents).toEqual([])
    expect(look(null).intents).toEqual([])
  })

  it("takes back an order once half of the share that sized it is gone", () => {
    const waits = {
      ...leader,
      order: { kind: "wait", offset: 0, cancelAfter: 60, cancelOnMove: null },
    } as const
    const { step, order } = placed(waits, start)
    expect(step.state.attempt?.sizedOdds).toBe(0.9)
    const bid = orderWith({ price: order?.price, createdTs: start.ts })
    const kinds = (odds: number, state = step.state) =>
      stepRule(
        waits,
        state,
        seen({ ts: start.ts + 1_000, stakeOdds: by(odds), orders: [bid] }),
        byKelly
      ).intents.map(({ kind }) => kind)
    // At the bid of 60 cents the share is 0.74 at 90%, and half of that at 76%.
    expect(kinds(0.76)).toEqual([])
    expect(kinds(0.74)).toEqual(["cancel"])
    // A state that an older bot saved does not say: it goes once no share is left.
    const attempt = { ...step.state.attempt!, sizedOdds: undefined }
    const old = { ...step.state, attempt }
    expect(kinds(0.74, old)).toEqual([])
    expect(kinds(0.6, old)).toEqual(["cancel"])
  })

  it("takes back a waiting order the same way", () => {
    const waits = {
      ...leader,
      order: { kind: "wait", offset: 0, cancelAfter: 60, cancelOnMove: null },
    } as const
    const run = (sizeOf: EntrySizer, stakeOdds: MarketView["stakeOdds"]) => {
      const { step, order } = placed(waits, start, sizeOf)
      const bid = orderWith({ price: order?.price, createdTs: start.ts })
      const view = seen({ ts: start.ts + 1_000, stakeOdds, orders: [bid] })
      return stepRule(waits, step.state, view, sizeOf).intents.map(
        ({ kind }) => kind
      )
    }
    expect(run(byKelly, by(0.5))).toEqual(["cancel"])
    expect(run(byKelly, by(0.9))).toEqual([])
    expect(run(byKelly, null)).toEqual([])
    expect(run(fixed, by(0.5))).toEqual([])
  })

  it("keeps a waiting order on NO while the model has an edge on NO", () => {
    const waits = {
      ...NO,
      every: undefined,
      order: { kind: "wait", offset: 0, cancelAfter: 60, cancelOnMove: null },
    } as const
    const { step, order } = placed(waits, seen({ stakeOdds: by(0.1) }))
    const bid = orderWith({
      book: "ask",
      price: order?.price,
      createdTs: start.ts,
    })
    const kinds = (yes: number) =>
      stepRule(
        waits,
        step.state,
        seen({ ts: start.ts + 1_000, stakeOdds: by(yes), orders: [bid] }),
        byKelly
      ).intents.map(({ kind }) => kind)
    expect(kinds(0.1)).toEqual([])
    expect(kinds(0.7)).toEqual(["cancel"])
  })

  it("counts no odds of another model", () => {
    const other = seen({ stakeOdds: by(0.9, "0".repeat(64)) })
    expect(placed(leader, other).order).toBeUndefined()
    expect(stakeLimit(leader, "yes", 6_200, other)).toBeNull()
  })
})

describe("a largest trade on a stake by a model", () => {
  it("counts a contract at the limit that the order has, which the model caps", () => {
    const up = ruleWith({
      entry: { kind: "edge", minEdge: 1, odds: "model" },
      order: { kind: "take", maxSlippage: 0, upTo: "edge" },
      stakeModelVersion: HASH,
    })
    const view = seen({ model: 0.9, blended: 0.9, stakeOdds: by(0.66) })
    const most = { ...money(), maxTrade: 5 * DOLLAR }
    const { order } = placed(up, view, moneySizer(most, 10 * WORTH))
    expect(order?.price).toBe(6_200)
    // $5 at 62 cents and their fee.
    expect(order?.qty).toBe(785)
    // A fixed stake goes up to the entry's edge, and counts that.
    const plain = { ...most, sizing: { kind: "dollars", dollars: 50 * DOLLAR } }
    const fixedStake = placed(up, view, moneySizer(plain as BotMoney, WORTH))
    expect(fixedStake.order?.price).toBeGreaterThan(8_000)
    expect(fixedStake.order?.qty).toBeLessThan(600)
  })
})

describe("why the stake is nothing", () => {
  /** 20 contracts at 62 cents: more than half Kelly of $100 at 70%. */
  const held = { ...viewWith().position, qty: 2_000, cost: 12_400_000 }
  const words = (view: MarketView, sizeOf: EntrySizer) =>
    turnWords(leader, view, view.ts, judgeTurn(leader, view, view.ts, sizeOf))

  it("is no lack of edge while the model has one at the price", () => {
    const full = seen({ stakeOdds: by(0.7), position: held })
    expect(words(full, byKelly)).toContain("the whole stake is already bought")
    const whole = inWholeContracts(moneySizer(money(), 20 * DOLLAR))
    expect(words(seen({ stakeOdds: by(0.65) }), whole)).toContain("too small")
    expect(words(seen({ stakeOdds: by(0.5) }), whole)).toContain(
      "sees no edge at this price"
    )
  })

  it("stays nothing under a smallest trade once the stake is reached", () => {
    const least = money(2 * DOLLAR)
    const view = seen({ stakeOdds: by(0.7), position: held })
    const ask = [leader, "yes", 6_200, view] as const
    const beside = { held: 12_400_000, own: 12_400_000 }
    // The bot, and the account of a test, which has a sizer of its own.
    expect(moneySizer(least, WORTH)(...ask)).toBe(0)
    expect(stakeBeside(least, WORTH, askedTrade("kelly", ...ask), beside)).toBe(
      0
    )
    // Others of a set hold the whole stake.
    const shared = { held: { yes: 12_400_000, no: null } }
    expect(
      moneySizer(
        least,
        WORTH,
        shared
      )(...([leader, "yes", 6_200, seen({ stakeOdds: by(0.7) })] as const))
    ).toBe(0)
    // Without the field it is as it was: the smallest trade, on top.
    const plain = { ...leader, stakeModelVersion: undefined }
    const engine = seen({ model: 0.7, blended: 0.7, position: held })
    expect(
      moneySizer(least, WORTH)(plain, "yes", 6_200, engine)
    ).toBeGreaterThan(0)
    const noEdge = [leader, "yes", 6_200, seen({ stakeOdds: by(0.3) })] as const
    expect(
      stakeBeside(least, WORTH, askedTrade("kelly", ...noEdge), {
        held: null,
        own: null,
      })
    ).toBe(0)
  })
})

describe("a page without the odds of the stake's model", () => {
  it("shows no buy, and says why", () => {
    for (const view of [seen(), seen({ stakeOdds: by(0.9, "0".repeat(64)) })]) {
      const reading = readingNow(kelly, view)
      expect(reading).toMatchObject({ why: "size", stake: "no odds" })
      expect(noTradeWords(reading)).toBe(
        "the model that sets the stake has no odds"
      )
    }
    expect(readingNow(kelly, seen({ stakeOdds: by(0.9) })).why).toBeNull()
  })

  it("says so too where the model has no edge at the price", () => {
    const reading = readingNow(kelly, seen({ stakeOdds: by(0.3) }))
    expect(reading).toMatchObject({ why: "size", stake: "no edge" })
    expect(noTradeWords(reading)).toContain("sees no edge at this price")
  })

  it("shows the buy of a fixed stake, which does not ask the model", () => {
    for (const view of [seen(), seen({ stakeOdds: by(0.3) })])
      expect(readingNow(leader, view).why).toBeNull()
  })
})
