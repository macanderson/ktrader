import { describe, expect, it } from "vitest"

import type { Entry, Filters, Rule } from "../rule"
import { NO_EXIT, ruleWith } from "../sim/testing"
import { describeRule, ruleInWords } from "./describe"
import { LADDER_ABOVE_98 } from "./ladder-above-98"
import { SAMPLE_RULES } from "../testing/sample-rules"

const FILTERS = {
  secondsLeft: { min: 120, max: 300 },
  price: { min: 70, max: 90 },
}
const FILTER_WORDS =
  "when it costs 70 to 90 cents with 2 to 5 minutes left and a spread of at most 10 cents"

describe("describeRule", () => {
  it("says it all in two sentences", () => {
    const rule = ruleWith({
      entry: { kind: "leader", pick: "leader" },
      filters: FILTERS,
      exit: { target: 4, stop: 6, after: 60 },
    })
    expect(describeRule(rule)).toBe(
      "Buys the side that is ahead when it costs 70 to 90 cents with 2 to 5 minutes left and a spread of at most 10 cents. Sells after a 4 cent gain, a 6 cent loss or 60 seconds."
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
      { kind: "edge", minEdge: 1, odds: "model", numbers: "nightly" },
      "the side that ktrader's own odds put at least 1 cent above its price after the fee, worked out with the numbers that are learned again each night,",
    ],
    [
      { kind: "edge", minEdge: 0.5, maxEdge: 1, odds: "blended" },
      "the side that the blended odds put at least 0.5 cents and less than 1 cent above its price after the fee",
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

  it("says what sets an order apart, and nothing about the plain one", () => {
    const sentence = (order: Rule["order"]): string =>
      describeRule(
        ruleWith({
          every: 60,
          maxEntries: 13,
          entry: { kind: "edge", minEdge: 1, odds: "blended" },
          order,
        })
      )
    const end = " Holds to the result."
    const plain = sentence({ kind: "take", maxSlippage: 0 })
    expect(plain).toBe(
      `Every 60 seconds, up to 13 times, buys the side that the blended odds put at least 1 cent above its price after the fee when it costs 10 to 90 cents with up to 15 minutes left and a spread of at most 10 cents.${end}`
    )
    const start = plain.slice(0, -end.length)
    const first =
      " Waits at the best bid for 5 seconds first, then buys what is left at once,"
    expect(sentence({ kind: "take", maxSlippage: 10 })).toBe(
      `${start} Pays up to 10 cents more than the price it saw when the price has moved.${end}`
    )
    expect(sentence({ kind: "take", maxSlippage: 1 })).toBe(
      `${start} Pays up to 1 cent more than the price it saw when the price has moved.${end}`
    )
    expect(sentence({ kind: "take", maxSlippage: 0, upTo: "edge" })).toBe(
      `${start} Pays more when the price has moved, as long as that edge is left.${end}`
    )
    expect(sentence({ kind: "take", maxSlippage: 10, bidFirst: 5 })).toBe(
      `${start}${first} for up to 10 cents more than the price it saw at the start.${end}`
    )
    expect(sentence({ kind: "take", maxSlippage: 0, bidFirst: 5 })).toBe(
      `${start}${first} for no more than the price it saw at the start.${end}`
    )
    expect(
      sentence({ kind: "take", maxSlippage: 0, upTo: "edge", bidFirst: 5 })
    ).toBe(
      `${start}${first} up to the highest price that had that edge at the start.${end}`
    )
    expect(
      sentence({
        kind: "take",
        maxSlippage: 10,
        bidFirst: 5,
        bidAt: "below_offer",
      })
    ).toBe(
      `${start} Waits one price step below the offer for 5 seconds first, then buys what is left at once, for up to 10 cents more than the price it saw at the start.${end}`
    )
  })

  it("says of a rule for the ladder of an hour which levels it looks at, and counts by the hour", () => {
    expect(describeRule(LADDER_ABOVE_98)).toBe(
      "Every 60 seconds, once an hour at most, buys the side that ktrader's own odds put at least 0.25 cents above its price after the fee, worked out with the numbers that are learned again each night, when it costs 98.1 to 99.8 cents with 2 to 14 minutes left. Looks at four levels of the hour: the two below and the two above the price at which its last 15-minute window began. Buys the one with the most left after the fee. Pays more when the price has moved, as long as that edge is left. Holds to the result."
    )
    const { parts } = ruleInWords(LADDER_ABOVE_98)
    const say = (label: string) =>
      parts.find((part) => part.label === label)?.text
    expect(say("How often")).toBe(
      "Every 1 min while it holds, up to 1 order an hour"
    )
    expect(parts.map(({ text }) => text)).toContain(
      "Hourly levels, all of one hour together"
    )
    expect(describeRule({ ...LADDER_ABOVE_98, maxEntries: 3 })).toMatch(
      /^Every 60 seconds, up to 3 times an hour, buys /
    )
  })

  it("counts one of a thing as one", () => {
    const turns = (maxEntries: number): string =>
      describeRule(ruleWith({ every: 60, maxEntries }))
    expect(turns(1)).toMatch(/^Every 60 seconds, once at most, buys /)
    expect(turns(2)).toMatch(/^Every 60 seconds, up to 2 times, buys /)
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
      { stopLine: 65 },
      "Sells once the best bid for what it holds is at 65 cents or less, otherwise holds to the result.",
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

/** A line of the parts, by its label. */
const say = (label: string, change: Parameters<typeof ruleWith>[0] = {}) =>
  ruleInWords(ruleWith(change)).parts.find((part) => part.label === label)?.text

describe("the filters in words", () => {
  /** A few settings of every filter. A new filter does not compile until it is here. */
  const settings: { [Name in keyof Filters]: Filters[Name][] } = {
    secondsLeft: [
      { min: 0, max: 900 },
      { min: 1, max: 900 },
      { min: 60, max: 900 },
      { min: 60, max: 120 },
      { min: 60, max: 121 },
      { min: 90, max: 600 },
    ],
    price: [
      { min: 10, max: 90 },
      { min: 10.5, max: 90 },
      { min: 10, max: 89 },
    ],
    maxSpread: [10, 3, 2.5, 1],
    hours: [
      null,
      { from: 0, to: 12 },
      { from: 12, to: 0 },
      { from: 9, to: 17 },
      { from: 9, to: 18 },
    ],
    skipNews: [false, true],
  }
  const names = Object.keys(settings) as (keyof Filters)[]

  it.each(names)("never sound the same when %s differs", (name) => {
    const rules = settings[name].map((value) =>
      ruleWith({ filters: { [name]: value } })
    )
    const count = settings[name].length
    expect(new Set(rules.map(describeRule)).size).toBe(count)
    const parts = rules.map((rule) => JSON.stringify(ruleInWords(rule).parts))
    expect(new Set(parts).size).toBe(count)
  })

  it("are all in the sentence", () => {
    const filters: Filters = {
      ...FILTERS,
      maxSpread: 1,
      hours: { from: 9, to: 17 },
      skipNews: true,
    }
    expect(describeRule(ruleWith({ filters }))).toBe(
      "Buys UP when it costs 70 to 90 cents with 2 to 5 minutes left and a spread of at most 1 cent, from 9 AM to 5 PM New York time, but not around scheduled news. Holds to the result."
    )
  })

  it("are all in the list of parts, and only those that are on", () => {
    const filters = { secondsLeft: { min: 45, max: 600 }, maxSpread: 2 }
    expect(say("Only with", { filters })).toBe(
      "price 10¢ to 90¢, 45 s to 10 min left, spread at most 2¢"
    )
    const more = { hours: { from: 9, to: 12 }, skipNews: true }
    expect(say("Only with", { filters: more })).toContain(
      "9 AM to 12 PM New York time, no scheduled news close by"
    )
    const night = { hours: { from: 22, to: 0 } }
    expect(say("Only with", { filters: night })).toContain("10 PM to 12 AM")
  })
})

describe("the parts of a rule", () => {
  it.each<[Entry, string]>([
    [
      { kind: "edge", minEdge: 3, odds: "blended" },
      "The combined odds beat the price by 3¢ or more after the fee",
    ],
    [
      { kind: "edge", minEdge: 3, odds: "blended", numbers: "nightly" },
      "The combined odds beat the price by 3¢ or more after the fee, worked out with the numbers that are learned again each night",
    ],
    [
      { kind: "edge", minEdge: 0.5, maxEdge: 1, odds: "blended" },
      "The combined odds beat the price by at least 0.5¢ and less than 1¢ after the fee",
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
  ])("say when it buys: %o", (entry, text) => {
    expect(say("Buys when", { entry })).toBe(text)
  })

  it("say how the order works", () => {
    const take = { kind: "take", maxSlippage: 1 } as const
    expect(say("Orders", { order: take })).toBe(
      "At once, up to 1¢ above the price it saw"
    )
    const edge = { kind: "take", maxSlippage: 0, upTo: "edge" } as const
    expect(say("Orders", { order: edge })).toBe(
      "At once, up to the highest price that still leaves the edge it needs after the fee"
    )
    // What follows a bid was decided before it, and the words say so.
    expect(say("Orders", { order: { ...take, bidFirst: 5 } })).toBe(
      "Waits at the best bid for 5 s first, then buys what is left at once, up to 1¢ above the price it saw at the start"
    )
    expect(say("Orders", { order: { ...edge, bidFirst: 120 } })).toBe(
      "Waits at the best bid for 2 min first, then buys what is left at once, up to the highest price that left the edge it needs at the start"
    )
    const below = { ...edge, bidFirst: 5, bidAt: "below_offer" } as const
    expect(say("Orders", { order: below })).toBe(
      "Waits one price step below the offer for 5 s first, then buys what is left at once, up to the highest price that left the edge it needs at the start"
    )
    const wait = { kind: "wait", offset: 1, cancelAfter: 60 } as const
    expect(say("Orders", { order: { ...wait, cancelOnMove: 5 } })).toBe(
      "Waits 1¢ better than the best bid, gone after 1 min, or once Bitcoin moves 0.05% against it"
    )
    expect(say("Orders", { order: { ...wait, cancelOnMove: null } })).toBe(
      "Waits 1¢ better than the best bid, gone after 1 min"
    )
  })

  it("say what ends the trade", () => {
    expect(say("Sells")).toBe("Never early: hold to the result")
    const exit = { target: 4, stop: 6, beforeClose: 30 }
    expect(say("Sells", { exit })).toBe(
      "Whatever comes first: up 4¢, down 6¢, 30 s before the close"
    )
    // Zero seconds before the close is a plan, not a missing one.
    expect(say("Sells", { exit: { ...NO_EXIT, beforeClose: 0 } })).toBe(
      "Whatever comes first: 0 s before the close"
    )
  })

  it("say how much, with the bankroll and the cap apart", () => {
    expect(say("Size", { size: { kind: "contracts", contracts: 25 } })).toBe(
      "25 contracts"
    )
    expect(say("Size", { size: { kind: "contracts", contracts: 1 } })).toBe(
      "1 contract"
    )
    const kelly = { kind: "kelly", fraction: 0.25 } as const
    expect(say("Size", { size: { ...kelly, bankroll: 1_000, cap: 5 } })).toBe(
      "0.25 of the Kelly stake for a bankroll of $1,000, at most $5 an order"
    )
    // What was saved as "at most" was always the bankroll.
    for (const size of [
      { ...kelly, bankroll: 20, cap: null },
      { ...kelly, maxDollars: 20 },
    ])
      expect(say("Size", { size })).toBe(
        "0.25 of the Kelly stake for a bankroll of $20"
      )
  })

  it("say a large size so that it can be read, and money in dollars and cents", () => {
    expect(
      say("Size", { size: { kind: "contracts", contracts: 250_000 } })
    ).toBe("250,000 contracts")
    expect(say("Size", { size: { kind: "dollars", dollars: 1_234.5 } })).toBe(
      "$1,234.50"
    )
    expect(say("Size", { size: { kind: "dollars", dollars: 0.5 } })).toBe(
      "$0.50"
    )
    const size = { kind: "kelly", fraction: 1.5 } as const
    expect(
      say("Size", { size: { ...size, bankroll: 2_000_000, cap: null } })
    ).toBe("1.5 times the Kelly stake for a bankroll of $2,000,000")
  })

  it("say a large number of buys so that it can be read", () => {
    expect(say("How often", { maxEntries: 1_200, cooldown: 1 })).toBe(
      "Up to 1,200 times per contract, 1 s apart"
    )
    const turns = { every: 30, maxEntries: 1_200, cooldown: 0 }
    expect(say("How often", turns)).toContain("up to 1,200 orders per contract")
  })

  it("say how often", () => {
    expect(say("How often")).toBe("Once per contract")
    expect(say("How often", { maxEntries: 3, cooldown: 120 })).toBe(
      "Up to 3 times per contract, 2 min apart"
    )
    expect(say("How often", { maxEntries: 13, every: 60 })).toBe(
      "Every 1 min while it holds, up to 13 orders per contract"
    )
    expect(say("How often", { maxEntries: 1, every: 60 })).toBe(
      "Every 1 min while it holds, up to 1 order per contract"
    )
    // A turn that bids first sends up to two orders, and counts only when it bought something.
    const order = { kind: "take", maxSlippage: 0, bidFirst: 5 } as const
    expect(say("How often", { maxEntries: 13, every: 60, order })).toBe(
      "Every 1 min while it holds, up to 13 purchases per contract"
    )
    expect(say("How often", { maxEntries: 1, every: 60, order })).toBe(
      "Every 1 min while it holds, up to 1 purchase per contract"
    )
    // The pause ends at a turn.
    expect(say("How often", { maxEntries: 5, every: 60, cooldown: 90 })).toBe(
      "Every 1 min while it holds, up to 5 orders per contract, 2 min apart at least"
    )
  })

  it("say that a turn waits for its minute", () => {
    const rule = ruleWith({
      every: 60,
      maxEntries: 13,
      entry: { kind: "edge", minEdge: 1, odds: "model", waitsForMinute: true },
    })
    const late =
      "up to a second late, so that the odds have the minute that just ended"
    expect(say("How often", rule)).toBe(
      `Every 1 min while it holds, up to 13 orders per contract, decided ${late}`
    )
    expect(describeRule(rule)).toContain(`. Decides ${late}. Holds to`)
  })

  it("leave no gap in any sample rule", () => {
    for (const { id, rule } of SAMPLE_RULES)
      for (const { label, text } of ruleInWords(rule).parts)
        expect(`${id} ${label}: ${text}`).not.toMatch(
          /undefined|null|NaN|false|: $|, ,/
        )
  })
})
