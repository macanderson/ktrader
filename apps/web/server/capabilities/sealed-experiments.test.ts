import { expect, it } from "vitest"

import { isSealedForAgents } from "./sealed-experiments"

it.each([
  ["Kalshi KXBTC15M minute bars", "2026-12-06", true],
  ["Kalshi KXBTC15M minute bars", "2026-12-05", false],
  ["Kalshi KXBTC15M minute bars", null, true],
  ["15-minute minute bars of BTC, ETH and SOL", "2026-12-29", true],
  ["15-minute minute bars of ETH and SOL", "2026-12-29", false],
  ["Kalshi KXBTCD hourly ladder", "2026-12-29", false],
])("%s up to %s: %s", (source, to, isSealed) => {
  expect(isSealedForAgents({ source, from: "2026-03-01", to })).toBe(isSealed)
})
