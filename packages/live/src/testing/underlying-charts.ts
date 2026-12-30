/**
 * Charts as Kalshi draws them of the events of an underlying, with made-up prices. For
 * the tests of `jobs/underlying-values.ts` and of whoever reads what it saved.
 */
import { isTrading } from "@ktrader/core/trading-hours"
import { KalshiError } from "@ktrader/kalshi/rest"
import type { KalshiRest } from "@ktrader/kalshi/rest"
import { UNDERLYING_CHARTS } from "@ktrader/kalshi/underlying-charts"
import type { UnderlyingChart } from "@ktrader/kalshi/underlying-charts"
import { chartEventsOf } from "@ktrader/kalshi/underlying-events"
import type { ChartEvent } from "@ktrader/kalshi/underlying-events"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const DAY = 24 * 60 * MINUTE

/** The price in the second that begins at `ts`: another one every second. */
export const priceAt = (ts: number): number => 100 + ((ts / SECOND) % 977) / 100

export interface FakeCharts {
  rest: Pick<KalshiRest, "read">
  /** Every event that was asked for, in this order. */
  asked: string[]
}

export interface FakeChartsRequest {
  now: () => number
  /** Kalshi has nothing from before. */
  since: number
  /** What it says to an event instead of a chart. Undefined: it draws the chart. */
  instead?: (ticker: string) => unknown
}

const eventOf = (
  ticker: string,
  now: number
): { row: UnderlyingChart; event: ChartEvent } | null => {
  const series = ticker.split("-")[0]
  const row = UNDERLYING_CHARTS.find(
    ({ seconds, minutes }) =>
      seconds === series || minutes.ticker.split("-")[0] === series
  )
  if (!row) return null
  const today = Math.floor(now / DAY) * DAY
  for (let day = today + DAY; day > today - 100 * DAY; day -= DAY) {
    const event = chartEventsOf(row, day).find((one) => one.ticker === ticker)
    if (event) return { row, event }
  }
  return null
}

/** Draws every event in full up to now, also in hours without trading, and answers 404 to a ticker it does not know. */
export function fakeCharts({
  now,
  since,
  instead,
}: FakeChartsRequest): FakeCharts {
  const asked: string[] = []
  return {
    asked,
    rest: {
      read: (_path, { params } = {}) => {
        const ticker = String(params?.event_ticker)
        asked.push(ticker)
        const other = instead?.(ticker)
        if (other instanceof Error) return Promise.reject(other)
        if (other !== undefined)
          return Promise.resolve(other as Record<string, unknown>)
        const found = eventOf(ticker, now())
        if (!found)
          return Promise.reject(new KalshiError("not found", 404, "not_found"))
        const { row, event } = found
        const everyMs = event.draws === "seconds" ? SECOND : MINUTE
        const length = event.closeTs - event.fromTs
        // A chart that only shows the hour before the request is empty once the market has closed.
        const isLive = row.isLiveOnly && everyMs === SECOND
        const isEmpty = isLive && !isTrading(row.tradingHours, now())
        const to = isLive ? now() : event.closeTs
        const from = isEmpty ? to : Math.max(to - length, since)
        const timeseries: { t: number; v: number }[] = []
        for (
          let t = Math.ceil(from / everyMs) * everyMs;
          t < Math.min(to, now());
          t += everyMs
        )
          timeseries.push({ t, v: priceAt(t + everyMs - SECOND) })
        return Promise.resolve({
          live_data: {
            type: "commodity",
            details: {
              asset: row.id,
              interval: everyMs === SECOND ? "1s" : "1m",
              timeseries,
            },
          },
        })
      },
    },
  }
}
