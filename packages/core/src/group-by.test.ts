import { expect, it } from "vitest"

import { groupBy } from "./group-by"

it("puts every item under its key and keeps the order", () => {
  expect([
    ...groupBy([3, 1, 4, 2], (n) => (n % 2 === 0 ? "even" : "odd")),
  ]).toEqual([
    ["odd", [3, 1]],
    ["even", [4, 2]],
  ])
})
