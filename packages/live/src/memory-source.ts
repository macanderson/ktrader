/**
 * The past of Kalshi's underlyings and contracts for whoever makes the memory of a
 * package's model (`PastSource` in `@ktrader/core/platform/memory`), and the readings that
 * a model missed while it did not run.
 *
 * - **Minutes** come from the days that the job `underlying-values` has saved. It is half an
 *   hour behind at best, so the charts that it has not read yet are asked for here. They are
 *   not saved: the job does that.
 * - **Contracts** with their results and prices come from Kalshi. Nothing of ours saves those
 *   of a series that only a package knows.
 *
 * Only the process that makes memories loads this file (`.github/checks/bot-imports.test.mjs`).
 */
import type {
  MemorySource,
  MinuteValue,
  PastContract,
} from "@ktrader/core/platform/memory"
import { endingOf } from "@ktrader/core"
import type { LiveEventOf, MarketSpec } from "@ktrader/core"
import { tradingStretches } from "@ktrader/core/trading-hours"
import type { DocumentStore } from "@ktrader/db"
import { KalshiError } from "@ktrader/kalshi/rest"
import type { KalshiRest } from "@ktrader/kalshi/rest"
import { underlyingChartOf } from "@ktrader/kalshi/underlying-charts"
import type { UnderlyingChart } from "@ktrader/kalshi/underlying-charts"
import {
  chartEventsOf,
  readUnderlyingChart,
  runningEventOf,
} from "@ktrader/kalshi/underlying-events"

import type { Clock } from "./clock"
import {
  DamagedDayError,
  daysBetween,
  dayStartOf,
  emptyUnderlyingDay,
  readUnderlyingDay,
  underlyingValuesIn,
  withDay,
  withUnderlyingValues,
} from "./underlying-values"
import type { DrawnChart, UnderlyingDay } from "./underlying-values"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** With more minutes missing than this, one chart of minutes is cheaper than the charts of seconds, one an hour. */
const MANY_MINUTES = 120
/** What Kalshi sends at a time: candles of all contracts together. */
const CANDLES_AT_ONCE = 10_000
/**
 * Kalshi's answer can be a second old, and it draws the running minute with what it has so
 * far. So the last minute of a chart is taken only this long after its end, and a chart is
 * whole only this long after its event closed.
 */
const SETTLED_MS = 2 * SECOND
/** A model that hears the past wants every second of so much of it, and before that the last one of each minute (`package-readings.ts` of the bot). */
const SECONDS_WANTED_MS = 2 * HOUR

/**
 * What was asked for here of one day. Only the values that came, each once, and never the
 * charts: while one minute is missing the chart that runs is asked for every few minutes, and
 * a day of copies fills the heap of the process.
 */
export interface DrawnDay {
  /** With what was saved by then. */
  day: UnderlyingDay
  /** The events that had closed when they were asked for: the first answer is the last. */
  whole: Set<string>
}

export interface MemorySourceOptions {
  store: DocumentStore
  /** Its budget is what all of this asks of Kalshi. */
  rest: Pick<KalshiRest, "read" | "markets" | "candles" | "cutoff">
  clock: Pick<Clock, "now">
  signal?: AbortSignal
  /** What was asked for here of today and yesterday, by underlying and day, so that nobody asks twice. A test hands it in to count what is kept. */
  drawn?: Map<string, DrawnDay>
}

