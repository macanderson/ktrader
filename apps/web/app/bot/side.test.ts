import { describe, expect, it } from "vitest"

import { askedBot, botPath, MODES_OF, runPath, shownBot, withBot } from "./side"

describe("the bot of the Bot page", () => {
  it("is the one with real money, unless its address names another", () => {
    expect(shownBot({})).toBe("real")
    expect(shownBot({ side: "real" })).toBe("real")
    expect(shownBot({ side: "paper" })).toBe("paper")
    expect(shownBot({ side: ["paper", "real"] })).toBe("real")
    expect(shownBot({ bot: "b00001", side: "paper" })).toBe("b00001")
  })

  it("leads to the page that shows it", () => {
    for (const bot of ["real", "paper", "b00001"]) {
      const { searchParams } = new URL(botPath(bot), "https://ktrader.test")
      expect(shownBot(Object.fromEntries(searchParams))).toBe(bot)
    }
  })

  it("keeps the part of the page that is open", () => {
    expect(botPath("real", "setup")).toBe("/bot?tab=setup")
    expect(botPath("paper", "history")).toBe("/bot?side=paper&tab=history")
    expect(botPath("b00001", "live")).toBe("/bot?bot=b00001&tab=live")
    expect(botPath("paper", "run")).toBe("/bot?side=paper")
    expect(runPath("real", "2026.a")).toBe("/bot?run=2026.a")
    expect(runPath("b00001", "2026.a")).toBe("/bot?bot=b00001&run=2026.a")
  })
})

describe("the bot of a request", () => {
  const asked = (address: string) =>
    askedBot(new URL(address, "https://ktrader.test").searchParams)

  it("is real money only when that is named", () => {
    expect(asked("/api/bot?side=real")).toBe("real")
    expect(asked("/api/bot?side=paper")).toBe("paper")
    expect(asked("/api/bot")).toBe("paper")
    expect(asked("/api/bot?side=REAL")).toBe("paper")
  })

  it("is any bot of the list by its id", () => {
    expect(asked("/api/bot?bot=b00001")).toBe("b00001")
    expect(asked("/api/bot?bot=real&side=paper")).toBe("real")
  })

  it("is written into every address", () => {
    expect(asked(withBot("/api/bot", "real"))).toBe("real")
    expect(withBot("/api/bot/history?check=1", "b00001")).toBe(
      "/api/bot/history?check=1&bot=b00001"
    )
  })

  it("never mixes the runs of the two", () => {
    expect(MODES_OF.real).toEqual(["live"])
    expect(MODES_OF.paper).not.toContain("live")
  })
})
