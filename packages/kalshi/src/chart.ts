/**
 * The official index of a coin over the last day, from the chart that Kalshi
 * draws on the page of an event. Reading it is documented and needs no key.
 *
 * The chart of an hourly event covers the three hours up to the event's close,
 * or up to now while it is still open. That of a shorter contract covers one
 * hour. Either has one point a second: the average of the last 60 readings,
 * which is also the number these contracts settle on.
 */
import { minutesFromReadings, readingsFromAverage } from "@ktrader/core"
import type { IndexMinute } from "@ktrader/core"
import {
  isTrading,
  isTradingMinute,
  tradingMs,
} from "@ktrader/core/trading-hours"
import type { TradingHours } from "@ktrader/core/trading-hours"

import { BITCOIN, upDownOf } from "./coins"
import type { Coin } from "./coins"
import type { KalshiRest } from "./rest"
import { formatEvent, isListed } from "./tickers"
import { asRow, optional, readNumber, readRows, type Row } from "./wire"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
/** The readings behind an average cannot be told apart with less than this. */
const SHORTEST = HOUR / SECOND

const READINGS = 60

/** How the charts of one series lie in time. */
export interface ChartPlan {
  /** How much time one chart covers, up to the close of its event. */
  span: number
  /** How far apart the events of the series close. */
  step: number
}

/** Bitcoin's, and that of every coin whose index an hourly series draws. */
const HOURLY: ChartPlan = { span: 3 * HOUR, step: HOUR }

/** Where the charts of a coin's index are. */
export function chartPlanOf({ chart }: Pick<Coin, "chart">): ChartPlan {
  const minutes = upDownOf(chart)?.minutes
  return minutes === undefined ? HOURLY : { span: HOUR, step: minutes * MINUTE }
}

/** One value a second without a hole. The first one was known at `ts`. */
export interface Stretch {
  ts: number
  values: readonly number[]
}

/**
 * The settlement average as a chart shows it, oldest first.
 *
 * @param decimals How many decimals one reading of the index has: 2 for Bitcoin.
 */
export function averagesFrom(
  details: Row,
  decimals = BITCOIN.indexDecimals
): Stretch[] {
  // An average is the mean of 60 readings, so this many times its value is a whole number.
  const whole = READINGS * 10 ** decimals
  const isPartial = (average: number): boolean =>
    Math.abs(average * whole - Math.round(average * whole)) > 1e-3
  const closeTs = optional(readNumber, details, "maturity_ts_ms") ?? Infinity
  const stretches: { ts: number; values: number[] }[] = []
  let expected = NaN
  for (const row of readRows(details, "timeseries")) {
    const [ts, value] = [readNumber(row, "t"), readNumber(row, "v")]
    // Once the event is over, its last point is replaced by the official result.
    if (ts >= closeTs) continue
    // A point is named after the second it covers, so its value is known one second later.
    if (ts !== expected) stretches.push({ ts: ts + SECOND, values: [] })
    stretches.at(-1)?.values.push(value)
    expected = ts + SECOND
  }
  return stretches.flatMap(({ ts, values }) => {
    // After an interruption the first minute averages fewer readings than 60.
    const skip = values.slice(0, READINGS).some(isPartial) ? READINGS : 0
    return skip < values.length
      ? [{ ts: ts + skip * SECOND, values: values.slice(skip) }]
      : []
  })
}

/** The index itself from one event's chart. Empty when there is no chart. */
async function readChart(
  rest: Pick<KalshiRest, "read">,
  eventTicker: string,
  decimals: number
): Promise<Stretch[]> {
  const body = await rest.read("/live_data/events/{event_ticker}", {
    params: { event_ticker: eventTicker },
  })
  if (!body.live_data) return []
  const details = asRow(asRow(body.live_data, "live_data").details, "details")
  return averagesFrom(details, decimals)
    .filter(({ values }) => values.length >= SHORTEST)
    .map(({ ts, values }) => ({
      ts,
      values: Array.from(readingsFromAverage(values)),
    }))
}

