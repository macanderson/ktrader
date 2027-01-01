import { expect, it } from "vitest"

import { growthWords } from "./words"

it("says a growth with its sign, a day and a week", () => {
  expect(growthWords(10)).toBe("+10% a day, 1.95 times a week")
  expect(growthWords(-1.234)).toBe("-1.23% a day, 0.92 times a week")
  expect(growthWords(0)).toBe("0% a day, 1.00 times a week")
})
