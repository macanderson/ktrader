/**
 * Kalshi's public API as the jobs find it behind an address that strangers use too: made-up
 * finished markets of any series, and `isRefused` says which requests get "too many
 * requests" instead. For tests of how the jobs catch up, with the real client on top.
 */
import { BITCOIN_15M } from "@ktrader/kalshi/coins"
import { closeOf, formatMarket } from "@ktrader/kalshi/tickers"

import { fakeCharts } from "./fake-charts"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const WINDOW = 15 * MINUTE
/** Kalshi's archive begins long before anything that a test asks for. */
const ARCHIVED = new Date(0).toISOString()
/** What a request costs, by the end of its address. The others cost 10. */
const COSTS: Record<string, number> = {
  "/markets": 100,
  "/markets/candlesticks": 50,
}

export interface Request {
  ts: number
  path: string
  /** The series that it was about, as far as the address tells. */
  series: string
  tokens: number
  isRefused: boolean
}

export interface BusyKalshi {
  fetch: typeof globalThis.fetch
  /** Every request that came in, the refused ones too. */
  requests: Request[]
}

const price = (ts: number): number => 50_000 + 300 * Math.sin(ts / 2.3e6)

export function busyKalshi({
  isRefused,
  levels = 2,
}: {
  /** Asked for every request, with how many came before it. */
  isRefused: (before: number) => boolean
  /** Price levels of an hour. */
  levels?: number
}): BusyKalshi {
  const requests: Request[] = []

  const isShort = (series: string): boolean => series.endsWith("15M")
  /** The windows of a series that nobody follows are named like Bitcoin's. */
  const windowAt = (series: string, closeTs: number): string =>
    formatMarket({
      series: BITCOIN_15M.series,
      closeTs,
      strike: { kind: "updown" },
    }).replace(BITCOIN_15M.series, series)
  const tickersAt = (series: string, closeTs: number): string[] =>
    isShort(series)
      ? [windowAt(series, closeTs)]
      : Array.from({ length: levels }, (_, i) =>
          formatMarket({
            series,
            closeTs,
            strike: { kind: "above", floor: 49_999.99 + i * 100 },
          })
        )

  const market = (ticker: string) => {
    const series = ticker.replace(/-.*$/, "")
    const closeTs = closeOf(ticker) ?? 0
    const openTs = closeTs - (isShort(series) ? WINDOW : HOUR)
    const level = Number(/-T([\d.]+)$/.exec(ticker)?.[1] ?? price(openTs))
    return {
      ticker,
      event_ticker: ticker.slice(0, ticker.lastIndexOf("-")),
      title: ticker,
      yes_sub_title: "",
      open_time: new Date(openTs).toISOString(),
      close_time: new Date(closeTs).toISOString(),
      floor_strike: level,
      status: "finalized",
      result: price(closeTs) >= level ? "yes" : "no",
      volume_fp: "100.00",
      open_interest_fp: "10.00",
      yes_bid_dollars: "0.4900",
      yes_bid_size_fp: "1.00",
      yes_ask_dollars: "0.5100",
      yes_ask_size_fp: "1.00",
      last_price_dollars: "0.5000",
    }
  }

  const marketsOf = (query: URLSearchParams): string[] => {
    const tickers = query.get("tickers")
    if (tickers) return tickers.split(",")
    const event = query.get("event_ticker")
    if (event)
      return tickersAt(event.replace(/-.*$/, ""), closeOf(`${event}-T1`) ?? 0)
    const series = query.get("series_ticker") ?? ""
    const step = isShort(series) ? WINDOW : HOUR
    const [from = 0, to = 0] = ["min_close_ts", "max_close_ts"].map(
      (name) => Number(query.get(name)) * SECOND
    )
    const found: string[] = []
    for (let ts = Math.ceil(from / step) * step; ts <= to; ts += step)
      found.push(...tickersAt(series, ts))
    return found
  }

  const flat = (dollars: string) => ({
    open_dollars: dollars,
    high_dollars: dollars,
    low_dollars: dollars,
    close_dollars: dollars,
  })
  const candles = (from: number, to: number) => {
    const rows = []
    for (let end = from; end <= to; end += 60)
      rows.push({
        end_period_ts: end,
        yes_bid: flat("0.4900"),
        yes_ask: flat("0.5100"),
        price: flat("0.5000"),
        volume_fp: "5.00",
      })
    return rows
  }

  const answer = async (path: string, query: URLSearchParams) => {
    const [, kind, name = ""] =
      /^\/(series|live_data\/events)\/([\w-]+)$/.exec(path) ?? []
    if (kind === "series")
      return {
        series: {
          ticker: name,
          title: name,
          fee_type: "quadratic",
          fee_multiplier: 1,
        },
      }
    if (kind)
      return fakeCharts(Date.now(), price).read(path, {
        params: { event_ticker: name },
      })
    if (path === "/historical/cutoff")
      return { market_settled_ts: ARCHIVED, trades_created_ts: ARCHIVED }
    if (path === "/markets")
      return { markets: marketsOf(query).map(market), cursor: "" }
    const rows = candles(
      Number(query.get("start_ts")),
      Number(query.get("end_ts"))
    )
    return {
      markets: (query.get("market_tickers") ?? "").split(",").map((ticker) => ({
        market_ticker: ticker,
        candlesticks: rows,
      })),
    }
  }

  return {
    requests,
    fetch: async (input) => {
      const url = new URL(input instanceof Request ? input.url : input)
      const path = url.pathname.replace("/trade-api/v2", "")
      const about =
        ["series_ticker", "event_ticker", "tickers", "market_tickers"]
          .map((name) => url.searchParams.get(name))
          .find((value) => value !== null) ?? path.split("/").at(-1)
      const refused = isRefused(requests.length)
      const tokens = COSTS[path] ?? 10
      requests.push({
        ts: Date.now(),
        path,
        series: about?.replace(/-.*$/, "") ?? "",
        tokens,
        isRefused: refused,
      })
      if (refused)
        return Response.json(
          { error: { code: "too_many_requests" } },
          { status: 429 }
        )
      return Response.json(await answer(path, url.searchParams), {
        headers: { "x-ratelimit-cost": String(tokens) },
      })
    },
  }
}
