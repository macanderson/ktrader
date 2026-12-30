/**
 * One bot trades several strategies, and two of them buy the same side of one
 * market. One result then pays or takes what both bought. A Kelly stake is what
 * one result may cost, so together they get no more than one whole stake.
 *
 * The numbers are made up: the account is worth $1,000, YES at 50 cents costs
 * 51.75 cents with its fee, and the rule puts it at 60%. Half of the Kelly stake
 * is then $85.49, and that buys 165.20 contracts.
 */
import { describe, expect, it } from "vitest"

import {
  atStake,
  type BotMoney,
  DEFAULT_MONEY,
  moneySizer,
  stakesOfHour,
} from "./money"
import { flatPosition } from "./risk/account"
import { orderWith, ruleWith, viewWith } from "./sim/testing"
import { CONTRACT, DOLLAR } from "./units"

const HALF_KELLY: BotMoney = {
  ...DEFAULT_MONEY,
  sizing: { kind: "kelly", fraction: 0.5 },
  minTrade: 0,
  maxTrade: null,
}

/** What a strategy buys of YES, in contracts. `own` is what it holds itself in dollars, and `held` what the account holds on YES. */
const buys = ({
  share = 1,
  edge = 1,
  own = 0,
  held = null as number | null,
  no = null as number | null,
  money = HALF_KELLY,
}): number =>
  moneySizer(money, 1_000 * DOLLAR, {
    share,
    edge,
    held: {
      yes: held === null ? null : held * DOLLAR,
      no: no === null ? null : no * DOLLAR,
    },
  })(
    ruleWith(),
    "yes",
    5_000,
    viewWith({
      model: 0.6,
      blended: 0.6,
      position: {
        ticker: "TEST-1",
        qty: own * 2 * CONTRACT,
        cost: own * DOLLAR,
        realized: 0,
        fees: 0,
      },
    })
  ) / CONTRACT

describe("the stake of a strategy where others hold the same side", () => {
  it("is what they left of one whole stake", () => {
    expect(buys({})).toBe(165.2)
    // $50 of the $85.49 are used up, and $35.49 buy 68.58.
    expect(buys({ held: 50 })).toBe(68.58)
    expect(buys({ held: 90 })).toBe(0)
  })

  it("is its whole share, while all of them together stay within one stake", () => {
    // Two strategies with a half each. The other one used its half, and this one still gets $42.75.
    expect(buys({ share: 0.5, held: 41.3 })).toBe(82.6)
    // Where the others used more than their half, there is less left than the share.
    expect(buys({ share: 0.5, held: 50 })).toBe(68.58)
  })

  it("counts what the strategy bought itself against its own share", () => {
    // $42.75 less $30 buy 24.63.
    expect(buys({ share: 0.5, own: 30, held: 30 })).toBe(24.63)
    // $80 of the $85.49 are used up, so 10.61 are left of its $12.75.
    expect(buys({ share: 0.5, own: 30, held: 80 })).toBe(10.61)
    // Another strategy holds as much of NO, so the account is flat. This one still bought its $30.
    expect(buys({ share: 0.5, own: 30 })).toBe(24.63)
  })

  it("is larger than one stake where the owner gave the strategy more", () => {
    // Twice the stake is $170.98, and $85 of it are used up.
    expect(buys({ share: 2, held: 85 })).toBe(166.15)
  })

  it("leaves out what the account holds on the other side", () => {
    expect(buys({ no: 50 })).toBe(165.2)
  })

  it("is a hundredth of a contract at least, also where others hold that side, so that a part at nothing is still measured", () => {
    expect(buys({ share: 0.00001 })).toBe(0.01)
    expect(buys({ share: 0, held: 50 })).toBe(0.01)
    // A whole part whose trades brought in none of the edge.
    expect(buys({ edge: 0, held: 50 })).toBe(0.01)
    // One for a result: not again while the strategy holds it.
    expect(buys({ share: 0, own: 0.005, held: 50 })).toBe(0)
    expect(buys({ share: 0.00001, own: 1 })).toBe(0)
    // Not where the others used up the whole stake of $85.49.
    expect(buys({ share: 0, held: 85.49 })).toBe(0)
    expect(buys({ edge: 0, held: 90 })).toBe(0)
  })

  it("is the size of one trade where the owner's settings name that", () => {
    const ten = { ...HALF_KELLY, sizing: { kind: "contracts", contracts: 10 } }
    expect(buys({ money: ten as BotMoney, share: 0.5, held: 90 })).toBe(5)
    const dollars = {
      ...HALF_KELLY,
      sizing: { kind: "dollars", dollars: 100 * DOLLAR },
    }
    expect(buys({ money: dollars as BotMoney, held: 90 })).toBe(193.23)
  })
})

