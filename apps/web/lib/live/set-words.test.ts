import { expect, it } from "vitest"

import { setsOnOffer } from "./set-words"

it.each([
  [700, "7 sets on offer"],
  [100, "1 set on offer"],
  [50, "0.5 sets on offer"],
  [1, "0.01 sets on offer"],
  [125_050, "1,250.5 sets on offer"],
])("counts %i hundredths as %s", (qty, words) => {
  expect(setsOnOffer({ qty })).toBe(words)
})