export function memorySource({
  store,
  rest,
  clock,
  signal,
  drawn = new Map(),
}: MemorySourceOptions): MemorySource {
  async function chartOf(
    row: UnderlyingChart,
    event: string
  ): Promise<DrawnChart | null> {
    const askedTs = clock.now()
    const chart = await rest
      .read("/live_data/events/{event_ticker}", {
        params: { event_ticker: event },
        signal,
      })
      .then(readUnderlyingChart)
      .catch((error: unknown) => {
        // It has no such event. Anything else may be over in a moment, and is no hole.
        if (error instanceof KalshiError && error.status === 404) return null
        throw error
      })
    if (chart?.id !== row.id) return null
    const { everyMs, points } = chart
    const { closingMs = 0, tradingHours } = row
    const overTs = askedTs - (everyMs === MINUTE ? SETTLED_MS : 0)
    const [first, last] = [points[0]?.ts ?? 0, points.at(-1)?.ts ?? 0]
    const open = tradingStretches(tradingHours, first - DAY, last + DAY)
    return {
      event,
      everyMs,
      points: points.filter(
        ({ ts }) =>
          ts + everyMs <= overTs &&
          open.some(([start, end]) => ts >= start && ts < end + closingMs)
      ),
    }
  }

  /** A day as it is saved, with what Kalshi draws of the minutes from `from` to `to` that are not saved yet. */
  async function dayOf(
    row: UnderlyingChart,
    start: number,
    from: number,
    to: number
  ): Promise<UnderlyingDay> {
    const now = clock.now()
    const today = dayStartOf(now)
    const key = `${row.id} ${String(start)}`
    const saved = await readUnderlyingDay(store, row.id, start).catch(
      (error: unknown) => {
        // The job says so. Here the day is read as if nobody had saved it.
        if (error instanceof DamagedDayError) return null
        throw error
      }
    )
    const known = saved ?? emptyUnderlyingDay(row, start)
    const before = drawn.get(key)
    const whole = new Set(before?.whole)
    let day = before ? withDay(known, before.day) : known
    let missing = missingMinutes(row, day, from, to)
    const running = { ticker: runningEventOf(row, now) ?? "", draws: "seconds" }
    const quarter = 15 * MINUTE
    const closes = (Math.floor(now / quarter) + 1) * quarter
    const past = chartEventsOf(row, start).filter(
      ({ ticker, draws, fromTs, closeTs, goneTs }) =>
        (closeTs <= now ||
          // The chart of a week has its minutes up to now while it runs. Without it a minute that
          // the charts of seconds lack would stay away for days, where other rows get it tonight.
          (draws === "minutes" && row.minutes.isWeekly && fromTs < now)) &&
        goneTs > now &&
        // What the job has read, or asked for twice in vain, has nothing more.
        !known.events.includes(ticker) &&
        !known.without.includes(ticker)
    )
    const wanted = missing.length > MANY_MINUTES ? "minutes" : "seconds"
    const events = [
      ...(row.seconds === null
        ? []
        : [{ ...running, fromTs: closes - HOUR, closeTs: closes }]),
      ...past.filter(({ draws }) => draws === wanted),
      ...past.filter(({ draws }) => draws !== wanted),
    ]
    for (const { ticker, fromTs, closeTs } of events) {
      const isOf = (end: number) => end > fromTs && end <= closeTs
      if (!missing.some(isOf)) continue
      // One that was asked for while it ran has grown since. Of any other the first answer is the last.
      if (whole.has(ticker)) continue
      const isWhole = closeTs + SETTLED_MS <= clock.now()
      const chart = await chartOf(row, ticker)
      if (!chart) continue
      if (isWhole) whole.add(ticker)
      const points = chart.points.filter(({ ts }) => dayStartOf(ts) === start)
      day = withUnderlyingValues(day, [{ ...chart, points }])
      // At once, so that it stays when the next request fails.
      if (start >= today - DAY) drawn.set(key, { day, whole })
      missing = missingMinutes(row, day, from, to)
    }
    for (const other of drawn.keys())
      if (Number(other.split(" ")[1]) < today - DAY) drawn.delete(other)
    return day
  }

  /** The values that became known after `from` and at `to` at the latest. */
  async function* valuesOf(row: UnderlyingChart, from: number, to: number) {
    // Nothing is known later than now, whoever asks for it.
    const end = Math.min(to, clock.now())
    for (const start of daysBetween(from, end)) {
      const day = await dayOf(row, start, from, end)
      for (const value of underlyingValuesIn(day, from, end).values)
        if (value.ts > from) yield value
    }
  }

  return {
    async minutes(underlying, from, to) {
      const row = underlyingChartOf(underlying)
      if (!row)
        throw new Error(
          `Nobody saves the price of ${underlying} by the minute.`
        )
      const minutes: MinuteValue[] = []
      for await (const { ts, value } of valuesOf(row, from, to))
        if (ts % MINUTE === 0) minutes.push({ ts, value })
      return minutes
    },

    async contracts(series, from, to) {
      const end = Math.min(to, clock.now())
      const wanted = {
        ...{ seriesTicker: series, closesFrom: from + 1, closesTo: end },
      }
      const { marketsTs } = await rest.cutoff(signal)
      const specs = new Map<string, { spec: MarketSpec; archive: boolean }>()
      // What settled before the cutoff is in the archive alone, and some of it closed a little after the rest.
      for (const archive of from < marketsTs ? [true, false] : [false])
        for (const { spec } of await rest.markets(
          { ...wanted, archive },
          signal
        ))
          if (endingOf(spec) !== null) specs.set(spec.ticker, { spec, archive })
      const found: PastContract[] = []
      for (const archive of [true, false])
        for (const group of together(
          [...specs.values()]
            .filter((one) => one.archive === archive)
            .map(({ spec }) => spec)
        )) {
          const candles = await rest.candles(
            group.map(({ ticker }) => ticker),
            {
              fromTs: Math.min(...group.map(({ openTs }) => openTs)) + MINUTE,
              toTs: Math.max(...group.map(({ closeTs }) => closeTs)),
              ...{ minutes: 1, archive },
            },
            signal
          )
          for (const spec of group)
            found.push({
              spec,
              minutes: (candles.get(spec.ticker) ?? [])
                .map(({ endTs, bid, ask }) => ({
                  ts: endTs,
                  ...{ bid: bid?.close ?? null, ask: ask?.close ?? null },
                }))
                .sort((a, b) => a.ts - b.ts),
            })
        }
      return found.sort((a, b) => a.spec.closeTs - b.spec.closeTs)
    },

    async readings(underlying, from) {
      const row = underlyingChartOf(underlying)
      if (!row) return []
      const now = clock.now()
      const heard: LiveEventOf<"index">[] = []
      for await (const { ts, value } of valuesOf(row, from, now))
        if (ts % MINUTE === 0 || ts > now - SECONDS_WANTED_MS)
          heard.push({
            ...{ type: "index", coin: underlying },
            tick: { ts, value, source: "official" },
          })
      return heard
    },
  }
}

