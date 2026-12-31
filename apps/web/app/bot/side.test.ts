import { describe, expect, it } from "vitest"

import { askedBot, MODES_OF, shownSide, sidePath, withSide } from "./side"

describe("the side of the Bot page", () => {
  it("opens on real money and shows paper when its address says so", () => {
    expect(shownSide(undefined)).toBe("real")
    expect(shownSide("real")).toBe("real")
    expect(shownSide("paper")).toBe("paper")
    expect(shownSide(["paper", "real"])).toBe("real")
  })

  it("leads to the page that shows it", () => {
    for (const side of ["real", "paper"] as const) {
      const { searchParams } = new URL(sidePath(side), "https://ktrader.test")
      expect(shownSide(searchParams.get("side") ?? undefined)).toBe(side)
    }
  })

  it("keeps the part of the page that is open", () => {
    expect(sidePath("real", "setup")).toBe("/bot?tab=setup")
    expect(sidePath("paper", "history")).toBe("/bot?side=paper&tab=history")
    expect(sidePath("paper", "live")).toBe("/bot?side=paper")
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
    expect(asked(withSide("/api/bot", "real"))).toBe("real")
    expect(withSide("/api/bot/history?check=1", "real")).toBe(
      "/api/bot/history?check=1&side=real"
    )
  })

  it("never mixes the runs of the two", () => {
    expect(MODES_OF.real).toEqual(["live"])
    expect(MODES_OF.paper).not.toContain("live")
  })
})
