import { expect, it } from "vitest"

import { describeRule } from "./describe"
import { EVERY_MINUTE } from "./learned-odds"

it("the rule that buys in every minute reads in plain words", () => {
  expect(describeRule(EVERY_MINUTE)).toBe(
    "Every 60 seconds, up to 13 times, buys the side that the blended odds put at least 1 cent above its price after the fee when it costs 2 to 98 cents with 2 to 14 minutes left and a spread of at most 3 cents, but not around scheduled news. Holds to the result."
  )
})
