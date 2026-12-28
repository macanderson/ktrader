import { expect, it } from "vitest"

it("can be imported by its name, and exports nothing from there", async () => {
  expect(Object.keys(await import("@ktrader/billing"))).toEqual([])
})