/** Puts stretches that touch or overlap together. */
function join(stretches: readonly Stretch[]): Stretch[] {
  const joined: Stretch[] = []
  for (const next of stretches.toSorted((a, b) => a.ts - b.ts)) {
    const last = joined.at(-1)
    const known = last ? (next.ts - last.ts) / SECOND : Infinity
    if (last && known <= last.values.length) {
      const added = next.values.slice(last.values.length - known)
      joined.splice(-1, 1, { ts: last.ts, values: [...last.values, ...added] })
    } else joined.push(next)
  }
  return joined
}

/**
 * When the events close whose charts together cover the `hours` before `now`. The first
 * one is still open.
 *
 * No event closes while the price is not made or in the weekly maintenance, and asking
 * for one would look like a chart that did not load. So a closed night has no chart, an
 * evening has that of its last event, a morning that of the first event that shows
 * `SHORTEST` of it, and the hours of the maintenance that of the first event after it, as
 * far as that one reaches back.
 *
 * @param isThere Whether the timetable of the series has an event that closes then.
 */
export function chartsFor(
  now: number,
  hours: number,
  { span, step }: ChartPlan = HOURLY,
  tradingHours: TradingHours = "always",
  isThere: (closeTs: number) => boolean = () => true
): number[] {
  const closes = (ts: number): boolean =>
    isTradingMinute(tradingHours, ts) && isThere(ts)
  /** The last event that closes after `from` and by `to`. */
  const lastIn = (from: number, to: number): number[] => {
    for (let ts = to; ts > from; ts -= step) if (closes(ts)) return [ts]
    return []
  }
  /** The first event from `closeTs` on whose chart can be read and shows some of the time before `to`. */
  const readableFrom = (closeTs: number, to: number): number[] => {
    for (let ts = closeTs; ts < to + span && ts <= now; ts += step) {
      // The averages of the first minute after an opening are left out, so one minute more has to have traded.
      const shown = tradingMs(tradingHours, ts - span - MINUTE, ts) - MINUTE
      if (closes(ts) && shown >= SHORTEST * SECOND) return [ts]
    }
    return []
  }
  /** The event whose chart shows the time after `from` and up to `to`. */
  const chartOf = (from: number, to: number): number[] => {
    const [closeTs] = lastIn(from, to)
    if (closeTs !== undefined) {
      const [ts = closeTs] = readableFrom(closeTs, closeTs)
      return [ts]
    }
    return isTradingMinute(tradingHours, to) ? readableFrom(to, to) : []
  }
  // Always the same hours of the day, so that a chart read once can be used for as long as it is needed.
  let end = Math.floor(now / span) * span
  const last = Math.floor(now / step) * step
  const found = lastIn(end, isTrading(tradingHours, now) ? last + step : last)
  for (; end > now - hours * HOUR; end -= span)
    found.push(...chartOf(end - span, end))
  return [...new Set(found)]
}

export interface IndexHistory {
  /** Oldest first. Minutes that Kalshi has no chart for are missing, and so are most of those in which the price is not made. */
  minutes: IndexMinute[]
  /** How many of the charts could not be read. */
  failed: number
}

/**
 * Reads the `hours` of a coin's index up to `now`: Bitcoin's unless another coin
 * is named. Keep the result: it remembers charts that no longer change.
 */
export function createIndexHistory(
  rest: Pick<KalshiRest, "read">,
  coin: Coin = BITCOIN
): (now: number, hours: number) => Promise<IndexHistory> {
  const plan = chartPlanOf(coin)
  let finished = new Map<number, Stretch[]>()

  return async (now, hours) => {
    const charts = await Promise.all(
      chartsFor(now, hours, plan, coin.tradingHours, (closeTs) =>
        isListed(coin.chart, closeTs)
      ).map(async (closeTs) => {
        const event = formatEvent(coin.chart, closeTs)
        const known =
          finished.get(closeTs) ?? readChart(rest, event, coin.indexDecimals)
        return {
          closeTs,
          index: await Promise.resolve(known).catch(() => null),
        }
      })
    )
    const good = charts.flatMap(({ closeTs, index }) =>
      index ? [{ closeTs, index }] : []
    )
    finished = new Map(
      good
        .filter(({ closeTs }) => closeTs + MINUTE < now)
        .map(({ closeTs, index }) => [closeTs, index])
    )
    return {
      minutes: join(good.flatMap(({ index }) => index)).flatMap(
        ({ ts, values }) => minutesFromReadings(ts, values)
      ),
      failed: charts.length - good.length,
    }
  }
}
