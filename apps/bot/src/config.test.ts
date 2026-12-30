import { describe, expect, it } from "vitest"

import { ConfigError, readConfig } from "./config"

describe("the bot's settings", () => {
  it("leave the demo exchange off when nothing is set", () => {
    expect(readConfig({})).toEqual({
      switches: { allowDemo: false },
      shiftMs: null,
    })
  })

  it("switch the demo exchange on with exactly BOT_ALLOW_DEMO=true", () => {
    expect(readConfig({ BOT_ALLOW_DEMO: "true" }).switches).toEqual({
      allowDemo: true,
    })
    expect(() => readConfig({ BOT_ALLOW_DEMO: "1" })).toThrow(ConfigError)
  })

  it("put real money in the subaccount that is named, and in none when nothing is", () => {
    const read = (value: string) =>
      readConfig({ KALSHI_TRADE_SUBACCOUNT: value }).switches
    expect(read("3")).toEqual({ allowDemo: false, tradeSubaccount: 3 })
    // Zero is the main account, and saying so has Kalshi asked whether the key may use it.
    expect(read("0")).toEqual({ allowDemo: false, tradeSubaccount: 0 })
    expect(read("63").tradeSubaccount).toBe(63)
    // The start on the server passes on an empty line when the setting is missing.
    expect(read("")).toEqual({ allowDemo: false })
    for (const wrong of ["64", "-1", "1.5", "main"])
      expect(() => read(wrong)).toThrow(
        `KALSHI_TRADE_SUBACCOUNT is "${wrong}". Set it to a whole number from 0 to 63`
      )
  })

  it("read the shift in minutes", () => {
    expect(readConfig({ BOT_SHIFT_MINUTES: "45" }).shiftMs).toBe(45 * 60_000)
  })

  it("hold nothing about real money, no paper money and no ceilings, so old settings change nothing", () => {
    const old = {
      BOT_ALLOW_LIVE: "true",
      BOT_MAX_DAILY_LOSS: "12",
      BOT_MAX_ORDER_CONTRACTS: "3",
      BOT_PAPER_CASH: "250",
    }
    expect(readConfig(old)).toEqual(readConfig({}))
  })

  it("name every setting that is wrong, and never guess", () => {
    const wrong = () =>
      readConfig({
        BOT_ALLOW_DEMO: "yes",
        BOT_SHIFT_MINUTES: "soon",
        KALSHI_TRADE_SUBACCOUNT: "-5",
      })
    expect(wrong).toThrow(ConfigError)
    for (const name of [
      "BOT_ALLOW_DEMO",
      "BOT_SHIFT_MINUTES",
      "KALSHI_TRADE_SUBACCOUNT",
    ])
      expect(wrong).toThrow(name)
  })
})
