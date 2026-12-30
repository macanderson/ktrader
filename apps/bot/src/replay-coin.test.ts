/**
 * The replay of finished markets works for another coin than Bitcoin. An engine only
 * has odds for markets of its own coin, and it only takes the readings of that coin.
 */
import type { MarketBars } from "@ktrader/core"
import { PRICE_ONE } from "@ktrader/core"
import { expect, it } from "vitest"

import { feedOf } from "./testing/replay-feed"
import { madeUpDays, MINUTE } from "./testing/replay-markets"
import { engineWithOdds } from "./testing/replay-odds"

const { traded } = madeUpDays({ seed: 1, windows: 1 })
const ethers = traded.map((market): MarketBars => ({
  ...market,
  ticker: `KXETH15M-${market.ticker}`,
  coin: "ETH",
}))

/** The odds that the engine says ten seconds after each minute of the only window. */
function oddsSeen(markets: readonly MarketBars[]): (number | null)[] {
  const [market] = markets
  if (!market) throw new Error("There is no market to replay.")
  const engine = engineWithOdds(markets, () => [], market.openTs)
  const arrivals = feedOf(markets)
  let next = 0
  return Array.from({ length: 13 }, (_, i) => {
    const at = market.openTs + (i + 1) * MINUTE + 10_000
    for (; (arrivals[next]?.at ?? Infinity) <= at; next++) {
      const arrival = arrivals[next]
      if (arrival) engine.push(arrival.event)
    }
    return engine.view(market.ticker, at)?.model ?? null
  })
}

it("gives the markets of another coin the odds of their own bars", () => {
  const [market] = ethers
  // A bar without odds says 0, and there the engine has none either.
  const expected = Array.from(market?.odds.slice(0, 13) ?? [], (odds) =>
    odds === 0 ? null : odds / PRICE_ONE
  )
  expect(expected.filter((odds) => odds !== null).length).toBeGreaterThan(5)
  expect(oddsSeen(ethers)).toEqual(expected)
})

it("still gives Bitcoin's markets theirs", () => {
  expect(oddsSeen(traded)).toEqual(oddsSeen(ethers))
})
