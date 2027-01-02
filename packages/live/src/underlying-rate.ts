/**
 * The price of underlyings that are no coin as it is now: currencies, metals, oil, yields
 * and stock indexes, second by second. It asks Kalshi's public chart of the event that
 * runs, one request an underlying, again and again. Kalshi's socket has the same values for
 * money (`pyth_value`), so this is the free way. The past: `underlying-values.ts`.
 *
 * For the owner's own studies and bots alone: no customer gets these values or anything
 * worked out from them ("Source rights" in AGENTS.md).
 *
 * A value is known from the end of its second on, and Kalshi names it after the beginning.
 * Every time in here is the end. An answer can be a second old, because Kalshi lets it be
 * kept for that long. Seen from 30 December 2026 on: values in hand at most 1.1 seconds old.
 */
import { nextTradingTs, tradingStretches } from "@ktrader/core/trading-hours"
import type { KalshiRest } from "@ktrader/kalshi/rest"
import type { UnderlyingChart } from "@ktrader/kalshi/underlying-charts"
import {
  readUnderlyingChart,
  runningEventOf,
} from "@ktrader/kalshi/underlying-events"
import { WireError } from "@ktrader/kalshi/wire"

import type { Clock } from "./clock"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE

/** An hour of seconds is 115 KB, so once a minute and not once a second. */
export const RATE_EVERY = MINUTE

export interface RateReading {
  /** The end of its second: from then on it was known. */
  ts: number
  value: number
}

/** How the last request for one underlying went. For logs and for the health of a process. */
export interface RateState {
  /** When the newest answer with a value was asked for. Null before the first. */
  askedTs: number | null
  /** When it was in hand. */
  answeredTs: number | null
  /** The end of the newest second that is known. */
  newestTs: number | null
  /** Requests in a row that brought no value. */
  failures: number
  /** What was wrong with the last one. Null when it brought values. */
  problem: string | null
}

export interface UnderlyingRatesOptions {
  rest: Pick<KalshiRest, "read">
  clock: Clock
  /** Rows of `UNDERLYING_CHARTS` with a chart of seconds. */
  rows: readonly UnderlyingChart[]
  /** Asks on every multiple of this, so with a minute right when a minute ends. A request that is not over by the next one is given up. */
  everyMs?: number
  /** Kalshi lets an answer be a second old, so the one at a whole minute can lack the second that ended then. It is then asked once more after so long. Left out: that second comes with the next request. */
  againMs?: number
  /** After every request that ended, with or without a value. */
  onRead?: (id: string, state: RateState) => void
}

export interface UnderlyingRates {
  /**
   * The newest value that was known at `at`, and not one from after it. Null when it is
   * older than `maxAgeMs` by then, or when nothing came yet.
   */
  reading(id: string, at: number, maxAgeMs: number): RateReading | null
  /** Every second of the newest answer, oldest first: the hour before the close of the event that ran then. For a model that wants the way there too. */
  values(id: string): readonly RateReading[]
  state(id: string): RateState
  stop(): void
}

/** What is known of one underlying. */
interface Known {
  row: UnderlyingChart
  /** The hour of the newest answer, oldest first. */
  values: readonly RateReading[]
  state: RateState
}

