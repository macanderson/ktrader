import { describe, expect, it } from "vitest"

import { PAPER_LIMITS } from "../money"
import type { OrderRequest } from "../orders"
import { OPEN, viewWith } from "../sim/testing"
import { CONTRACT, DOLLAR } from "../units"
import { openAccount } from "./account"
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
    const contracts = fitted.qty / CONTRACT
    expect(Number.isInteger(contracts)).toBe(true)
    expect(checkOrder(order(contracts), limited).ok).toBe(true)
    expect(checkOrder(order(contracts + 1), limited).ok).toBe(false)
  })

  it("is cut by nothing but the cash when no limit is an amount of money", () => {
    // 5,000 contracts at 50 cents cost $2,587.50 with the fee, and the account has $1,000.
    const fitted = fitOrder(order(5_000), context())
    if (!fitted.ok) throw new Error(fitted.reason)
    expect(fitted.cut).toContain("in cash does not cover")
    const contracts = fitted.qty / CONTRACT
    expect(contracts).toBe(1_932)
    expect(checkOrder(order(contracts + 1), context()).ok).toBe(false)
  })

  it("is refused with the reason when not one contract fits", () => {
    const answer = fitOrder(order(5), context({ quoteAgeMs: 60_000 }))
    expect(answer).toMatchObject({ ok: false })
    expect(!answer.ok && answer.reason).toContain("seconds old")
  })
})
