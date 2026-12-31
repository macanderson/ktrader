import { expect, it } from "vitest"

import { pack, unpack } from "./plain"

it("brings every number back, also those that JSON has no word for", () => {
  const told = {
    a: [1, -0.5, Infinity, -Infinity, NaN],
    b: { c: null, d: "Infinity", e: false },
  }
  expect(unpack(pack(told))).toEqual(told)
})

it("leaves out what is not there", () => {
  expect(unpack(pack({ a: undefined, b: 1 }))).toEqual({ b: 1 })
})
