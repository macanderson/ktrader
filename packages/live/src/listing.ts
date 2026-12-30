/**
 * Keeps the list of contracts up to date over REST: which ones exist, and the
 * strikes and results that become known later. The live feed announces most
 * changes sooner, but it never repeats what a dropped connection missed.
 */
import { endingOf } from "@ktrader/core"
import type { MarketSpec, MarketStatus } from "@ktrader/core"
import { BITCOIN_15M, seriesWith, upDownOf } from "@ktrader/kalshi/coins"
import type { UpDownSeries } from "@ktrader/kalshi/coins"
import { statusAt } from "@ktrader/kalshi/normalize"
import { KalshiError } from "@ktrader/kalshi/rest"
import type { KalshiRest, MarketRow } from "@ktrader/kalshi/rest"
import {
  isHourly,
  nextEvents,
  nextWindow,
  windowsAround,
} from "@ktrader/kalshi/tickers"

import type { Clock } from "./clock"
import { HOURLY_LEAD, RESULT_WAIT } from "./follow"
import { explain } from "./health"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE

/**
 * A contract that opens later than this is not asked for yet. Over a closed night or
 * weekend Kalshi does not list it, and every answer would be a problem in the log. The
 * weekly maintenance takes less, so the next contract of a coin is always asked for.
 */
const LISTED_AHEAD = 4 * HOUR
/** After a failed read, and after Kalshi said that an event does not exist. */
const RETRY = 5 * SECOND
const RETRY_UNKNOWN = MINUTE
/** The first look must not come too early: Kalshi would repeat that answer for five seconds. */
const STRIKE = { after: 1.5 * SECOND, every: 2 * SECOND }
const WINDOW_RESULT = { after: 3 * SECOND, every: 3 * SECOND }
const HOURLY_RESULT = { after: 90 * SECOND, every: 15 * SECOND }
/** The average that settled a contract follows about a second after its result. */
const AVERAGE_EVERY = 3 * SECOND
/** Kalshi's answers can be this old, so for a while what was announced beats what they say. */
const CACHED = 6 * SECOND
const FORGET_AFTER = 10 * MINUTE

export interface ListedEvent {
  series: string
  eventTicker: string
  openTs: number
  closeTs: number
}

/**
 * The events whose contracts can matter now: trading, about to, or waiting for
 * results. Those of one series of up-or-down contracts, Bitcoin's 15-minute one
 * unless another is named, and of the hourly ladders that come with it.
 */
export function eventsAround(
  now: number,
  of: UpDownSeries = BITCOIN_15M
): ListedEvent[] {
  const windows = [
    ...windowsAround(now, 0, RESULT_WAIT, of),
    ...[nextWindow(now, of)].filter(
      ({ openTs }) => openTs - now <= LISTED_AHEAD
    ),
  ].map((window) => ({ ...window, series: of.series }))
  const hourEnd = (Math.floor(now / HOUR) + 1) * HOUR
  // A minute earlier than needed, so that they are here in time.
  const isLate = hourEnd - now <= HOURLY_LEAD + MINUTE
  const lastClose = isLate ? hourEnd + HOUR : hourEnd
  const hourly = seriesWith(of)
    .filter(isHourly)
    .flatMap((series) =>
      nextEvents(series, now - RESULT_WAIT, 3).filter(
        ({ closeTs }) => closeTs <= lastClose
      )
    )
  return [...windows, ...hourly]
}

/** When an event is worth another read, given when it was last read. */
export function nextRead(
  { openTs, closeTs, series }: ListedEvent,
  contracts: readonly MarketSpec[],
  lastRead: number,
  now: number,
  refreshEvery: number
): number {
  const wait = ({ after, every }: typeof STRIKE, from: number): number =>
    Math.max(from + after, lastRead + every)
  if (now >= closeTs) {
    // One that was settled between yes and no names no average, so none is waited for.
    const isSettled = contracts.every(
      ({ result, payout, settledAt }) =>
        payout !== undefined || (result !== null && settledAt !== null)
    )
    if (isSettled) return Infinity
    if (contracts.some((spec) => endingOf(spec) !== null))
      return lastRead + AVERAGE_EVERY
    return wait(upDownOf(series) ? WINDOW_RESULT : HOURLY_RESULT, closeTs)
  }
  if (now < openTs) return Infinity
  const isMissingStrike = contracts.some(
    ({ floorStrike, capStrike }) => floorStrike === null && capStrike === null
  )
  return isMissingStrike ? wait(STRIKE, openTs) : lastRead + refreshEvery
}

export interface ListingOptions {
  rest: Pick<KalshiRest, "event">
  clock: Clock
  /** The series whose contracts are listed. Bitcoin's 15-minute contracts, with its hourly ladders, unless given. */
  of?: UpDownSeries
  /** How often a trading event is read again, to notice a pause that nobody announced. */
  refreshEvery(series: string): number
  /** After every successful read. */
  onRead(rows: MarketRow[]): void
  onProblem(message: string): void
}

