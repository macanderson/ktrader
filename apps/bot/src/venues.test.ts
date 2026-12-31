import { openAccount } from "@ktrader/core/risk/account"
import { CRYPTO_SHARD } from "@ktrader/kalshi/portfolio"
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
    expect(() => open("live", account, 0, new Set(), CRYPTO_SHARD)).toThrow(
      "There is no key for real money."
    )
    expect(() => open("demo", account, 0, new Set(), CRYPTO_SHARD)).toThrow(
      "BOT_ALLOW_DEMO=true"
    )
    expect(
      open("paper", account, 0, new Set(), CRYPTO_SHARD).gateway.mode
    ).toBe("paper")
  })

  it("trade real money in the account that was picked, or else in that of the settings, on the exchange that is asked for", async () => {
    const exchange = await MockExchange.start()
    try {
      exchange.floor.openSubaccount(3, 5_000_000)
      const cashWith = (
        env: Record<string, string>,
        shard = CRYPTO_SHARD,
        picked?: number
      ) =>
        venueOpener({
          switches: readConfig(env).switches,
          holder: "a",
          demoKey: null,
          tradeKey: { credentials: exchange.credentials },
          gateway: { hosts: exchange.hosts },
        })("live", account, 0, new Set(), shard, picked).gateway.balance()
      expect(await cashWith({ KALSHI_TRADE_SUBACCOUNT: "3" })).toBe(5_000_000)
      expect(await cashWith({})).toBe(exchange.floor.cash)
      expect(await cashWith({}, CRYPTO_SHARD, 3)).toBe(5_000_000)
      const named = { KALSHI_TRADE_SUBACCOUNT: "3" }
      expect(await cashWith(named, CRYPTO_SHARD, 0)).toBe(exchange.floor.cash)
      exchange.floor.deposit(7_000_000, 5)
      expect(await cashWith({}, 5)).toBe(7_000_000)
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
    expect(() => open("live", account, 0, new Set(), CRYPTO_SHARD)).toThrow(
      "needs the real prices"
    )
    expect(() => open("paper", account, 0, new Set(), CRYPTO_SHARD)).toThrow(
      "needs the real prices"
    )
    expect(() => open("demo", account, 0, new Set(), CRYPTO_SHARD)).toThrow(
      "KALSHI_DEMO_API_KEY_ID"
    )
  })
})
