import { modelProblem } from "@ktrader/core/pricing/volatility-coins"
import { COINS } from "@ktrader/kalshi/coins"
import { describe, expect, it } from "vitest"

/**
 * Every coin on the list is followed and recorded. Odds of our own need numbers in
 * the price model as well. The model has none for a coin whose index had too many
 * missing minutes in the weeks that the numbers were fitted on.
 */
describe("the followed coins and the price model", () => {
  const without = COINS.filter(({ id }) => modelProblem(id) !== null)

  it("has numbers for every followed coin but Zcash and NEAR", () => {
    // A new coin without numbers, or numbers for one of these two, changes this list on purpose.
    expect(without.map(({ id }) => id)).toEqual(["ZEC", "NEAR"])
  })

  it("says for a coin without numbers which coin it is and how to get them", () => {
    for (const { id } of without)
      expect(modelProblem(id)).toBe(
        `The price model has no numbers for ${id} yet, so ${id} gets no odds of our own. Fit them with research/model/export_coins.py.`
      )
  })
})
