import { describe, expect, it } from "vitest"

import {
  checkVenue,
  checkVenueName,
  FORBIDDEN_SOURCES,
  forbiddenIn,
  ForbiddenSourceError,
  VENUES,
} from "./sources"

describe("price sources", () => {
  it("allows Kraken and Bitstamp and nobody else", () => {
    expect(VENUES).toEqual(["kraken", "bitstamp"])
    expect(checkVenue("kraken", "wss://ws.kraken.com/v2")).toBe("kraken")
    expect(checkVenue("bitstamp", "wss://ws.bitstamp.net")).toBe("bitstamp")
    expect(() => checkVenue("binance", "wss://stream.binance.com")).toThrow(
      "Only kraken and bitstamp are allowed"
    )
  })

  it.each([
    ["coinbase", "wss://ws-feed.exchange.coinbase.com"],
    ["Coinbase", "wss://advanced-trade-ws.coinbase.com"],
    ["gemini", "wss://api.gemini.com/v1/marketdata/btcusd"],
    ["crypto.com", "wss://stream.crypto.com/exchange/v1/market"],
    ["cryptocom", "wss://example.test"],
    ["bullish", "wss://api.exchange.bullish.com"],
  ])("refuses %s", (name, url) => {
    expect(() => checkVenue(name, url)).toThrow(ForbiddenSourceError)
    expect(() => checkVenue(name, url)).toThrow("must never be recorded")
    expect(() => checkVenueName(name)).toThrow(ForbiddenSourceError)
  })

  it("refuses an allowed name that points at a forbidden address", () => {
    expect(() =>
      checkVenue("kraken", "wss://ws-feed.exchange.coinbase.com")
    ).toThrow("Prices from coinbase must never be recorded")
  })

  it("finds a forbidden source inside any text", () => {
    expect(forbiddenIn("wss://API.GEMINI.com")).toBe("gemini")
    expect(forbiddenIn("wss://ws.kraken.com/v2")).toBeNull()
    expect(FORBIDDEN_SOURCES).toEqual(
      expect.arrayContaining(["coinbase", "gemini", "crypto.com", "bullish"])
    )
  })
})
