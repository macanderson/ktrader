import { describe, expect, it } from "vitest"

import { PAPER_LIMITS } from "../money"
import type { OrderRequest, RiskLimits } from "../orders"
import { OPEN, orderWith, viewWith } from "../sim/testing"
import { createRandom } from "../testing/random"
import { CONTRACT, DOLLAR, MOST_QTY } from "../units"
import { openAccount, recordFill } from "./account"
import { fitOrder } from "./fit"
import { checkOrder } from "./limits"
import type { OrderContext } from "./limits"

const NOW = OPEN + 60_000
const { spec } = viewWith()
const order = (contracts: number): OrderRequest => ({
  clientId: "one",
  ticker: spec.ticker,
  book: "bid",
  price: 5_000,
  qty: contracts * CONTRACT,
  tif: "gtc",
  postOnly: false,
  reduceOnly: false,
  expiresTs: NOW + 4_000,
  reason: "A test.",
})
const context = (changes: Partial<OrderContext> = {}): OrderContext => ({
  now: NOW,
  spec,
  quoteAgeMs: 0,
  account: openAccount(1_000 * DOLLAR),
  orders: [],
  sentTimes: [],
  limits: PAPER_LIMITS,
  ...changes,
})

describe("an order that has to fit the limits", () => {
  it("stays as it is when it does", () => {
    expect(fitOrder(order(100), context())).toEqual({
      ok: true,
      qty: 100 * CONTRACT,
      cut: null,
    })
  })

  it("becomes the largest one that fits, and says which limit was in the way", () => {
    const limited = context({
      limits: { ...PAPER_LIMITS, maxMarketLoss: 250 * DOLLAR },
    })
    const fitted = fitOrder(order(5_000), limited)
    if (!fitted.ok) throw new Error(fitted.reason)
    expect(fitted.cut).toContain("on this market")
    // $250 pay for 483.07 contracts at 50 cents, with the fee and a cent for rounding.
    expect(fitted.qty).toBe(48_307)
    const sized = (qty: number) => ({ ...order(1), qty })
    expect(checkOrder(sized(fitted.qty), limited).ok).toBe(true)
    expect(checkOrder(sized(fitted.qty + 1), limited).ok).toBe(false)
  })

  it.each([
    // $9.99 by 50¢, by 51.75¢, and by 53.5¢. The other cent of the $10 is kept for rounding.
    ["no fee", 0, 1_998],
    ["the usual fee", 1, 1_930],
    ["twice the usual fee", 2, 1_867],
  ])(
    "becomes what the cash pays for on a market with %s",
    (_name, multiplier, qty) => {
      const fitted = fitOrder(
        order(100),
        context({
          spec: { ...spec, fees: { kind: "quadratic", multiplier } },
          account: openAccount(10 * DOLLAR),
        })
      )
      expect(fitted).toMatchObject({ ok: true, qty })
    }
  )

  it("is cut by nothing but the cash when no limit is an amount of money", () => {
    // 5,000 contracts at 50 cents cost $2,587.50 with the fee, and the account has $1,000.
    const fitted = fitOrder(order(5_000), context())
    if (!fitted.ok) throw new Error(fitted.reason)
    expect(fitted.cut).toContain("in cash does not cover")
    expect(fitted.qty).toBe(193_234)
    const larger = { ...order(1), qty: fitted.qty + 1 }
    expect(checkOrder(larger, context()).ok).toBe(false)
  })

  it("is as large as a large account pays for", () => {
    // A million dollars, less the cent for rounding, buy 1,932,367.13 contracts at 50 cents and the fee.
    const rich = context({ account: openAccount(1_000_000 * DOLLAR) })
    expect(fitOrder(order(2_000_000), rich)).toEqual({
      ok: true,
      qty: 193_236_713,
      cut: "$1,000,000.00 in cash does not cover this order and the others that are open.",
    })
    const sized = (qty: number) => ({ ...order(1), qty })
    // The most that the sizer asks for is cut to the same size.
    expect(fitOrder(sized(MOST_QTY), rich)).toMatchObject({ qty: 193_236_713 })
    expect(checkOrder(sized(193_236_713), rich).ok).toBe(true)
    expect(checkOrder(sized(193_236_714), rich).ok).toBe(false)
  })

  it("names no limit when all that comes off is the money kept for rounding", () => {
    // 483.09 contracts cost $249.9991. With the cent for rounding that is above the $250, and 483.07 are not.
    const limited = context({
      limits: { ...PAPER_LIMITS, maxMarketLoss: 250 * DOLLAR },
    })
    const all = { ...order(1), qty: 48_309 }
    expect(fitOrder(all, limited)).toEqual({ ok: true, qty: 48_307, cut: null })
    // Three cents more are more than rounding takes, and the limit has its name again.
    const more = fitOrder({ ...order(1), qty: 48_315 }, limited)
    expect(more).toMatchObject({ ok: true, qty: 48_307 })
    expect(more.ok && more.cut).toContain("on this market")
    // An offer of YES at 50 cents buys NO for the other 50.
    const offer = { ...all, book: "ask" } as const
    expect(fitOrder(offer, limited)).toEqual({
      ok: true,
      qty: 48_307,
      cut: null,
    })
  })

  it("becomes a part of a contract when the cash does not cover a whole one", () => {
    // 30 cents pay for 0.56 of a contract that costs 51.75, with a hundredth of a cent for rounding to each hundredth.
    const poor = context({ account: openAccount(0.3 * DOLLAR) })
    expect(fitOrder(order(1), poor)).toEqual({
      ok: true,
      qty: 56,
      cut: "$0.30 in cash does not cover this order and the others that are open.",
    })
    // 0.6 cents pay for one hundredth, which costs 0.5175 and a hundredth of a cent.
    const poorer = context({ account: openAccount(0.006 * DOLLAR) })
    expect(fitOrder(order(1), poorer)).toMatchObject({ ok: true, qty: 1 })
  })

  it("becomes smaller by whole contracts for a run that sizes in whole contracts", () => {
    const limited = context({
      limits: { ...PAPER_LIMITS, maxMarketLoss: 250 * DOLLAR },
    })
    const fitted = fitOrder(order(5_000), limited, CONTRACT)
    expect(fitted).toMatchObject({ ok: true, qty: 483 * CONTRACT })
    expect(fitted.ok && fitted.cut).toContain("on this market")
    // 30 cents pay for a part of a contract that costs 51.75, and such a run knows no parts.
    const poor = context({ account: openAccount(0.3 * DOLLAR) })
    expect(fitOrder(order(1), poor, CONTRACT)).toMatchObject({ ok: false })
  })

  it("names the limit that took off a whole contract, also one that costs no more than the room for rounding", () => {
    // Ten contracts at 1 cent cost 10.7 cents with the fee, so nine of them fit into 10.
    const cheap = { ...order(10), price: 100 }
    const limited = context({
      limits: { ...PAPER_LIMITS, maxMarketLoss: 0.11 * DOLLAR },
    })
    const fitted = fitOrder(cheap, limited, CONTRACT)
    expect(fitted).toMatchObject({ ok: true, qty: 9 * CONTRACT })
    expect(fitted.ok && fitted.cut).toContain("on this market")
  })

  it("is refused with the reason when not even a hundredth of a contract fits", () => {
    const answer = fitOrder(order(5), context({ quoteAgeMs: 60_000 }))
    expect(answer).toMatchObject({ ok: false })
    expect(!answer.ok && answer.reason).toContain("seconds old")
    const broke = context({ account: openAccount(0.005 * DOLLAR) })
    expect(fitOrder(order(1), broke)).toEqual({
      ok: false,
      reason:
        "$0.00 in cash does not cover this order and the others that are open.",
    })
    const none = { ...PAPER_LIMITS, maxOrderContracts: 0 }
    expect(fitOrder(order(5), context({ limits: none }))).toEqual({
      ok: false,
      reason: "The order is for 0.01 contracts. The limit is 0.",
    })
    expect(fitOrder(order(5), context({ limits: null }))).toEqual({
      ok: false,
      reason: "No limits are set.",
    })
  })

  it("leaves room for the orders that are open", () => {
    const limited = {
      limits: { ...PAPER_LIMITS, maxMarketLoss: 1.5 * DOLLAR },
    }
    // A hundredth costs 0.5175 cents. $1.49 pay for 287.9 of them, a cent of the $1.50 is for rounding.
    expect(fitOrder(order(5), context(limited))).toMatchObject({ qty: 287 })
    // The contract that waits takes 52.75 cents, so 96.25 are left: 185.99 of them.
    const waiting = context({ ...limited, orders: [orderWith()] })
    expect(fitOrder(order(5), waiting)).toMatchObject({ qty: 185 })
  })

  it("is the largest size that passes the last gate, whatever the limits and the cash", () => {
    const random = createRandom(11)
    const between = (from: number, to: number): number =>
      from + random.uniform() * (to - from)
    let shrunk = 0
    for (let n = 0; n < 300; n++) {
      const limits: RiskLimits = {
        ...PAPER_LIMITS,
        maxOrderContracts: Math.floor(between(1, 100)),
        maxMarketLoss: Math.round(between(1, 40) * DOLLAR),
      }
      const asked = context({
        account: openAccount(Math.round(between(1, 60) * DOLLAR)),
        limits,
      })
      const wanted = { ...order(1), qty: Math.floor(between(1, 10_000)) }
      const fitted = fitOrder(wanted, asked)
      if (!fitted.ok) throw new Error(fitted.reason)
      const passes = (qty: number): boolean =>
        checkOrder({ ...wanted, qty }, asked).ok
      expect(passes(fitted.qty)).toBe(true)
      if (fitted.qty === wanted.qty) continue
      shrunk++
      expect(passes(fitted.qty + 1)).toBe(false)
    }
    expect(shrunk).toBeGreaterThan(100)
  })

  it("says why less than a contract cannot be sold, and not that this is more than is held", () => {
    // 0.16 contracts are held, half of them are to be sold, and an earlier order on the market never got an answer.
    const held = recordFill(openAccount(DOLLAR), {
      id: "fill-1",
      orderId: "order-1",
      clientId: "before",
      ticker: spec.ticker,
      book: "bid",
      price: 5_000,
      qty: 16,
      maker: false,
      fee: 280,
      ts: NOW - 1_000,
    })
    const lost = orderWith({
      clientId: "lost",
      ticker: spec.ticker,
      status: "unknown",
    })
    const sale: OrderRequest = {
      ...order(1),
      book: "ask",
      qty: 8,
      tif: "ioc",
      reduceOnly: true,
      expiresTs: null,
    }
    expect(fitOrder(sale, context({ account: held, orders: [lost] }))).toEqual({
      ok: false,
      reason:
        "It is not known yet what became of an earlier order on this market.",
    })
  })

  it("is refused when its size is no whole number of hundredths", () => {
    for (const qty of [Number.NaN, 150.5, Number.POSITIVE_INFINITY, 0, -5])
      expect(fitOrder({ ...order(1), qty }, context())).toEqual({
        ok: false,
        reason: "The order has no valid size.",
      })
  })
})
