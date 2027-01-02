import { sumsOf } from "@ktrader/core/records/turn-counts"
import { describe, expect, it } from "vitest"

import { lookWords, orderWords, reasonTitle, resultWords } from "./turn-words"

const DAY = sumsOf({
  bought: 37,
  fair: 1_102,
  no_odds: 61,
  spread: 40,
  early: 8,
  ordered: 37,
  filled: 27,
  partly: 1,
  unfilled: 9,
  markets: 12,
})

describe("the words for the bot's looks", () => {
  it("names the minutes checked, those cheap enough and the reasons that count most", () => {
    expect(lookWords(DAY)).toBe(
      "1,248 minutes checked, 37 cheap enough. 1,102 times the price was fair. 61 times there were no odds, as when the price of the coin is too old or missing. 40 times the gap between the two prices was too wide."
    )
  })

  it("keeps orders and trades apart", () => {
    expect(orderWords(DAY)).toBe(
      "37 orders sent, 28 filled, 9 did not fill. That makes 12 trades: one trade is one market, however many orders it took."
    )
    expect(
      orderWords(sumsOf({ ordered: 13, filled: 12, markets: 1 }))
    ).toContain("13 orders sent, 12 filled, 1 still open. That makes 1 trade:")
  })

  it("says so when nothing was checked or sent", () => {
    expect(lookWords(sumsOf({}))).toBe("The bot has not checked yet.")
    expect(lookWords(sumsOf({ off: 2 }))).toBe(
      "The bot has not checked yet. 2 minutes were left out while the bot was not trading."
    )
    expect(orderWords(sumsOf({}))).toBe("No order was sent.")
  })

  it("starts a line of the table with a capital", () => {
    expect(reasonTitle("limit")).toBe("One of your limits stopped the order")
    expect(reasonTitle("large_edge")).toBe(
      "The edge was too large for this rule"
    )
    expect(reasonTitle("no_strike")).toBe(
      "The hourly levels around the strike of the 15-minute window were not known"
    )
  })
})

describe("the words for trades without a result", () => {
  it.each([
    [0, "Markets with a result"],
    [1, "Markets with a result. 1 more waits for a result"],
    [2, "Markets with a result. 2 more wait for a result"],
    [1_200, "Markets with a result. 1,200 more wait for a result"],
  ])("are right for %i", (waiting, words) => {
    expect(resultWords(waiting)).toBe(words)
  })
})