export interface Listing {
  /** Every contract of the events around now, by ticker. */
  readonly specs: ReadonlyMap<string, MarketSpec>
  /** Opens and closes contracts by the clock and reads whatever is missing or due. Call it about once a second. */
  check(): void
  /** Applies an announced change. False when the contract is not one of ours. */
  change(ticker: string, change: Partial<MarketSpec>): boolean
  /** Something may have been missed: reads everything now, and once more when Kalshi can no longer repeat an old answer. */
  reread(): void
  stop(): void
}

export function createListing(options: ListingOptions): Listing {
  const { rest, clock, of = BITCOIN_15M } = options
  const listed = seriesWith(of)
  const stopping = new AbortController()
  const { signal } = stopping
  const specs = new Map<string, MarketSpec>()
  /** When each event was read, or when it may be tried again. */
  const reads = new Map<string, { ts: number; retryAt: number | null }>()
  const announced = new Map<
    string,
    { ts: number; change: Partial<MarketSpec> }
  >()
  const busy = new Set<string>()
  let cancelSecondLook: (() => void) | null = null

  const contractsOf = (eventTicker: string): MarketSpec[] =>
    [...specs.values()].filter((spec) => spec.eventTicker === eventTicker)

  /** What was announced about a contract lately. */
  function news(ticker: string): Partial<MarketSpec> {
    const last = announced.get(ticker)
    return last && clock.now() - last.ts < CACHED ? last.change : {}
  }

  function isDue(event: ListedEvent, now: number): boolean {
    const read = reads.get(event.eventTicker)
    if (!read) return true
    if (read.retryAt !== null) return now >= read.retryAt
    const every = options.refreshEvery(event.series)
    const contracts = contractsOf(event.eventTicker)
    return now >= nextRead(event, contracts, read.ts, now, every)
  }

  async function read({ eventTicker }: ListedEvent): Promise<void> {
    let rows: MarketRow[]
    try {
      rows = (await rest.event(eventTicker, signal)).markets
    } catch (error) {
      if (!signal.aborted) fail(eventTicker, error)
      return
    }
    const now = clock.now()
    reads.set(eventTicker, { ts: now, retryAt: null })
    for (const { spec } of rows) {
      const { ticker } = spec
      const read = { ...spec, ...news(ticker) }
      specs.set(ticker, merge(specs.get(ticker), read, now))
    }
    options.onRead(rows)
  }

  function fail(eventTicker: string, error: unknown): void {
    const now = clock.now()
    const isUnlisted = error instanceof KalshiError && error.status === 404
    const retryAt = now + (isUnlisted ? RETRY_UNKNOWN : RETRY)
    reads.set(eventTicker, { ts: now, retryAt })
    options.onProblem(
      isUnlisted ? `Kalshi does not list ${eventTicker}.` : explain(error)
    )
  }

  function check(): void {
    const now = clock.now()
    const around = eventsAround(now, of)
    // One read at a time per series: the first one also brings the fees the others need.
    for (const series of listed) {
      if (busy.has(series)) continue
      const event = around.find(
        (candidate) => candidate.series === series && isDue(candidate, now)
      )
      if (!event) continue
      busy.add(series)
      void read(event).then(() => {
        busy.delete(series)
        if (!signal.aborted) check()
      })
    }
    for (const [ticker, spec] of specs) {
      const status = statusAt(spec, now)
      if (status !== spec.status) specs.set(ticker, { ...spec, status })
      if (spec.closeTs > now - FORGET_AFTER) continue
      specs.delete(ticker)
      announced.delete(ticker)
      reads.delete(spec.eventTicker)
    }
  }

  return {
    specs,
    check,
    change(ticker, change) {
      const spec = specs.get(ticker)
      if (!spec) return false
      specs.set(ticker, { ...spec, ...change })
      announced.set(ticker, {
        ts: clock.now(),
        change: { ...news(ticker), ...change },
      })
      return true
    },
    reread() {
      reads.clear()
      cancelSecondLook?.()
      cancelSecondLook = clock.after(CACHED, () => reads.clear())
    },
    stop() {
      cancelSecondLook?.()
      stopping.abort()
    },
  }
}

const isOver = (status: MarketStatus): boolean =>
  status === "determined" || status === "settled"

/**
 * REST answers can be a few seconds old, so they may add what we do not know yet
 * but never take back what we do.
 */
function merge(
  known: MarketSpec | undefined,
  read: MarketSpec,
  now: number
): MarketSpec {
  const current = { ...read, status: statusAt(read, now) }
  if (!known) return current
  const isStale = isOver(known.status) && !isOver(read.status)
  const result = read.result ?? known.result
  const payout = read.payout ?? known.payout
  const merged: MarketSpec = {
    ...current,
    floorStrike: read.floorStrike ?? known.floorStrike,
    capStrike: read.capStrike ?? known.capStrike,
    result,
    settledAt: read.settledAt ?? known.settledAt,
    status: isStale ? known.status : current.status,
    ...(payout !== undefined && { payout }),
  }
  // The same object means "nothing new" to everyone downstream.
  return JSON.stringify(merged) === JSON.stringify(known) ? known : merged
}
