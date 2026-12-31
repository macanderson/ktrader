/**
 * What Kalshi's public API answers about finished markets, made up from the clock: the
 * bytes that `bulkRest` reads. For a test that counts requests, and for a process of its
 * own, which has no stand-in to be handed.
 */
import type { MarketSpec } from "@ktrader/core"
import { upDownOf } from "@ktrader/kalshi/coins"
import { parseEvent, parseMarket, windowMs } from "@ktrader/kalshi/tickers"

import { fakeCharts } from "./fake-charts"
import { hourSpecs, windowSpec } from "./specs"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const DAY = 86_400_000
/** What a request costs at the real one, by the end of its address. The others cost 10. */
const TOKENS: Record<string, number> = {
  "/markets": 100,
  "/markets/candlesticks": 50,
}

export interface Asked {
  ts: number
  path: string
  tokens: number
}

export interface KalshiAnswers {
  fetch: typeof globalThis.fetch
  /** Every request, in the order they came in. */
  asked: Asked[]
}

/** A price that never stands still and always comes back. */
export const wave = (ts: number): number =>
  50_000 + 300 * Math.sin(ts / 2.3e6) + 40 * Math.sin(ts / 97_000)

export function kalshiAnswers({
  now = Date.now,
  price = wave,
  strikes = 200,
}: {
  now?: () => number
  /** What the coin of every series costs. */
  price?: (ts: number) => number
  /** Price levels of an hour, $100 apart. */
  strikes?: number
} = {}): KalshiAnswers {
  const asked: Asked[] = []

  const levels = (closeTs: number): MarketSpec[] =>
    hourSpecs({
      closeTs,
      count: strikes,
      lowest: Math.round(price(closeTs) / 100 - strikes / 2) * 100,
    }).filter(({ kind }) => kind === "above")

  const listed = (query: URLSearchParams): MarketSpec[] => {
    const hour = parseEvent(query.get("event_ticker") ?? "")
    if (hour) return levels(hour.closeTs)
    return (query.get("tickers") ?? "").split(",").flatMap((ticker) => {
      const of = upDownOf(ticker.replace(/-.*$/, ""))
      const closeTs = parseMarket(ticker)?.closeTs
      if (!of || closeTs === undefined) return []
      const openTs = closeTs - windowMs(of)
      const floorStrike = Math.round(price(openTs) * 100) / 100
      return [windowSpec(openTs, { floorStrike }, of)]
    })
  }

  const marketRow = (spec: MarketSpec) => {
    const isOver = now() > spec.closeTs + 2 * SECOND
    const isUp = price(spec.closeTs) >= (spec.floorStrike ?? 0)
    return {
      ticker: spec.ticker,
      event_ticker: spec.eventTicker,
      title: spec.title,
      yes_sub_title: "",
      open_time: new Date(spec.openTs).toISOString(),
      close_time: new Date(spec.closeTs).toISOString(),
      floor_strike: spec.floorStrike,
      status: isOver ? "finalized" : "active",
      result: isOver ? (isUp ? "yes" : "no") : "",
      volume_fp: "100.00",
      open_interest_fp: "10.00",
      yes_bid_dollars: "0.0000",
      yes_bid_size_fp: "0.00",
      yes_ask_dollars: "1.0000",
      yes_ask_size_fp: "0.00",
      last_price_dollars: "0.5000",
    }
  }

  /** Bids and offers a cent around the odds that the price itself gives, a little too sure of themselves. */
  const candles = (ticker: string, from: number, to: number) => {
    const market = parseMarket(ticker)
    const of = upDownOf(ticker.replace(/-.*$/, ""))
    if (!market) return []
    const { closeTs, strike } = market
    const floor =
      of || strike.kind !== "above"
        ? price(closeTs - (of ? windowMs(of) : 60 * MINUTE))
        : strike.floor
    const rows = []
    for (let end = from; end <= to; end += MINUTE) {
      const left = Math.max(1, (closeTs - end) / MINUTE)
      const gap = (price(end) - floor) / (12 * Math.sqrt(left))
      const middle = Math.round(100 / (1 + Math.exp(-1.7 * gap)))
      const cents = Math.min(98, Math.max(2, middle))
      const flat = (value: number) => {
        const dollars = (value / 100).toFixed(4)
        return {
          open_dollars: dollars,
          high_dollars: dollars,
          low_dollars: dollars,
          close_dollars: dollars,
        }
      }
      rows.push({
        end_period_ts: end / SECOND,
        yes_bid: flat(cents - 1),
        yes_ask: flat(cents + 1),
        price: flat(cents),
        volume_fp: "5.00",
      })
    }
    return rows
  }

  const answer = async (path: string, query: URLSearchParams) => {
    const [, series] = /^\/series\/(\w+)$/.exec(path) ?? []
    if (series)
      return {
        series: {
          ticker: series,
          title: series,
          fee_type: "quadratic",
          fee_multiplier: 1,
        },
      }
    const [, event] = /^\/live_data\/events\/([\w-]+)$/.exec(path) ?? []
    if (event) {
      const params = { event_ticker: event }
      return fakeCharts(now(), price).read(path, { params })
    }
    switch (path) {
      case "/historical/cutoff": {
        const ts = new Date(now() - 60 * DAY).toISOString()
        return { market_settled_ts: ts, trades_created_ts: ts }
      }
      case "/markets":
        return { markets: listed(query).map(marketRow), cursor: "" }
      case "/markets/candlesticks": {
        const [from, to] = ["start_ts", "end_ts"].map(
          (name) => Number(query.get(name)) * SECOND
        )
        const tickers = (query.get("market_tickers") ?? "").split(",")
        return {
          markets: tickers.map((ticker) => ({
            market_ticker: ticker,
            candlesticks: candles(ticker, from ?? 0, to ?? 0),
          })),
        }
      }
      default:
        return null
    }
  }

  return {
    asked,
    fetch: async (input) => {
      const url = new URL(input instanceof Request ? input.url : input)
      const path = url.pathname.replace("/trade-api/v2", "")
      const tokens = TOKENS[path] ?? 10
      asked.push({ ts: now(), path, tokens })
      const body = await answer(path, url.searchParams)
      return Response.json(body ?? { error: { code: "not_found" } }, {
        status: body ? 200 : 404,
        headers: { "x-ratelimit-cost": String(tokens) },
      })
    },
  }
}
