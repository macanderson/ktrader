import { describe, expect, it } from "vitest"

import { DEFAULT_LIMITS } from "../bot"
import type { MarketView } from "../engine"
import type { OrderRequest, RiskLimits } from "../orders"
import { openAccount } from "../risk/account"
import { checkOrder } from "../risk/limits"
import { commandsOf } from "../risk/order-machine"
import { contractKind } from "../rule"
import type { Rule, Sizing } from "../rule"
import { EVERY_MINUTE } from "../rules/learned-odds"
import { SAMPLE_RULES } from "../testing/sample-rules"
import { NEW_RULE_STATE, stepRule } from "../sim/rule-engine"
import { market, OPEN, orderWith, ruleWith, viewWith } from "../sim/testing"
import { createRandom } from "../testing/random"
import { CONTRACT, DOLLAR } from "../units"
import { toBody, toRule } from "./body"
import { sizeOrder } from "./sizing"
import type { EntryDecision, SizingAccount } from "./sizing"

const FIVE = { kind: "contracts", contracts: 5 } as const

/** What the strategy of a rule wants to buy now. */
function decisionsOf(rule: Rule, view: MarketView): EntryDecision[] {
  const body = toBody(rule, "btc-15m")
  // Any size will do: the decision does not depend on it.
  const one = toRule(body, { kind: "contracts", contracts: 1 })
  const step = stepRule(one, NEW_RULE_STATE, view)
  return commandsOf("run", step, view.ts).flatMap((command) =>
    command.kind === "place" ? [{ body, view, order: command.request }] : []
  )
}

function decisionOf(rule: Rule, view: MarketView = viewWith()): EntryDecision {
  const [decision] = decisionsOf(rule, view)
  if (!decision) throw new Error("The strategy wants nothing.")
  return decision
}

const accountWith = (changes: Partial<SizingAccount> = {}): SizingAccount => ({
  now: viewWith().ts,
  account: openAccount(100 * DOLLAR),
  orders: [],
  sentTimes: [],
  ...changes,
})
const limits = (changes: Partial<RiskLimits> = {}): RiskLimits => ({
  ...DEFAULT_LIMITS,
  ...changes,
})

/** Contracts for a strategy that buys YES at 50 cents. */
const buys = (
  sizing: Sizing,
  account: SizingAccount,
  bounds: RiskLimits | null
): number =>
  sizeOrder(sizing, decisionOf(ruleWith()), account, bounds).qty / CONTRACT

describe("sizeOrder", () => {
  it("gives what was asked for when it fits", () => {
    expect(
      sizeOrder(FIVE, decisionOf(ruleWith()), accountWith(), limits())
    ).toEqual({ qty: 5 * CONTRACT, reason: null })
  })

  it("buys 2 when 5 are suggested and the limit is 2", () => {
    const two = limits({ maxOrderContracts: 2 })
    expect(sizeOrder(FIVE, decisionOf(ruleWith()), accountWith(), two)).toEqual(
      {
        qty: 2 * CONTRACT,
        reason: null,
      }
    )
  })

  it("shrinks to a loss limit, to the cash and to what other orders leave", () => {
    // A hundredth costs half a cent and 0.0175 cents in fees, and an order one cent for rounding.
    const tight = limits({ maxMarketLoss: 1.5 * DOLLAR })
    // $1.49 pays for 287.9 of them, and $1.09 for 210.6.
    expect(buys(FIVE, accountWith(), tight)).toBe(2.87)
    const poor = accountWith({ account: openAccount(1.1 * DOLLAR) })
    expect(buys(FIVE, poor, limits())).toBe(2.1)
    // The contract that waits takes 52.75 cents, so $0.9625 is left: 185.99 of them.
    const waiting = accountWith({ orders: [{ ...orderWith() }] })
    expect(buys(FIVE, waiting, tight)).toBe(1.85)
  })

  it("buys the part of a contract that a small stake pays for", () => {
    // 51.75¢ each.
    const half = { kind: "dollars", dollars: 0.5 } as const
    expect(
      sizeOrder(half, decisionOf(ruleWith()), accountWith(), limits())
    ).toEqual({ qty: 96, reason: null })
  })

  it("says why when nothing fits", () => {
    const nothing = (
      sizing: Sizing,
      bounds: RiskLimits | null,
      account = accountWith()
    ) => sizeOrder(sizing, decisionOf(ruleWith()), account, bounds)
    expect(nothing(FIVE, limits({ maxOrderContracts: 0 }))).toEqual({
      qty: 0,
      reason: "The order is for 0.01 contracts. The limit is 0.",
    })
    expect(nothing(FIVE, limits({ maxMarketLoss: 1 })).reason).toMatch(
      /loss on this market/
    )
    expect(nothing(FIVE, null)).toEqual({
      qty: 0,
      reason: "No limits are set.",
    })
    expect(nothing({ kind: "dollars", dollars: 0.005 }, limits())).toEqual({
      qty: 0,
      reason: "The stake does not buy a hundredth of a contract.",
    })
  })

  it("has no price when the other side of the book is empty", () => {
    const decision = decisionOf(ruleWith())
    const view = viewWith({ ask: null })
    expect(
      sizeOrder(FIVE, { ...decision, view }, accountWith(), limits())
    ).toEqual({ qty: 0, reason: "There is no price to buy at." })
  })

  it("always finds the largest size that passes the last gate", () => {
    const random = createRandom(11)
    const between = (from: number, to: number): number =>
      from + random.uniform() * (to - from)
    const { order, body, view } = decisionOf(ruleWith())
    let shrunk = 0
    for (let n = 0; n < 300; n++) {
      const account = accountWith({
        account: openAccount(Math.round(between(1, 60) * DOLLAR)),
      })
      const bounds = limits({
        maxOrderContracts: Math.floor(between(1, 100)),
        maxMarketLoss: Math.round(between(1, 40) * DOLLAR),
      })
      const wanted = Math.floor(between(1, 100))
      const { qty } = sizeOrder(
        { kind: "contracts", contracts: wanted },
        { order, body, view },
        account,
        bounds
      )
      const passes = (size: number): boolean =>
        checkOrder(
          { ...order, qty: size },
          { ...account, spec: view.spec, quoteAgeMs: 0, limits: bounds }
        ).ok
      expect(passes(qty)).toBe(true)
      if (qty === wanted * CONTRACT) continue
      shrunk++
      expect(passes(qty + 1)).toBe(false)
    }
    expect(shrunk).toBeGreaterThan(100)
  })
})