describe("what one result can take on each side", () => {
  /** A bid for three contracts at 50 cents. */
  const bid = orderWith({ qty: 3 * CONTRACT, price: 5_000 })
  const holding = (contracts: number, dollars: number) => ({
    ...flatPosition("TEST-1"),
    qty: contracts * CONTRACT,
    cost: dollars * DOLLAR,
  })

  it("is what the account holds, at cost, and nothing on the other side", () => {
    expect(atStake(flatPosition("TEST-1"), [])).toEqual({ yes: null, no: null })
    expect(atStake(holding(2, 1), [])).toEqual({ yes: DOLLAR, no: null })
    expect(atStake(holding(-5, 2), [])).toEqual({ yes: null, no: 2 * DOLLAR })
  })

  it("has what the open orders can still buy, at their limits", () => {
    // Three YES at 50 cents, of which one is filled and is in the account.
    const filled = { ...bid, filledQty: CONTRACT }
    expect(atStake(holding(1, 0.5), [filled])).toEqual({
      yes: 1.5 * DOLLAR,
      no: null,
    })
    // An order to sell YES at 60 cents buys NO at 40.
    const ask = orderWith({ book: "ask", price: 6_000, qty: 2 * CONTRACT })
    expect(atStake(flatPosition("TEST-1"), [filled, ask])).toEqual({
      yes: DOLLAR,
      no: 0.8 * DOLLAR,
    })
  })

  it("has only what is left when an order first closes the other side", () => {
    // Five of NO for $2. A bid for three closes three of them, and one for eight leaves three of YES at 50 cents.
    expect(atStake(holding(-5, 2), [bid])).toEqual({
      yes: null,
      no: 2 * DOLLAR,
    })
    expect(atStake(holding(-5, 2), [{ ...bid, qty: 8 * CONTRACT }])).toEqual({
      yes: 1.5 * DOLLAR,
      no: 2 * DOLLAR,
    })
  })
})

describe("one stake for all strikes of an hour", () => {
  const holding = (contracts: number, dollars: number) => ({
    ...flatPosition("TEST-1"),
    qty: contracts * CONTRACT,
    cost: dollars * DOLLAR,
  })
  const NOTHING = { held: holding(0, 0), others: [], own: holding(0, 0) }

  it("counts on each side what is held on any of them, whoever bought it", () => {
    expect(
      stakesOfHour([
        NOTHING,
        // The strategy bought $30 of YES here, and somebody else $20.
        { held: holding(100, 50), others: [], own: holding(60, 30) },
        // Here another one holds $10 of YES.
        { held: holding(20, 10), others: [], own: holding(0, 0) },
      ])
    ).toEqual({
      held: { yes: 60 * DOLLAR, no: null },
      own: { yes: 30 * DOLLAR, no: null },
    })
    expect(stakesOfHour([])).toEqual({
      held: { yes: null, no: null },
      own: { yes: null, no: null },
    })
  })

  it("counts what the orders of others can still buy", () => {
    const bid = orderWith({ qty: 3 * CONTRACT, price: 5_000 })
    const { held, own } = stakesOfHour([
      { ...NOTHING, others: [bid] },
      { ...NOTHING, others: [bid, bid] },
    ])
    expect(held).toEqual({ yes: 4.5 * DOLLAR, no: null })
    expect(own).toEqual({ yes: null, no: null })
  })

  it("does not set YES of one strike off against NO of another, because one result can take both", () => {
    const [yes, no] = [holding(100, 99), holding(-100, 99)]
    expect(
      stakesOfHour([
        { held: yes, others: [], own: yes },
        { held: no, others: [], own: no },
      ])
    ).toEqual({
      held: { yes: 99 * DOLLAR, no: 99 * DOLLAR },
      own: { yes: 99 * DOLLAR, no: 99 * DOLLAR },
    })
  })

  it("leaves a strategy less to buy on a strike where it holds nothing itself", () => {
    const view = viewWith({ model: 0.6, blended: 0.6 })
    const buys = (dollars: number, share = 1): number =>
      moneySizer(HALF_KELLY, 1_000 * DOLLAR, {
        share,
        ...stakesOfHour([
          {
            held: holding(2 * dollars, dollars),
            others: [],
            own: holding(2 * dollars, dollars),
          },
        ]),
      })(ruleWith(), "yes", 5_000, view) / CONTRACT
    // The stake is $85.49, and $50 of it lie on another strike of the hour.
    expect(buys(0)).toBe(165.2)
    expect(buys(50)).toBe(68.58)
    expect(buys(86)).toBe(0)
    // A quarter of the stake is $21.37. The hundredth that a strategy buys at least is one for the hour too.
    expect(buys(0, 0.25)).toBe(41.3)
    expect(buys(22, 0.25)).toBe(0)
  })
})
