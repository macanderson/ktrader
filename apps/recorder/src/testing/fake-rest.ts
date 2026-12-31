/** What Kalshi's REST API says about markets, minute prices and trades, for tests of the nightly check. */
import type { Print } from "@ktrader/core"
import type { KalshiRest } from "@ktrader/kalshi/rest"
import type { Row } from "@ktrader/kalshi/wire"

import { MINUTE } from "../format"

export interface FakeMarket {
  ticker: string
  openTs: number
  closeTs: number
  result?: "yes" | "no"
  /** When each trade happened, and how many contracts in hundredths. */
  trades: { ts: number; qty: number }[]
}

export interface FakeRest {
  rest: Pick<KalshiRest, "list" | "candles" | "trades">
  /** The markets Kalshi lists, by family. Change them to change what Kalshi says. */
  markets: Map<string, FakeMarket[]>
  /** Every call, such as "list KXBTC15M" or "trades KXBTC15M-A". */
  calls: string[]
  /** Calls that start with one of these fail. */
  failing: Set<string>
}

type Rest = FakeRest["rest"]

export function fakeRest(listed: Record<string, FakeMarket[]>): FakeRest {
  const markets = new Map(Object.entries(listed))
  const calls: string[] = []
  const failing = new Set<string>()
  const called = (call: string): void => {
    calls.push(call)
    for (const start of failing)
      if (call.startsWith(start))
        throw new Error(`Kalshi answered 503 to ${call.split(" ")[0] ?? ""}`)
  }
  const find = (ticker: string): FakeMarket | undefined =>
    [...markets.values()].flat().find((market) => market.ticker === ticker)

  const list: Rest["list"] = (path, field, { query, max } = {}) => {
    const family = String(query?.series_ticker)
    called(`list ${family}`)
    if (path !== "/markets" || field !== "markets")
      throw new Error(`unexpected list of ${path}`)
    const [least, most] = [query?.min_close_ts, query?.max_close_ts].map(Number)
    const rows = (markets.get(family) ?? [])
      .filter(
        ({ closeTs }) =>
          closeTs / 1_000 >= (least ?? -Infinity) &&
          closeTs / 1_000 <= (most ?? Infinity)
      )
      .map((market): Row => ({
        ticker: market.ticker,
        open_time: new Date(market.openTs).toISOString(),
        close_time: new Date(market.closeTs).toISOString(),
        status: market.result ? "finalized" : "active",
        volume_fp: (
          market.trades.reduce((sum, { qty }) => sum + qty, 0) / 100
        ).toFixed(2),
        result: market.result ?? "",
      }))
    return Promise.resolve(rows.slice(0, max))
  }

  const candles: Rest["candles"] = (tickers, { fromTs, toTs, minutes }) => {
    called(`candles ${tickers.length} ${new Date(fromTs).toISOString()}`)
    if (minutes !== 1) throw new Error("the nightly check reads minute prices")
    return Promise.resolve(
      new Map(
        tickers.map((ticker) => {
          const byMinute = new Map<number, number>()
          for (const { ts, qty } of find(ticker)?.trades ?? []) {
            const endTs = Math.floor(ts / MINUTE) * MINUTE + MINUTE
            if (endTs > fromTs && endTs <= toTs)
              byMinute.set(endTs, (byMinute.get(endTs) ?? 0) + qty)
          }
          return [
            ticker,
            [...byMinute].map(([endTs, qty]) => ({
              endTs,
              bid: null,
              ask: null,
              price: null,
              qty,
            })),
          ]
        })
      )
    )
  }

  const trades: Rest["trades"] = (
    ticker,
    { fromTs = -Infinity, toTs = Infinity }
  ) => {
    called(`trades ${ticker}`)
    return Promise.resolve(
      (find(ticker)?.trades ?? [])
        .filter(({ ts }) => ts >= fromTs && ts <= toTs)
        .map(({ ts, qty }, i): Print => ({
          id: `${ticker}-${i}`,
          ticker,
          ts,
          price: 5_000,
          qty,
          taker: "yes",
          block: false,
        }))
    )
  }

  return { rest: { list, candles, trades }, markets, calls, failing }
}
