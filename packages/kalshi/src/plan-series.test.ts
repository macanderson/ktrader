import { describe, expect, it } from "vitest"

import { DEFAULT_SERIES } from "./plan-series"

describe("the series of a plan that names none", () => {
  it("are Bitcoin's 15-minute contracts and its two hourly ladders, and the levels too for a rule that takes an hour as one market", () => {
    expect(DEFAULT_SERIES).toEqual({
      updown: "KXBTC15M",
      above: "KXBTCD",
      range: "KXBTC",
      ladder: "KXBTCD",
    })
  })
})
