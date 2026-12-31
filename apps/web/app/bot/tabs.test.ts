import { describe, expect, it } from "vitest"

import { runAddress, tabAddress, tabOf } from "./tabs"

describe("the tabs of the Bot page", () => {
  it("opens profit and loss unless the address names another", () => {
    expect(tabOf(null)).toBe("run")
    expect(tabOf("live")).toBe("live")
    expect(tabOf("history")).toBe("history")
    expect(tabOf("setup")).toBe("setup")
    expect(tabOf("nothing-here")).toBe("run")
  })

  it("puts the tab into the address and leaves the rest of it alone", () => {
    expect(tabAddress("/bot", "", "history")).toBe("/bot?tab=history")
    expect(tabAddress("/bot", "?practice", "setup")).toBe(
      "/bot?practice&tab=setup"
    )
    expect(tabAddress("/bot", "?practice&tab=setup", "run")).toBe(
      "/bot?practice"
    )
    expect(tabAddress("/bot", "?tab=history", "run")).toBe("/bot")
    expect(tabAddress("/bot", "", "live")).toBe("/bot?tab=live")
  })

  it("puts the shown run into the address, and takes it out for the newest", () => {
    expect(runAddress("/bot", "?bot=b00001", "2026.a")).toBe(
      "/bot?bot=b00001&run=2026.a"
    )
    expect(runAddress("/bot", "?bot=b00001&run=2026.a", null)).toBe(
      "/bot?bot=b00001"
    )
  })
})
