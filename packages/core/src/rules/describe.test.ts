import { describe, expect, it } from "vitest"

import type { Entry, Rule } from "../rule"
import { ruleWith } from "../sim/testing"
import { describeRule } from "./describe"

const FILTERS = {
  secondsLeft: { min: 120, max: 300 },
  price: { min: 70, max: 90 },
}
const FILTER_WORDS = "when it costs 70 to 90 cents with 2 to 5 minutes left"

describe("describeRule", () => {
  it("says it all in two sentences", () => {
    const rule = ruleWith({
      entry: { kind: "leader", pick: "leader" },
      filters: FILTERS,
      exit: { target: 4, stop: 6, after: 60 },
    })
    expect(describeRule(rule)).toBe(
      "Buys the side that is ahead when it costs 70 to 90 cents with 2 to 5 minutes left. Sells after a 4 cent gain, a 6 cent loss or 60 seconds."
    )
  })

  it.each<[Entry, string]>([
    [
      { kind: "edge", minEdge: 2, odds: "blended" },
      "the side that the blended odds put at least 2 cents above its price after the fee",
    ],
    [
      { kind: "edge", minEdge: 1, odds: "model" },
      "the side that ktrader's own odds put at least 1 cent above its price after the fee",
    ],
    [
      { kind: "price_move", move: 8, seconds: 60, stance: "follow" },
      "the side that rose by at least 8 cents within 60 seconds",
    ],
    [
      { kind: "price_move", move: 8, seconds: 60, stance: "fade" },
      "the side that fell by at least 8 cents within 60 seconds",
    ],
    [
      { kind: "bitcoin_move", bps: 7, seconds: 1, stance: "follow" },
      "the side that gains when Bitcoin moves at least 0.07% within 1 second",
    ],
    [
      { kind: "bitcoin_move", bps: 5, seconds: 180, stance: "fade" },
      "the side that loses when Bitcoin moves at least 0.05% within 3 minutes",
    ],
    [{ kind: "leader", pick: "trailer" }, "the side that is behind"],
    [
      { kind: "last_window", sd: 1.5, stance: "fade" },
      "the side that lost the last window if Bitcoin moved at least 1.5 standard deviations in it",
    ],
    [
      { kind: "last_window", sd: 2, stance: "follow" },
      "the side that won the last window if Bitcoin moved at least 2 standard deviations in it",
    ],
    [
      { kind: "big_orders", dollars: 2_000, seconds: 30, stance: "follow" },
      "the side on which big orders spent at least $2,000 more within 30 seconds",
    ],
    [
      { kind: "big_orders", dollars: 2_000, seconds: 30, stance: "fade" },
      "the side on which big orders spent at least $2,000 less within 30 seconds",
    ],
    [{ kind: "always", side: "yes" }, "UP"],
    [{ kind: "always", side: "both" }, "both UP and DOWN"],
  ])("puts every signal into words: %o", (entry, words) => {
    expect(describeRule(ruleWith({ entry, filters: FILTERS }))).toBe(
      `Buys ${words} ${FILTER_WORDS}. Holds to the result.`
    )
  })

  it("speaks of YES and NO on the hourly markets, and of waiting orders", () => {
    const rule = ruleWith({
      market: "above",
      entry: { kind: "always", side: "no" },
      order: { kind: "wait", offset: 1, cancelAfter: 60, cancelOnMove: null },
      filters: { ...FILTERS, hours: { from: 9, to: 0 } },
    })
    expect(describeRule(rule)).toBe(
      `Waits to buy NO ${FILTER_WORDS}, from 9 AM to 12 AM New York time. Holds to the result.`
    )
  })

  it.each([
    [{ from: 0, to: 11 }, "from 12 AM to 11 AM New York time"],
    [{ from: 12, to: 13 }, "from 12 PM to 1 PM New York time"],
    [{ from: 23, to: 1 }, "from 11 PM to 1 AM New York time"],
  ])("puts the hours into words: %o", (hours, words) => {
    expect(describeRule(ruleWith({ filters: { hours } }))).toContain(words)
  })

  it.each<[Partial<Rule["exit"]>, string]>([
    [
      { target: 8 },
      "Sells after an 8 cent gain, otherwise holds to the result.",
    ],
    [
      { stop: 11, onReversal: true },
      "Sells after an 11 cent loss or when the signal turns around, otherwise holds to the result.",
    ],
    [
      { target: 80, stop: 18.5, beforeClose: 30 },
      "Sells after an 80 cent gain or an 18.5 cent loss, or 30 seconds before the close.",
    ],
    [
      { after: 120, onReversal: true, beforeClose: 90 },
      "Sells after 2 minutes, when the signal turns around or 90 seconds before the close.",
    ],
  ])("puts every way out into words: %o", (exit, words) => {
    expect(describeRule(ruleWith({ exit })).split(". ")[1]).toBe(words)
  })

  it.each([
    [{ min: 0, max: 900 }, "with up to 15 minutes left"],
    [{ min: 20, max: 90 }, "with 20 to 90 seconds left"],
    [{ min: 90, max: 600 }, "with 90 seconds to 10 minutes left"],
    [{ min: 60, max: 780 }, "with 1 to 13 minutes left"],
    [{ min: 60, max: 120 }, "with 1 to 2 minutes left"],
    [{ min: 60, max: 150 }, "with 60 to 150 seconds left"],
    [{ min: 30, max: 60 }, "with 30 to 60 seconds left"],
  ])("puts the time left into words: %o", (secondsLeft, words) => {
    expect(describeRule(ruleWith({ filters: { secondsLeft } }))).toContain(
      words
    )
  })
})
