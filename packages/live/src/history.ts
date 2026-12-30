/**
 * A coin by the minute, for the forecast of how far it may still move.
 * Bitcoin unless another coin is named.
 *
 * The last day comes from the official index: these contracts settle on it, and
 * its charts show how lively every minute was. Bitstamp and Kraken fill in the
 * day before, and the hours that Kalshi has no chart for.
 */
import type { SourceStatus } from "@ktrader/core"
import type { MinuteClose } from "@ktrader/core/pricing/volatility"
import { tradingSince } from "@ktrader/core/trading-hours"
import { loadMinuteHistory } from "@ktrader/feeds/history"
import { createIndexHistory } from "@ktrader/kalshi/chart"
import { BITCOIN } from "@ktrader/kalshi/coins"
import type { Coin } from "@ktrader/kalshi/coins"
import type { KalshiRest } from "@ktrader/kalshi/rest"

const HOUR = 3_600_000
/** The forecast looks back a day of trading. The rest is for a chart that comes late. */
const HOURS = 26

export interface MinuteHistory {
  /** Oldest first. */
  closes: MinuteClose[]
  statuses: SourceStatus[]
}

/** The last hours of any coin, Bitcoin's unless another is named. Keep the result: it keeps one reader for each coin. */
export function createMinuteHistories(
  rest: Pick<KalshiRest, "read">,
  loadExchanges: typeof loadMinuteHistory = loadMinuteHistory
): (now: number, coin?: Coin) => Promise<MinuteHistory> {
  const readers = new Map<string, (now: number) => Promise<MinuteHistory>>()
  return (now, coin = BITCOIN) => {
    const read =
      readers.get(coin.id) ?? createMinuteHistory(rest, loadExchanges, coin)
    readers.set(coin.id, read)
    return read(now)
  }
}

/** Keep the result: it remembers the charts that no longer change. */
export function createMinuteHistory(
  rest: Pick<KalshiRest, "read">,
  loadExchanges: typeof loadMinuteHistory = loadMinuteHistory,
  coin: Coin = BITCOIN
): (now: number) => Promise<MinuteHistory> {
  const readIndex = createIndexHistory(rest, coin)
  const { pair, tradingHours } = coin

  /** The exchanges send two days unless asked for more, which a price with closed nights needs. */
  const readExchanges = async (
    now: number,
    hours: number
  ): ReturnType<typeof loadMinuteHistory> =>
    pair === null
      ? { closes: [], statuses: [] }
      : loadExchanges({
          now,
          ...(coin !== BITCOIN && { symbol: pair }),
          ...(tradingHours !== "always" && { minutes: hours * 60 }),
        })

  return async (now) => {
    const since = tradingSince(tradingHours, now, HOURS * HOUR)
    const hours = Math.ceil((now - since) / HOUR)
    const [exchanges, official] = await Promise.all([
      readExchanges(now, hours),
      readIndex(now, hours),
    ])
    const minutes = new Map<number, MinuteClose>()
    for (const { ts, close } of exchanges.closes) minutes.set(ts, { ts, close })
    for (const minute of official.minutes) minutes.set(minute.ts, minute)
    const status: SourceStatus = {
      id: "index-history",
      label: `Official index, last ${hours} hours`,
      okTs: official.minutes.length > 0 ? now : null,
      error:
        official.failed > 0
          ? "Kalshi's chart is missing for some of the hours, so exchange prices stand in."
          : null,
    }
    return {
      closes: [...minutes.values()].sort((a, b) => a.ts - b.ts),
      statuses: [...exchanges.statuses, status],
    }
  }
}
