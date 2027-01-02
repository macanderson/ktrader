/** Made-up markets for browser tests, in place of Kalshi and Kraken: the same for every run. */
import { STANDARD_FEES } from "@ktrader/core/risk/account"
import { CENT, qtyFromContracts } from "@ktrader/core/units"
import { coinOfTicker } from "@ktrader/kalshi/coins"
import { closeOf, strikeInTicker } from "@ktrader/kalshi/tickers"

import { createMarketsReader, type MarkSources } from "./marks"

const QUARTER_MS = 900_000

/**
 * What each coin costs, and the price to beat of its 15-minute contracts: a little below.
 * Bitcoin stands where the signal lines of the tests' scenes saw it (`e2e/bot-samples.ts`).
 */
const SPOT: Readonly<Record<string, number>> = {
  BTC: 88_420,
  ETH: 1_503.6,
  SOL: 61.15,
  XRP: 1.0525,
  DOGE: 0.1002,
}
const BELOW = 1.0024

const level = (cents: number, contracts: number) => ({
  price: cents * CENT,
  qty: qtyFromContracts(contracts),
})

/** Every market of a coin is known, with one book for all of them. A market of anything else is not. */
export const SAMPLE_MARK_SOURCES: MarkSources = {
  specs: async (tickers) =>
    tickers.flatMap((ticker) => {
      const coin = coinOfTicker(ticker)
      const closeTs = closeOf(ticker)
      if (coin === null || closeTs === null) return []
      const told = strikeInTicker(ticker)
      const spot = SPOT[coin.id] ?? 20
      return {
        ticker,
        kind: told ? "above" : "updown",
        openTs: closeTs - QUARTER_MS,
        closeTs,
        floorStrike: told?.floor ?? Math.round((spot / BELOW) * 100) / 100,
        capStrike: null,
        floorInclusive: told === null,
        fees: STANDARD_FEES,
      }
    }),
  books: async (tickers) =>
    tickers.map((ticker) => ({
      ticker,
      ts: 0,
      ...(coinOfTicker(ticker) === null
        ? { bids: [], asks: [] }
        : {
            bids: [level(61, 300), level(60, 500), level(55, 1_200)],
            asks: [level(63, 200), level(64, 400)],
          }),
    })),
  prices: async (coins) =>
    new Map(
      coins.flatMap((coin) => (coin in SPOT ? [[coin, SPOT[coin]!]] : []))
    ),
}

export const sampleMarkets = createMarketsReader(SAMPLE_MARK_SOURCES)
