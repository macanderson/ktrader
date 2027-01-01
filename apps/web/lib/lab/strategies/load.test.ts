import { STRATEGIES } from "@ktrader/core/strategy/catalog"
import { expect, it } from "vitest"

import { readLabStrategies, readLabStrategy } from "./load"

it("lists every strategy of the catalog with every version, newest first", () => {
  const listed = readLabStrategies()
  expect(listed.map(({ id }) => id)).toEqual(STRATEGIES.map(({ id }) => id))
  for (const [index, { versions, markets }] of listed.entries()) {
    expect(versions.map(({ id }) => id).reverse()).toEqual(
      STRATEGIES[index]?.versions.map(({ id }) => id)
    )
    expect(markets.length).toBeGreaterThan(0)
    for (const { rule } of versions) expect(rule).toMatch(/\.$/)
  }
})

it("names each kind of contract once", () => {
  expect(readLabStrategy("learned-odds")?.markets).toEqual([
    "15-minute up or down",
  ])
})

it("finds none for an id that is not in the catalog", () => {
  for (const id of ["nobody", "", "learned-odds@2", "constructor"])
    expect(readLabStrategy(id), id).toBeNull()
})
