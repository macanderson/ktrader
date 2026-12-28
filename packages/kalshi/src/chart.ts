/**
 * The official Bitcoin index of the last day, from the chart that Kalshi draws on
 * the page of every hourly event. Reading it is documented and needs no key.
 *
 * A chart covers the three hours up to the event's close, or up to now while it
 * is still open. It has one point a second: the average of the last 60 readings,
 * which is also the number these contracts settle on.
 */
import { minutesFromReadings, readingsFromAverage } from "@ktrader/core"
import type { IndexMinute } from "@ktrader/core"

import type { KalshiRest } from "./rest"
import { formatEvent } from "./tickers"
import { asRow, optional, readNumber, readRows, type Row } from "./wire"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const CHART = 3 * HOUR
/** The readings behind an average cannot be told apart with less than this. */
const SHORTEST = HOUR / SECOND

const READINGS = 60
/** An average is the mean of 60 prices in whole cents, so this many times its value is a whole number. */
const WHOLE = READINGS * 100

/** One value a second without a hole. The first one was known at `ts`. */
export interface Stretch {
  ts: number
  values: readonly number[]
}

/** The settlement average as a chart shows it, oldest first. */
export function averagesFrom(details: Row): Stretch[] {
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

const isPartial = (average: number): boolean =>
  Math.abs(average * WHOLE - Math.round(average * WHOLE)) > 1e-3

/** The index itself from one event's chart. Empty when there is no chart. */
async function readChart(
  rest: Pick<KalshiRest, "read">,
  eventTicker: string
): Promise<Stretch[]> {
  const body = await rest.read("/live_data/events/{event_ticker}", {
    params: { event_ticker: eventTicker },
  })
  if (!body.live_data) return []
  const details = asRow(asRow(body.live_data, "live_data").details, "details")
  return averagesFrom(details)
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

/** When the events close whose charts together cover the `hours` before `now`. The first one is still open. */
export function chartsFor(now: number, hours: number): number[] {
  const closes = [Math.floor(now / HOUR) * HOUR + HOUR]
  // Always the same hours of the day, so that a chart read once can be used for as long as it is needed.
  let closeTs = Math.floor(now / CHART) * CHART
  for (; closeTs > now - hours * HOUR; closeTs -= CHART) closes.push(closeTs)
  return closes
}

export interface IndexHistory {
  /** Oldest first. Minutes that Kalshi has no chart for are missing. */
  minutes: IndexMinute[]
  /** How many of the charts could not be read. */
  failed: number
}

/** Reads the `hours` of the index up to `now`. Keep the result: it remembers charts that no longer change. */
export function createIndexHistory(
  rest: Pick<KalshiRest, "read">
): (now: number, hours: number) => Promise<IndexHistory> {
  let finished = new Map<number, Stretch[]>()

  return async (now, hours) => {
    const charts = await Promise.all(
      chartsFor(now, hours).map(async (closeTs) => {
        const event = formatEvent("KXBTCD", closeTs)
        const known = finished.get(closeTs) ?? readChart(rest, event)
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
