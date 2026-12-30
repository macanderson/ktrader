import type { KalshiRest } from "@ktrader/kalshi/rest"
import { closeOf } from "@ktrader/kalshi/tickers"

const SECOND = 1_000
/** Points in a chart, one a second. */
const POINTS = 3 * 3_600

/**
 * Kalshi's charts of an index that costs `price(ts)`, for hourly events up to `now`,
 * of whichever series is asked for. `missing` picks the closing times whose chart
 * does not load. `decimals` is how many decimals one reading of the index has.
 */
export function fakeCharts(
  now: number,
  price: (ts: number) => number,
  missing: (closeTs: number) => boolean = () => false,
  decimals = 2
): Pick<KalshiRest, "read"> {
  const perDollar = 10 ** decimals
  /** What a chart shows for the second that starts at `t`: the mean of 60 readings. */
  const average = (t: number): number => {
    let steps = 0
    for (let ago = 0; ago < 60; ago++)
      steps += Math.round(price(t + SECOND - ago * SECOND) * perDollar)
    return steps / (60 * perDollar)
  }
  return {
    read: (_, { params } = {}) => {
      const closeTs = closeOf(params?.event_ticker ?? "") ?? NaN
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