/** Asks until `stop`. While a market is closed it asks for nothing: Kalshi then draws the last price again and again, as if it were new. */
export function startUnderlyingRates({
  rest,
  clock,
  rows,
  everyMs = RATE_EVERY,
  againMs,
  onRead,
}: UnderlyingRatesOptions): UnderlyingRates {
  const stopping = new AbortController()
  const known = new Map<string, Known>()
  for (const row of rows) {
    if (row.seconds === null)
      throw new Error(`Kalshi draws no seconds of ${row.name} (${row.id}).`)
    known.set(row.id, {
      row,
      values: [],
      state: {
        askedTs: null,
        answeredTs: null,
        newestTs: null,
        failures: 0,
        problem: null,
      },
    })
  }
  const need = (id: string): Known => {
    const own = known.get(id)
    if (!own) throw new Error(`Nobody asks for the price of ${id}.`)
    return own
  }

  /** The values of the chart at `askedTs`, without those of closed hours and of a second that was not over. */
  async function read(
    row: UnderlyingChart,
    askedTs: number,
    signal: AbortSignal
  ): Promise<RateReading[]> {
    const chart = readUnderlyingChart(
      await rest.read("/live_data/events/{event_ticker}", {
        params: { event_ticker: runningEventOf(row, askedTs) ?? "" },
        signal,
      })
    )
    if (!chart) throw new WireError("Kalshi has no chart of the running event")
    if (chart.id !== row.id)
      throw new WireError(`Kalshi drew ${chart.id} instead of ${row.id}`)
    if (chart.everyMs !== SECOND)
      throw new WireError("Kalshi drew minutes and no seconds")
    const { closingMs = 0, tradingHours } = row
    const open = tradingStretches(
      tradingHours,
      askedTs - 2 * HOUR - closingMs,
      askedTs
    )
    const values = chart.points
      .filter(
        ({ ts }) =>
          ts + SECOND <= askedTs &&
          open.some(([from, to]) => ts >= from && ts < to + closingMs)
      )
      .map(({ ts, value }) => ({ ts: ts + SECOND, value }))
    if (values.length === 0)
      throw new WireError("Kalshi drew no second of the open market")
    return values
  }

  async function ask(own: Known, isAgain = false): Promise<void> {
    const { row } = own
    const askedTs = clock.now()
    const late = new AbortController()
    const cancel = clock.after(everyMs - (askedTs % everyMs), () =>
      late.abort(new Error("Kalshi did not answer before the next request"))
    )
    const signal = AbortSignal.any([stopping.signal, late.signal])
    try {
      const values = await read(row, askedTs, signal)
      own.values = values
      own.state = {
        askedTs,
        answeredTs: clock.now(),
        newestTs: values.at(-1)?.ts ?? null,
        failures: 0,
        problem: null,
      }
    } catch (error) {
      if (stopping.signal.aborted) return
      own.state = {
        // As it is now: the request after this one may have begun.
        ...own.state,
        failures: own.state.failures + 1,
        problem: error instanceof Error ? error.message : String(error),
      }
    } finally {
      cancel()
    }
    onRead?.(row.id, own.state)
    const due = Math.floor(askedTs / everyMs) * everyMs
    const isOver = clock.now() >= due + everyMs
    const isWhole = (own.state.newestTs ?? -Infinity) >= due
    if (againMs === undefined || isAgain || isOver || isWhole) return
    clock.after(againMs, () => {
      if (!stopping.signal.aborted) void ask(own, true)
    })
  }

  /** Asks at every multiple of `everyMs` at which the time before it was trading time. So the last request of a day is the one at its close, or `closingMs` after it. */
  function repeat(own: Known): void {
    const { closingMs = 0, tradingHours } = own.row
    let cancel = (): void => undefined
    stopping.signal.addEventListener("abort", () => cancel(), { once: true })
    const isDue = (ts: number): boolean =>
      tradingStretches(tradingHours, ts - closingMs - 1, ts).length > 0
    const plan = (): void => {
      if (stopping.signal.aborted) return
      const now = clock.now()
      const next = (Math.floor(now / everyMs) + 1) * everyMs
      // A timer cannot wait for weeks, and a machine can sleep: once an hour is enough to look again.
      const opens = isDue(next)
        ? now
        : (nextTradingTs(tradingHours, now) ?? Infinity)
      const wait = Math.max(next, Math.min(opens, now + HOUR)) - now
      cancel = clock.after(wait, () => {
        // A timer is a few milliseconds late. At the opening that would be a market without a second.
        if (isDue(Math.floor(clock.now() / everyMs) * everyMs)) void ask(own)
        plan()
      })
    }
    if (isDue(clock.now())) void ask(own)
    plan()
  }
  for (const own of known.values()) repeat(own)

  return {
    reading(id, at, maxAgeMs) {
      const { values } = need(id)
      let [from, to] = [0, values.length]
      while (from < to) {
        const middle = (from + to) >> 1
        if ((values[middle]?.ts ?? Infinity) <= at) from = middle + 1
        else to = middle
      }
      const found = values[from - 1]
      return found && at - found.ts <= maxAgeMs ? found : null
    },
    values: (id) => need(id).values,
    state: (id) => need(id).state,
    stop: () => stopping.abort(),
  }
}
