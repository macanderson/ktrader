import { describe, expect, it } from "vitest"

import { priceProblem, purchaseProblem } from "./catalog"
import type { Price, Product } from "./catalog"
import { access, grant, NOW } from "./testing"

const price = (changes: Partial<Price>): Price => ({
  id: "price-1",
  productId: "product-1",
  kind: "flat",
  interval: "month",
  amountCents: 100,
  shareBps: null,
  ...changes,
})

describe("a price", () => {
  it.each<Partial<Price>>([
    {},
    { interval: "year" },
    { amountCents: 0 },
    // For a strategy, 0 turns the share of its contract type off.
    { shareBps: 0 },
    { kind: "profit_share", amountCents: null, shareBps: 1 },
    { kind: "profit_share", amountCents: null, shareBps: 10_000 },
    { kind: "flat_and_profit_share", shareBps: 1_250 },
  ])("can be %j", (changes) => {
    expect(priceProblem(price(changes))).toBeNull()
  })

  it.each<Partial<Price>>([
    { amountCents: null },
    { amountCents: -1 },
    { amountCents: 0.5 },
    { amountCents: NaN },
    { shareBps: 1 },
    { kind: "profit_share", shareBps: 1_000 },
    { kind: "profit_share", amountCents: 0, shareBps: 1_000 },
    { kind: "profit_share", amountCents: null },
    { kind: "profit_share", amountCents: null, shareBps: 0 },
    { kind: "profit_share", amountCents: null, shareBps: 10_001 },
    { kind: "profit_share", amountCents: null, shareBps: 12.5 },
    { kind: "flat_and_profit_share" },
    { kind: "flat_and_profit_share", shareBps: 0 },
    { kind: "flat_and_profit_share", amountCents: null, shareBps: 1_000 },
  ])("cannot be %j", (changes) => {
    expect(priceProblem(price(changes))).toMatch(/^[A-Z].*\.$/)
  })
})

describe("a purchase", () => {
  const product = (changes: Partial<Product> = {}): Product => ({
    id: "product-1",
    name: "Sample",
    state: "on_sale",
    grants: [access("signals")],
    ...changes,
  })
  const signals = product()
  const bot = product({ grants: [access("bot")] })
  const strategy = product({ grants: [access("strategy")] })
  const bundle = product({
    grants: [access("strategy"), access("bot"), access("signals")],
  })

  it("starts with signals", () => {
    expect(purchaseProblem(signals, [], NOW)).toBeNull()
    expect(purchaseProblem(bot, [], NOW)).toBe(
      "To buy bot trading for sample-15m you need signals for it first."
    )
    expect(purchaseProblem(strategy, [], NOW)).toBe(
      "To buy a bot trading strategy for sample-15m you need signals for it first."
    )
  })

  it("goes on with what the account holds", () => {
    const held = [grant("signals")]
    expect(purchaseProblem(bot, held, NOW)).toBeNull()
    expect(purchaseProblem(strategy, held, NOW)).toBe(
      "To buy a bot trading strategy for sample-15m you need bot trading for it first."
    )
    expect(purchaseProblem(strategy, [...held, grant("bot")], NOW)).toBeNull()
  })

  it("does not count what has ended or is for another contract type", () => {
    const ended = grant("signals", { untilTs: NOW })
    const other = grant("signals", { contractTypeId: "sample-hourly" })
    expect(purchaseProblem(bot, [ended, other], NOW)).not.toBeNull()
  })

  it("counts what the bundle itself gives, in any order", () => {
    expect(purchaseProblem(bundle, [], NOW)).toBeNull()
  })

  it("looks at every contract type of a bundle", () => {
    const hourly = access("bot", { contractTypeId: "sample-hourly" })
    const wide = product({ grants: [...bundle.grants, hourly] })
    expect(purchaseProblem(wide, [], NOW)).toBe(
      "To buy bot trading for sample-hourly you need signals for it first."
    )
  })

  it.each<Partial<Product>>([
    { state: "draft" },
    { state: "retired" },
    { grants: [] },
    { grants: [access("signals"), access("strategy", { strategyId: null })] },
    { grants: [access("signals", { strategyId: "sample-15m-first" })] },
  ])("is not possible with %j", (changes) => {
    expect(purchaseProblem(product(changes), [], NOW)).toMatch(/^This product/)
  })
})
