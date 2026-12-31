/** Reads the coins of the bar for the server: Kalshi's contracts, Kraken's prices and the bots' newest odds. */
import { loadKrakenPrices } from "@ktrader/feeds/kraken-prices"
import { KalshiRest } from "@ktrader/kalshi/rest"
import { currentWindow } from "@ktrader/kalshi/tickers"
import { logError } from "../../server/log"

import { BAR_SERIES, type CoinNow, upOdds } from "./model"

type Market = Pick<CoinNow, "bid" | "ask">

export interface CoinSources {
  /** The best prices of one market. */
  market: (eventTicker: string, ticker: string) => Promise<Market>
  /** Dollars by coin. */
  prices: (coins: readonly string[]) => Promise<ReadonlyMap<string, number>>
}

/** Every open page asks every two seconds, and they share one answer for so long. */
const SHARED_MS = 1_500

type Read = Omit<CoinNow, "up" | "by"> & { ticker: string | null }

/** One that keeps its last answer for `SHARED_MS`. A source that fails leaves its numbers out. */
export function createCoinReader({ market, prices }: CoinSources) {
  let last: { ts: number; answer: Promise<Read[]> } | null = null

  const read = async (now: number): Promise<Read[]> => {
    const failed = (what: string) => (error: unknown) => {
      logError(`reading ${what} for the bar`, error)
      return null
    }
    const [dollars, ...markets] = await Promise.all([
      prices(BAR_SERIES.map(({ coin }) => coin.id)).catch(failed("prices")),
      ...BAR_SERIES.map((of) => {
        const open = currentWindow(now, of)
        return open === null
          ? null
          : market(open.eventTicker, open.ticker).catch(failed(open.ticker))
      }),
    ])
    return BAR_SERIES.map((of, at) => {
      const open = currentWindow(now, of)
      const quote = markets[at] ?? null
      return {
        ...{ series: of.series, id: of.coin.id, name: of.coin.name },
        ticker: open?.ticker ?? null,
        closeTs: open?.closeTs ?? null,
        price: dollars?.get(of.coin.id) ?? null,
        bid: quote?.bid ?? null,
        ask: quote?.ask ?? null,
        isUnread: open !== null && quote === null,
      }
    })
  }

  return async (
    now: number,
    turns: Parameters<typeof upOdds>[1]
  ): Promise<CoinNow[]> => {
    if (last === null || now - last.ts >= SHARED_MS)
      last = { ts: now, answer: read(now) }
    return (await last.answer).map(({ ticker, ...coin }) => ({
      ...coin,
      up: ticker === null ? null : upOdds(ticker, turns),
      by: "ktrader",
    }))
  }
}

const rest = new KalshiRest()

export const readCoins = createCoinReader({
  async market(eventTicker, ticker) {
    const { markets } = await rest.event(eventTicker)
    const quote = markets.find(({ spec }) => spec.ticker === ticker)?.quote
    return { bid: quote?.bid ?? null, ask: quote?.ask ?? null }
  },
  prices: (coins) => loadKrakenPrices(coins),
})