/** The ends of the minutes in `(from, to]` of a day in which its market was open and that have no value. */
function missingMinutes(
  { tradingHours }: UnderlyingChart,
  day: UnderlyingDay,
  from: number,
  to: number
): number[] {
  const start = Date.parse(day.day)
  const known = new Set(
    underlyingValuesIn(day, from, to).values.map(({ ts }) => ts)
  )
  const missing: number[] = []
  for (const [opens, closes] of tradingStretches(
    tradingHours,
    start,
    start + DAY
  ))
    for (
      let end = Math.floor(Math.max(opens, from) / MINUTE) * MINUTE + MINUTE;
      end <= Math.min(closes, to);
      end += MINUTE
    )
      if (!known.has(end)) missing.push(end)
  return missing
}

/** Contracts whose candles fit into one answer: each of them gets the minutes of all. */
function together(specs: readonly MarketSpec[]): MarketSpec[][] {
  const groups: MarketSpec[][] = []
  let opens = Infinity
  for (const spec of specs.toSorted((a, b) => a.closeTs - b.closeTs)) {
    const group = groups.at(-1)
    opens = Math.min(opens, spec.openTs)
    const minutes = (spec.closeTs - opens) / MINUTE
    if (group && minutes * (group.length + 1) <= CANDLES_AT_ONCE)
      group.push(spec)
    else {
      groups.push([spec])
      opens = spec.openTs
    }
  }
  return groups
}
