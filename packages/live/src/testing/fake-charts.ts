import type { KalshiRest } from "@ktrader/kalshi/rest"
import { parseEvent } from "@ktrader/kalshi/tickers"

const SECOND = 1_000
/** Points in a chart, one a second. */
const POINTS = 3 * 3_600

/**
 * Kalshi's charts of an index that costs `price(ts)`, for hourly events up to `now`.
 * `missing` picks the closing times whose chart does not load.
 */
export function fakeCharts(
  now: number,
  price: (ts: number) => number,
  missing: (closeTs: number) => boolean = () => false
): Pick<KalshiRest, "read"> {
  /** What a chart shows for the second that starts at `t`: the mean of 60 prices in whole cents. */
  const average = (t: number): number => {
    let cents = 0
    for (let ago = 0; ago < 60; ago++)
      cents += Math.round(price(t + SECOND - ago * SECOND) * 100)
    return cents / 6_000
  }
  return {
    read: (_, { params } = {}) => {
      const closeTs = parseEvent(params?.event_ticker ?? "")?.closeTs ?? NaN
      if (missing(closeTs)) return Promise.reject(new Error("No answer."))
      const end = Math.min(closeTs, now) - SECOND
      const timeseries = Array.from({ length: POINTS }, (_, i) => {
        const t = end - (POINTS - 1 - i) * SECOND
        return { t, v: average(t) }
      })
      return Promise.resolve({
        live_data: { details: { maturity_ts_ms: closeTs, timeseries } },
      })
    },
  }
}
