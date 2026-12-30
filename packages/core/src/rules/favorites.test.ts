import { expect, it } from "vitest"

import { describeRule } from "./describe"
import { FAVORITES, FAVORITES_PAY_MORE } from "./favorites"
import { EVERY_MINUTE } from "./learned-odds"

it("the favorites are the rule of every minute from 70 cents up", () => {
  expect(FAVORITES).toEqual({
    ...EVERY_MINUTE,
    filters: { ...EVERY_MINUTE.filters, price: { min: 70, max: 98 } },
  })
})

it("the rule that the bot starts with reads in plain words", () => {
  expect(FAVORITES_PAY_MORE).toEqual({
    ...FAVORITES,
    order: { kind: "take", maxSlippage: 10 },
  })
  expect(describeRule(FAVORITES_PAY_MORE)).toBe(
    "Every 60 seconds, up to 13 times, buys the side that the blended odds put at least 1 cent above its price after the fee when it costs 70 to 98 cents with 2 to 14 minutes left and a spread of at most 3 cents, but not around scheduled news. Pays up to 10 cents more than the price it saw when the price has moved. Holds to the result."
  )
})
