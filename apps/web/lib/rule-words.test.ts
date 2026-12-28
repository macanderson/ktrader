import type { Entry, ExitPlan, Rule } from "@ktrader/core"
import { PRESETS } from "@ktrader/core/rules/presets"
import { describe, expect, it } from "vitest"

import { ruleWords } from "./rule-words"

const HOLD: ExitPlan = {
  target: null,
  stop: null,
  after: null,
  beforeClose: null,
  onReversal: false,
  targetStyle: "wait",
}

const rule: Rule = {
  version: 1,
  market: "updown",
  entry: { kind: "edge", minEdge: 3, odds: "blended" },
  filters: {
    secondsLeft: { min: 45, max: 600 },
    price: { min: 15, max: 85 },
    maxSpread: 2,
    hours: null,
    skipNews: false,
  },
  order: { kind: "take", maxSlippage: 1 },
  exit: HOLD,
  size: { kind: "contracts", contracts: 25 },
  maxEntries: 1,
  cooldown: 0,
}

/** One line of the description, by its label. */
const say = (label: string, over: Partial<Rule> = {}) =>
  ruleWords({ ...rule, ...over }).find((line) => line.label === label)?.text

describe("ruleWords", () => {
  it.each<[Entry, string]>([
    [
      { kind: "edge", minEdge: 3, odds: "blended" },
      "The combined odds beat the price by 3¢ or more after the fee",
    ],
    [
      { kind: "edge", minEdge: 1.5, odds: "model" },
      "ktrader's own odds beat the price by 1.5¢ or more after the fee",
    ],
    [
      { kind: "price_move", move: 8, seconds: 60, stance: "fade" },
      "The contract moved 8¢ within 1 min: bet that it snaps back",
    ],
    [
      { kind: "bitcoin_move", bps: 7, seconds: 30, stance: "follow" },
      "Bitcoin moved 0.07% within 30 s: go with it",
    ],
    [{ kind: "leader", pick: "leader" }, "Buy the side that is ahead"],
    [{ kind: "leader", pick: "trailer" }, "Buy the side that is behind"],
    [
      { kind: "last_window", sd: 2, stance: "fade" },
      "The last window moved 2 standard deviations or more: bet that it turns around",
    ],
    [
      { kind: "big_orders", dollars: 5000, seconds: 90, stance: "follow" },
      "Big orders bought $5,000 more of one side within 90 s: join them",
    ],
    [{ kind: "always", side: "both" }, "No signal: offer to buy both sides"],
    [{ kind: "always", side: "no" }, "No signal: always buy NO"],
  ])("puts the entry %o into words", (entry, text) => {
    expect(say("Buys when", { entry })).toBe(text)
  })

  it("lists the filters that are on, and only those", () => {
    expect(say("Only with")).toBe(
      "45 s to 10 min left, price 15¢ to 85¢, spread at most 2¢"
    )
    const filters = {
      ...rule.filters,
      hours: { from: 9, to: 12 },
      skipNews: true,
    }
    expect(say("Only with", { filters })).toContain(
      "9 AM to 12 PM New York time, no scheduled news close by"
    )
    const night = { ...rule.filters, hours: { from: 22, to: 0 } }
    expect(say("Only with", { filters: night })).toContain("10 PM to 12 AM")
  })

  it("says how the order works", () => {
    expect(say("Orders")).toBe("At once, up to 1¢ above the best offer")
    const wait = { kind: "wait", offset: 1, cancelAfter: 60 } as const
    expect(say("Orders", { order: { ...wait, cancelOnMove: 5 } })).toBe(
      "Waits 1¢ better than the best bid, gone after 1 min, or once Bitcoin moves 0.05% against it"
    )
    expect(say("Orders", { order: { ...wait, cancelOnMove: null } })).toBe(
      "Waits 1¢ better than the best bid, gone after 1 min"
    )
  })

  it("says what ends the trade", () => {
    expect(say("Sells")).toBe("Never early: hold to the result")
    const exit = { ...HOLD, target: 4, stop: 6, beforeClose: 30 }
    expect(say("Sells", { exit })).toBe(
      "Whatever comes first: up 4¢, down 6¢, 30 s before the close"
    )
    // Zero seconds before the close is a plan, not a missing one.
    expect(say("Sells", { exit: { ...HOLD, beforeClose: 0 } })).toBe(
      "Whatever comes first: 0 s before the close"
    )
  })

  it("says how much and how often", () => {
    expect(say("Size")).toBe("25 contracts")
    expect(say("How often")).toBe("Once per contract")
    expect(say("How often", { maxEntries: 3, cooldown: 120 })).toBe(
      "Up to 3 times per contract, 2 min apart"
    )
    expect(say("How often", { maxEntries: 13, every: 60 })).toBe(
      "Every 1 min while it holds, up to 13 orders per contract"
    )
  })

  it("leaves no gap in any ready-made rule", () => {
    for (const preset of PRESETS)
      for (const { label, text } of ruleWords(preset.rule))
        expect(`${preset.id} ${label}: ${text}`).not.toMatch(
          /undefined|null|NaN|false|: $|, ,/
        )
  })
})
