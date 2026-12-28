import { DEFAULT_LIMITS, DOLLAR } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import { ConfigError, readConfig } from "./config"

describe("the bot's settings", () => {
  it("allow paper only when nothing is set", () => {
    expect(readConfig({})).toEqual({
      switches: { allowLive: false, allowDemo: false },
      ceilings: DEFAULT_LIMITS,
      paperCash: 1_000 * DOLLAR,
      shiftMs: null,
    })
  })

  it("switch real money on with exactly BOT_ALLOW_LIVE=true and nothing else", () => {
    expect(readConfig({ BOT_ALLOW_LIVE: "true" }).switches).toEqual({
      allowLive: true,
      allowDemo: false,
    })
    expect(readConfig({ BOT_ALLOW_LIVE: "false" }).switches.allowLive).toBe(
      false
    )
    expect(readConfig({ BOT_ALLOW_LIVE: " " }).switches.allowLive).toBe(false)
    for (const value of ["1", "yes", "TRUE", "True", "on", "true!"])
      expect(() => readConfig({ BOT_ALLOW_LIVE: value })).toThrow(ConfigError)
    expect(() => readConfig({ BOT_ALLOW_LIVE: "yes" })).toThrow(
      'BOT_ALLOW_LIVE is "yes". Set it to true, or leave it out.'
    )
  })

  it("switch the demo exchange on with exactly BOT_ALLOW_DEMO=true", () => {
    expect(readConfig({ BOT_ALLOW_DEMO: "true" }).switches).toEqual({
      allowLive: false,
      allowDemo: true,
    })
    expect(() => readConfig({ BOT_ALLOW_DEMO: "1" })).toThrow(ConfigError)
  })

  it("refuse both switches at once", () => {
    expect(() =>
      readConfig({ BOT_ALLOW_LIVE: "true", BOT_ALLOW_DEMO: "true" })
    ).toThrow("One process trades on one exchange")
  })

  it("read ceilings in dollars and counts, as whole numbers", () => {
    const { ceilings, paperCash, shiftMs } = readConfig({
      BOT_MAX_ORDER_CONTRACTS: "3",
      BOT_MAX_MARKET_LOSS: "5",
      BOT_MAX_DAILY_LOSS: "12",
      BOT_MAX_ORDERS_PER_MINUTE: "6",
      BOT_PAPER_CASH: "250",
      BOT_SHIFT_MINUTES: "45",
    })
    expect(ceilings).toEqual({
      ...DEFAULT_LIMITS,
      maxOrderContracts: 3,
      maxMarketLoss: 5 * DOLLAR,
      maxDailyLoss: 12 * DOLLAR,
      maxOrdersPerMinute: 6,
    })
    expect(paperCash).toBe(250 * DOLLAR)
    expect(shiftMs).toBe(45 * 60_000)
  })

  it("name every setting that is wrong, and never guess", () => {
    const wrong = () =>
      readConfig({
        BOT_MAX_DAILY_LOSS: "12.5",
        BOT_MAX_OPEN_ORDERS: "0",
        BOT_MAX_TOTAL_LOSS: "1e9",
        BOT_SHIFT_MINUTES: "soon",
        BOT_PAPER_CASH: "-5",
      })
    expect(wrong).toThrow(ConfigError)
    for (const name of [
      "BOT_MAX_DAILY_LOSS",
      "BOT_MAX_OPEN_ORDERS",
      "BOT_MAX_TOTAL_LOSS",
      "BOT_SHIFT_MINUTES",
      "BOT_PAPER_CASH",
    ])
      expect(wrong).toThrow(name)
  })
})