describe("with room in every limit", () => {
  const ROOM: RiskLimits = {
    ...DEFAULT_LIMITS,
    maxOrderContracts: 10_000,
    maxMarketLoss: 100_000 * DOLLAR,
    maxOpenLoss: 100_000 * DOLLAR,
    maxDailyLoss: 100_000 * DOLLAR,
    maxTotalLoss: 100_000 * DOLLAR,
    maxDrawdown: 100_000 * DOLLAR,
    minSecondsToClose: 0,
  }

  it.each([...SAMPLE_RULES, { id: "every-minute", rule: EVERY_MINUTE }])(
    "$id buys what the engine would buy",
    ({ rule }) => {
      let entries = 0
      for (const view of viewsFor(rule)) {
        const step = stepRule(rule, NEW_RULE_STATE, view)
        const wanted = commandsOf("run", step, view.ts).flatMap((command) =>
          command.kind === "place" ? [command.request] : []
        )
        const account = accountWith({
          now: view.ts,
          account: openAccount(100_000 * DOLLAR),
        })
        const sized = decisionsOf(rule, view).flatMap(
          (decision): OrderRequest[] => {
            const { qty } = sizeOrder(rule.size, decision, account, ROOM)
            return qty > 0 ? [{ ...decision.order, qty }] : []
          }
        )
        expect(sized).toEqual(wanted)
        entries += wanted.length
      }
      expect(entries).toBeGreaterThan(5)
    }
  )
})

/** Made-up markets with a strong signal of every kind. */
function viewsFor(rule: Rule): MarketView[] {
  const kind = contractKind(rule.market)
  const random = createRandom(5)
  const pick = (limit: number): number => Math.floor(random.uniform() * limit)
  const life = kind === "updown" ? 900 : 3_600
  const spec = market({ kind, closeTs: OPEN + life * 1_000 })
  return Array.from({ length: 2_000 }, () => {
    const bid = (1 + pick(96)) * 100
    const ask = bid + (1 + pick(2)) * 100
    const mid = (bid + ask) / 2
    const sign = pick(2) === 0 ? 1 : -1
    const odds = Math.min(0.99, Math.max(0.01, mid / 10_000 + sign * 0.1))
    return viewWith({
      ts: OPEN + pick(life) * 1_000,
      spec,
      bid,
      ask,
      model: odds,
      blended: odds,
      lastWindowSd: sign * 3,
      past: {
        mid: () => mid - sign * 2_000,
        index: (secondsAgo) =>
          secondsAgo === 0 ? 50_000 : 50_000 - sign * 100,
        bigNet: () => sign * 10_000_000 * DOLLAR,
      },
    })
  })
}
