import { describe, expect, it } from "vitest"

import { tabAddress, tabOf } from "./tabs"

describe("the tabs of the Bot page", () => {
  it("opens the live one unless the address names another", () => {
    expect(tabOf(null)).toBe("live")
    expect(tabOf("history")).toBe("history")
    expect(tabOf("setup")).toBe("setup")
    expect(tabOf("nothing-here")).toBe("live")
  })

  it("puts the tab into the address and leaves the rest of it alone", () => {
    expect(tabAddress("/bot", "", "history")).toBe("/bot?tab=history")
    expect(tabAddress("/bot", "?practice", "setup")).toBe(
      "/bot?practice&tab=setup"
    )
    expect(tabAddress("/bot", "?practice&tab=setup", "live")).toBe(
      "/bot?practice"
    )
    expect(tabAddress("/bot", "?tab=history", "live")).toBe("/bot")
  })
})
