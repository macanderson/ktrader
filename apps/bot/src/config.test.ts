import { DOLLAR } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import { ConfigError, readConfig } from "./config"

describe("the bot's settings", () => {
  it("allow paper only when nothing is set, with the hundred dollars a new paper account starts with", () => {
    expect(readConfig({})).toEqual({
      switches: { allowDemo: false },
      paperCash: 100 * DOLLAR,
      shiftMs: null,
    })
  })

  it("switch the demo exchange on with exactly BOT_ALLOW_DEMO=true", () => {
    expect(readConfig({ BOT_ALLOW_DEMO: "true" }).switches).toEqual({
      allowDemo: true,
    })
    expect(() => readConfig({ BOT_ALLOW_DEMO: "1" })).toThrow(ConfigError)
  })

  it("read the paper money in dollars and the shift in minutes", () => {
    const { paperCash, shiftMs } = readConfig({
      BOT_PAPER_CASH: "250",
      BOT_SHIFT_MINUTES: "45",
    })
    expect(paperCash).toBe(250 * DOLLAR)
    expect(shiftMs).toBe(45 * 60_000)
  })

  it("hold nothing about real money and no ceilings, so old settings change nothing", () => {
    const old = {
      BOT_ALLOW_LIVE: "true",
      BOT_MAX_DAILY_LOSS: "12",
      BOT_MAX_ORDER_CONTRACTS: "3",
    }
    expect(readConfig(old)).toEqual(readConfig({}))
  })

  it("name every setting that is wrong, and never guess", () => {
    const wrong = () =>
      readConfig({
        BOT_ALLOW_DEMO: "yes",
        BOT_SHIFT_MINUTES: "soon",
        BOT_PAPER_CASH: "-5",
      })
    expect(wrong).toThrow(ConfigError)
    for (const name of [
      "BOT_ALLOW_DEMO",
      "BOT_SHIFT_MINUTES",
      "BOT_PAPER_CASH",
    ])
      expect(wrong).toThrow(name)
  })
})
