import { openAccount } from "@ktrader/core/risk/account"
import { MockExchange } from "@ktrader/kalshi/testing/mock-exchange"
import { describe, expect, it } from "vitest"

import { readConfig } from "./config"
import { NO_TRADE_KEY } from "./testing/bench"
import { venueOpener } from "./venues"

const account = openAccount(0)

describe("the places to trade", () => {
  it("say what is missing for real money", () => {
    const open = venueOpener({
      switches: { allowDemo: false },
      holder: "a",
      demoKey: null,
      tradeKey: NO_TRADE_KEY,
    })
    expect(() => open("live", account, 0, new Set())).toThrow(
      "There is no key for real money."
    )
    expect(() => open("demo", account, 0, new Set())).toThrow(
      "BOT_ALLOW_DEMO=true"
    )
    expect(open("paper", account, 0, new Set()).gateway.mode).toBe("paper")
  })

  it("send real money to the subaccount of the settings", async () => {
    const exchange = await MockExchange.start()
    try {
      exchange.floor.openSubaccount(3, 5_000_000)
      const cashWith = (env: Record<string, string>) =>
        venueOpener({
          switches: readConfig(env).switches,
          holder: "a",
          demoKey: null,
          tradeKey: { credentials: exchange.credentials },
          gateway: { hosts: exchange.hosts },
        })("live", account, 0, new Set()).gateway.balance()
      expect(await cashWith({ KALSHI_TRADE_SUBACCOUNT: "3" })).toBe(5_000_000)
      expect(await cashWith({})).toBe(exchange.floor.cash)
    } finally {
      await exchange.stop()
    }
  })

  it("trade on the demo exchange alone with the demo's prices", () => {
    const open = venueOpener({
      switches: { allowDemo: true },
      holder: "a",
      demoKey: null,
      tradeKey: NO_TRADE_KEY,
    })
    expect(() => open("live", account, 0, new Set())).toThrow(
      "needs the real prices"
    )
    expect(() => open("paper", account, 0, new Set())).toThrow(
      "needs the real prices"
    )
    expect(() => open("demo", account, 0, new Set())).toThrow(
      "KALSHI_DEMO_API_KEY_ID"
    )
  })
})
