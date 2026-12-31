import { upDownOfTicker } from "@ktrader/kalshi/coins"
import type { KalshiRest } from "@ktrader/kalshi/rest"
import { closeOf } from "@ktrader/kalshi/tickers"

const SECOND = 1_000
/** Points in a chart, one a second: three hours of an hourly event, and one of a shorter contract. */
const pointsOf = (event: string): number =>
  (upDownOfTicker(event) ? 1 : 3) * 3_600

/**
 * Kalshi's charts of an index that costs `price(ts)`, for events up to `now`,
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
  /** What a chart shows for the `count` seconds that begin at `from`: for each the mean of 60 readings. */
  const averages = (from: number, count: number): number[] => {
    const readings = Array.from({ length: count + 59 }, (_, i) =>
      Math.round(price(from + (i - 58) * SECOND) * perDollar)
    )
    let steps = readings.slice(0, 59).reduce((sum, one) => sum + one, 0)
    return Array.from({ length: count }, (_, i) => {
      steps += (readings[i + 59] ?? 0) - (readings[i - 1] ?? 0)
      return steps / (60 * perDollar)
    })
  }
  return {
    read: (_, { params } = {}) => {
      const event = params?.event_ticker ?? ""
      const closeTs = closeOf(event) ?? NaN
      if (missing(closeTs)) return Promise.reject(new Error("No answer."))
      const points = pointsOf(event)
      const first = Math.min(closeTs, now) - points * SECOND
      const timeseries = averages(first, points).map((v, i) => ({
        t: first + i * SECOND,
        v,
      }))
      return Promise.resolve({
        live_data: { details: { maturity_ts_ms: closeTs, timeseries } },
      })
    },
  }
}
