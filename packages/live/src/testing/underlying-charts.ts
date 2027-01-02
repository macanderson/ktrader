/**
 * Charts as Kalshi draws them of the events of an underlying, with made-up prices. For
 * the tests of `jobs/underlying-values.ts` and of whoever reads what it saved.
 */
import { tradingStretches } from "@ktrader/core/trading-hours"
import { KalshiError } from "@ktrader/kalshi/rest"
import type { KalshiRest } from "@ktrader/kalshi/rest"
import { UNDERLYING_CHARTS } from "@ktrader/kalshi/underlying-charts"
import type { UnderlyingChart } from "@ktrader/kalshi/underlying-charts"
import {
  chartEventsOf,
  runningEventOf,
} from "@ktrader/kalshi/underlying-events"
import type { ChartEvent } from "@ktrader/kalshi/underlying-events"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const QUARTER = 15 * MINUTE
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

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
  /** How much is missing at the end of an event's chart, in ms. */
  lacks?: (ticker: string) => number
  /** Whether it draws another price for an event, as it did for some weeks in the daily charts of metals. */
  isAnother?: (ticker: string) => boolean
  /** What a chart with a value every `everyMs` draws at a moment in place of the price. Null: nothing. Undefined: the price. */
  drawn?: (ts: number, everyMs: number) => number | null | undefined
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
  if (runningEventOf(row, now) === ticker) {
    const closeTs = (Math.floor(now / QUARTER) + 1) * QUARTER
    const fromTs = closeTs - HOUR
    return {
      row,
      event: {
        ticker,
        draws: "seconds",
        fromTs,
        closeTs,
        readyTs: fromTs,
        goneTs: Infinity,
      },
    }
  }
  const today = Math.floor(now / DAY) * DAY
  for (let day = today + DAY; day > today - 100 * DAY; day -= DAY) {
    const event = chartEventsOf(row, day).find((one) => one.ticker === ticker)
    if (event) return { row, event }
  }
  return null
}

/** The moments of which a chart has a value, from the first to the last. */
const everyFrom = (from: number, to: number, everyMs: number): number[] => {
  const first = Math.ceil(from / everyMs) * everyMs
  const count = Math.max(0, Math.ceil((to - first) / everyMs))
  return Array.from({ length: count }, (_, i) => first + i * everyMs)
}

/**
 * A chart that shows the hour before the request, whatever event of the day is asked for
 * (`isLiveOnly`). It goes up to the close. After that it also has the closing value, which
 * comes a second later and is still there when the rest has gone.
 */
function liveTimes(row: UnderlyingChart, event: ChartEvent, now: number) {
  const day = Math.floor(event.closeTs / DAY) * DAY
  const stretches = tradingStretches(row.tradingHours, day, day + DAY)
  const close = stretches.at(-1)?.[1] ?? day
  const closing = close + SECOND
  return [
    ...everyFrom(now - HOUR, Math.min(now, close), SECOND),
    ...(closing < now ? [closing] : []),
  ]
}

/** Draws every event in full up to now, also in hours without trading, and answers 404 to a ticker it does not know. */
export function fakeCharts({
  now,
  since,
  instead,
  lacks,
  isAnother,
  drawn,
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
        const times =
          row.isLiveOnly && everyMs === SECOND
            ? liveTimes(row, event, now())
            : everyFrom(event.fromTs, Math.min(event.closeTs, now()), everyMs)
        const apart = isAnother?.(ticker) ? 0.05 : 0
        const timeseries = times
          .filter((t) => t >= since)
          .filter((t) => !lacks || t < event.closeTs - lacks(ticker))
          .map((t) => {
            const last = t + everyMs - SECOND
            const other = drawn?.(last, everyMs)
            return { t, v: other === undefined ? priceAt(last) + apart : other }
          })
          .filter(({ v }) => v !== null)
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
