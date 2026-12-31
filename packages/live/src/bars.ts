/**
 * Finished markets, minute by minute, for the backtester and for rating the rules
 * on what just happened: the up-or-down contracts of every coin that is followed,
 * and Bitcoin's hourly price levels. Prices come from Kalshi's candles, each
 * coin's index from Kalshi's chart of it, and our own odds are worked out again
 * as they were then. Where the coin has nights, the odds of the nightly numbers come
 * with them.
 */
import type { MarketBars, MarketSpec, Price } from "@ktrader/core"
import { endingOf, PRICE_ONE } from "@ktrader/core"
import type { Numbers } from "@ktrader/core/pricing/nightly"
import { pastForecasts } from "@ktrader/core/pricing/past-forecasts"
import type { PastForecasts } from "@ktrader/core/pricing/past-forecasts"
import type { MinuteClose } from "@ktrader/core/pricing/volatility"
import { tradingSince } from "@ktrader/core/trading-hours"
import type { TradingHours } from "@ktrader/core/trading-hours"
import { createIndexHistory } from "@ktrader/kalshi/chart"
import {
  BITCOIN_15M,
  coinOfTicker,
  UPDOWN_SERIES,
  upDownOf,
} from "@ktrader/kalshi/coins"
import type { Coin, UpDownSeries } from "@ktrader/kalshi/coins"
import type { Candle } from "@ktrader/kalshi/normalize"
import type { KalshiRest, MarketFilter, MarketRow } from "@ktrader/kalshi/rest"
import {
  formatMarket,
  nextEvents,
  priceIsMade,
  windowMs,
} from "@ktrader/kalshi/tickers"

import { withNightlyOdds } from "./nightly-odds"
import type { NightsOf } from "./nights"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** What signals may look back on from the open. */
const MINUTES_BEFORE = 30
/** The forecast behind our odds needs a day of trading before the first market, and Kalshi's weekly maintenance leaves a hole of two hours. Count it with `tradingSince`. */
export const TRADING_BEFORE_MS = 30 * HOUR
/** What Kalshi sends at a time. */
const CANDLES_AT_ONCE = 10_000

/**
 * How many windows are asked for together. Each of them gets the minutes of all:
 * 25 windows of 15 minutes take six hours, which makes 9,375 candles.
 */
const windowsTogether = (minutes: number): number =>
  Math.max(1, Math.floor(Math.sqrt(CANDLES_AT_ONCE / minutes)))

export type BarsRest = Pick<
  KalshiRest,
  "markets" | "candles" | "cutoff" | "read"
>

/** Bitcoin's hourly price levels: the one series of hourly contracts whose past is loaded. */
const HOURLY = "KXBTCD"

/**
 * The series that finished markets can be loaded for: Bitcoin's 15-minute
 * contracts and its hourly levels, then the up-or-down series of every other
 * coin. Each is learned from by itself.
 */
export const PAST_SERIES: readonly string[] = [
  BITCOIN_15M.series,
  HOURLY,
  ...UPDOWN_SERIES.filter((one) => one !== BITCOIN_15M).map(
    ({ series }) => series
  ),
]
/** One of `PAST_SERIES`. */
export type PastSeries = string

/** The time from one close of a series to the next. */
export const stepOf = (series: PastSeries): number => {
  const upDown = upDownOf(series)
  return upDown ? windowMs(upDown) : HOUR
}

/** The coin whose index the markets of a series settle on. */
function coinOfSeries(series: PastSeries): Coin {
  const coin = PAST_SERIES.includes(series) ? coinOfTicker(series) : null
  if (!coin)
    throw new Error(`${series} is not a series whose past can be loaded.`)
  return coin
}

export interface BarsRequest {
  series: PastSeries
  /** Close times, epoch ms, both ends included. */
  from: number
  to: number
  /**
   * The odds that are wanted: the usual ones when it is left out. What was kept of the
   * markets before their coin had its night lacks the nightly ones, so with "nightly" that
   * is no answer. What Kalshi answers has them as soon as the night is there.
   */
  numbers?: Numbers
}

/** Markets that trade at the same time and are asked for together. */
interface Group {
  filter: Pick<MarketFilter, "tickers" | "eventTicker">
  openTs: number
  closeTs: number
}

export interface BarsLoader {
  (
    request: BarsRequest,
    signal?: AbortSignal,
    /** Hears the close time of every event that was left out because Kalshi has no result for it yet. */
    onWaiting?: (closeTs: number) => void,
    /**
     * For a loader that reads a long period in parts (`jobs/saved-bars.ts`): waited for
     * before each part that comes from Kalshi. What it throws ends the loading.
     */
    beforePart?: () => Promise<void>
  ): Promise<MarketBars[]>
  /** Everything settled before this moment is only in Kalshi's archive. Not there when nothing is. */
  archiveEnd?: (signal?: AbortSignal) => Promise<number>
  /**
   * The first days of a period, as far as they are saved without a gap. Null when not even
   * the first one is. Kalshi is asked nothing. A day counts only when all its markets have
   * the odds that are wanted. Not there when nothing is saved.
   */
  saved?: (request: BarsRequest) => Promise<SavedBars | null>
}

/** Every market of a period that closed by `to`. */
export interface SavedBars {
  bars: MarketBars[]
  to: number
}

/**
 * How long a result is waited for, wherever one is: by the minute job, by
 * learning, and by the days that are saved for backtests and the archive. Kalshi's
 * weekly maintenance takes two hours, and results come in after it.
 */
export const RESULT_WAIT_MS = 3 * HOUR

/**
 * Loads the markets that closed in a period, first to close first. Those without a
 * result yet are left out. Keep the function: it remembers the charts it has read.
 * Without `nightsOf` no market has `nightly`.
 */
export function createBarsLoader(
  rest: BarsRest,
  nightsOf?: NightsOf
): BarsLoader {
  /** One reader for each coin, kept: it remembers the charts it has read. */
  const readers = new Map<string, ReturnType<typeof createIndexHistory>>()
  const indexOf = (coin: Coin): ReturnType<typeof createIndexHistory> => {
    const known = readers.get(coin.id)
    if (known) return known
    const reader = createIndexHistory(rest, coin)
    readers.set(coin.id, reader)
    return reader
  }

  /** The markets of a group, each with where it was found. */
  async function rowsOf(
    { filter, openTs, closeTs }: Group,
    marketsTs: number,
    signal?: AbortSignal
  ): Promise<(MarketRow & { archive: boolean })[]> {
    const read = async (
      wanted: Group["filter"],
      archive: boolean
    ): Promise<(MarketRow & { archive: boolean })[]> =>
      (await rest.markets({ ...wanted, archive }, signal)).map((row) => ({
        ...row,
        archive,
      }))
    if (openTs >= marketsTs) return read(filter, false)
    const archived = await read(filter, true)
    // What settled at the cutoff or later is not in the archive, and nobody says that it is missing.
    if (closeTs + RESULT_WAIT_MS < marketsTs) return archived
    const known = new Set(archived.map(({ spec }) => spec.ticker))
    const tickers = filter.tickers?.filter((ticker) => !known.has(ticker))
    if (tickers?.length === 0) return archived
    const live = await read(tickers ? { tickers } : filter, false)
    return [...archived, ...live.filter(({ spec }) => !known.has(spec.ticker))]
  }

  async function readGroup(
    group: Group,
    marketsTs: number,
    signal?: AbortSignal,
    onWaiting?: (closeTs: number) => void
  ): Promise<{ spec: Finished; candles: Candle[] }[]> {
    const rows = await rowsOf(group, marketsTs, signal)
    for (const { spec } of rows)
      if (endingOf(spec) === null) onWaiting?.(spec.closeTs)
    // All price levels of an hour or none: half of them would be another hour.
    const open = new Set(
      rows.flatMap(({ spec }) =>
        endingOf(spec) === null ? [spec.eventTicker] : []
      )
    )
    const usable = rows.flatMap(({ spec, volume, archive }) =>
      volume > 0 && !open.has(spec.eventTicker)
        ? finished(spec).map((one) => ({ spec: one, archive }))
        : []
    )
    const candles = new Map<string, Candle[]>()
    for (const archive of [true, false]) {
      const tickers = usable
        .filter((one) => one.archive === archive)
        .map(({ spec }) => spec.ticker)
      if (tickers.length === 0) continue
      const read = await rest.candles(
        tickers,
        {
          fromTs: group.openTs + MINUTE,
          toTs: group.closeTs,
          minutes: 1,
          archive,
        },
        signal
      )
      for (const [ticker, minutes] of read) candles.set(ticker, minutes)
    }
    return usable
      .map(({ spec }) => ({ spec, candles: candles.get(spec.ticker) ?? [] }))
      .sort((a, b) => a.spec.closeTs - b.spec.closeTs)
  }

  const archiveEnd = async (signal?: AbortSignal): Promise<number> =>
    (await rest.cutoff(signal)).marketsTs

  const load: BarsLoader = async (request, signal, onWaiting) => {
    const coin = coinOfSeries(request.series)
    const groups = groupsIn(request)
    const [first, last] = [groups[0], groups.at(-1)]
    if (!first || !last) return []
    const since = tradingSince(
      coin.tradingHours,
      first.openTs,
      TRADING_BEFORE_MS
    )
    const hours = Math.ceil((last.closeTs - since) / HOUR)
    const marketsTs = await archiveEnd(signal)
    // Nobody wants the rest once a part has failed. Whoever reads next would stand in line
    // behind it, for four minutes after a day of the archive.
    const givenUp = new AbortController()
    const wanted = signal
      ? AbortSignal.any([signal, givenUp.signal])
      : givenUp.signal
    const [index, found] = await Promise.all([
      indexOf(coin)(last.closeTs, hours, wanted).then((read) => {
        // A hole for want of an answer would stay in the data for good.
        if (read.failed > 0)
          throw new Error(
            `Kalshi's chart of the ${coin.name} index did not load.`
          )
        return read
      }),
      Promise.all(
        groups.map((group) => readGroup(group, marketsTs, wanted, onWaiting))
      ),
    ]).catch((error: unknown) => {
      givenUp.abort(error)
      throw error
    })

    const closes = new Map(index.minutes.map(({ ts, close }) => [ts, close]))
    const bars = found
      .flat()
      .map(({ spec, candles }) => barsOf(spec, candles, closes))
      .filter(isTradable)
    const nights = (await nightsOf?.(coin.id, last.closeTs)) ?? []
    return withNightlyOdds(
      withForecasts(bars, index.minutes, coin.tradingHours),
      index.minutes,
      nights,
      coin.tradingHours
    )
  }
  return Object.assign(load, { archiveEnd })
}

/** How far back to begin, in days. Prices from before that cost Kalshi and us many times as much work. */
const DAYS = 45
/**
 * An event that is missing although nobody said that its result is still to come:
 * Kalshi does not list it, or it had no prices to learn from. Nothing is gained by
 * waiting for it as long as for a result.
 */
const UNEXPLAINED_WAIT_MS = HOUR
/**
 * What `nextBars` reads at once. A day of hourly contracts takes more than three
 * minutes at the pace the jobs keep (`BULK_PACE`), which is nearly all the time a
 * run of learning has. The newest hours come one by one: nobody keeps the parts of what
 * is not over (`jobs/saved-bars.ts`), so a run that is cut off would read them for
 * nothing. This holds outside Kalshi's archive: see `beginningOf`.
 */
const atOnce = (series: PastSeries, behindMs: number): number =>
  series !== HOURLY ? DAY : behindMs < 6 * HOUR ? HOUR : 6 * HOUR

const lastClose = (series: PastSeries, ts: number): number =>
  Math.floor(ts / stepOf(series)) * stepOf(series)

/** Where to begin for someone who knows nothing yet, if nothing is in Kalshi's archive. */
export const startFor = (series: PastSeries, now: number): number =>
  lastClose(series, now - DAYS * DAY)

/**
 * Where to begin for someone who knows nothing yet: as far back as `startFor`, but
 * not in Kalshi's archive. There every contract costs a request of its own, so that
 * six hours of hourly contracts take nine minutes instead of one. A run that has
 * less time than that is cut off, starts over, and never gets anywhere. The archive
 * grows by a day at a time, so the first day after it is left out too.
 */
export async function beginningOf(
  load: BarsLoader,
  series: PastSeries,
  now: number,
  signal?: AbortSignal,
  numbers?: Numbers
): Promise<number> {
  const start = startFor(series, now)
  return outsideArchive(load, series, start, now, signal, numbers)
}

/**
 * `start`, or a day after the end of Kalshi's archive when that is later. What is saved need
 * not come from there: then it is `start` all the same, or the midnight after it, because a
 * dataset begins with a whole day.
 */
async function outsideArchive(
  load: BarsLoader,
  series: PastSeries,
  start: number,
  now: number,
  signal?: AbortSignal,
  numbers?: Numbers
): Promise<number> {
  const isSavedFrom = async (ts: number): Promise<boolean> => {
    const first = ts + stepOf(series)
    const found = await load.saved?.({
      series,
      from: first,
      to: first,
      numbers,
    })
    return found !== undefined && found !== null
  }
  if (await isSavedFrom(start)) return start
  const archived = await load.archiveEnd?.(signal)
  if (archived === undefined) return start
  const outside = lastClose(series, Math.min(now, archived + DAY))
  if (outside <= start) return start
  const midnight = Math.ceil(start / DAY) * DAY
  return midnight < outside && (await isSavedFrom(midnight))
    ? midnight
    : outside
}

/** Kalshi's archive never came this close. Whoever has read further need not ask where it ends. */
const NEVER_ARCHIVED_MS = 30 * DAY

/**
 * Where to go on for someone who has read everything until `through`, or null for
 * nothing yet. The archive grows, and after a long pause it holds what comes next.
 * Nobody would get out of it again, so what it holds by then is left out.
 */
export async function goOnFrom(
  load: BarsLoader,
  series: PastSeries,
  through: number | null,
  now: number,
  signal?: AbortSignal,
  numbers?: Numbers
): Promise<number> {
  if (through === null) return beginningOf(load, series, now, signal, numbers)
  if (now - through < NEVER_ARCHIVED_MS) return through
  return outsideArchive(load, series, through, now, signal, numbers)
}

export interface NextBars {
  bars: MarketBars[]
  /** Everything that closed by then is in, or will never come. */
  through: number
  /** Whether more has finished since. */
  isBehind: boolean
}

/**
 * What has finished since `through`, a day of it at most and less of the hourly
 * contracts, so that the caller can save its work as it goes. Null when that is
 * nothing. What is saved is not read from Kalshi again.
 */
export async function nextBars(
  load: BarsLoader,
  series: PastSeries,
  through: number,
  now: number,
  signal?: AbortSignal,
  numbers?: Numbers
): Promise<NextBars | null> {
  const step = stepOf(series)
  const newest = lastClose(series, now)
  const upTo = Math.min(newest, through + atOnce(series, newest - through))
  if (upTo <= through) return null
  const asked = { series, from: through + step, to: upTo, numbers }
  const waiting = new Set<number>()
  const saved = await load.saved?.(asked)
  const { bars, to } = saved ?? {
    bars: await load(asked, signal, (closeTs) => waiting.add(closeTs)),
    to: upTo,
  }
  // The newest results can still be on their way. Older ones that are missing will not come.
  const closes = new Set(bars.map(({ closeTs }) => closeTs))
  const isIn = (closeTs: number): boolean =>
    closes.has(closeTs) ||
    now - closeTs >=
      (waiting.has(closeTs) ? RESULT_WAIT_MS : UNEXPLAINED_WAIT_MS)
  let counted = through
  while (counted + step <= to && isIn(counted + step)) counted += step
  return counted === through
    ? null
    : {
        bars: bars.filter(({ closeTs }) => closeTs <= counted),
        through: counted,
        isBehind: to < newest,
      }
}

/**
 * How many events of a series close in a period, whether or not Kalshi has them. None
 * does while the price behind the series is not made.
 */
export function eventsIn(request: BarsRequest): number {
  const upDown = upDownOf(request.series)
  // A group is one event of the hourly contracts, and many of the short ones.
  return upDown === null
    ? groupsIn(request).length
    : closesIn(request, upDown).length
}

/**
 * Whether nothing of a series closes on the UTC day that ends at this midnight, because
 * the price behind it is not made: a weekend or a holiday. Never true for a price that is
 * made around the clock. A day on which Kalshi has nothing for another reason is not
 * closed: something is missing then.
 */
export const isClosedDay = (series: PastSeries, dayEnd: number): boolean =>
  eventsIn({ series, from: dayEnd - DAY + MINUTE, to: dayEnd }) === 0

/** When the windows of a series close in a period. The weekly maintenance is not left out: Kalshi answers nothing for those. */
function closesIn({ from, to }: BarsRequest, of: UpDownSeries): number[] {
  const step = windowMs(of)
  const closes: number[] = []
  for (let next = Math.ceil(from / step) * step; next <= to; next += step)
    if (priceIsMade(next, of)) closes.push(next)
  return closes
}

/** Whether a market was settled at a value between yes and no. */
export const isBetween = ({ result }: Pick<MarketBars, "result">): boolean =>
  typeof result === "number"

/** How many of these markets were. */
export const countBetween = (
  markets: readonly Pick<MarketBars, "result">[]
): number => markets.filter(isBetween).length

type Finished = Omit<MarketSpec, "floorStrike" | "result"> &
  Pick<MarketBars, "floorStrike" | "result">

/**
 * The market once it can be used, or nothing. One that was settled between yes and no
 * stays in: a rule that held it got that value, and a backtest that left it out would
 * hide what it made there. Learning leaves it out by itself.
 */
function finished(spec: MarketSpec): Finished[] {
  const { floorStrike } = spec
  const result = endingOf(spec)
  return floorStrike === null || result === null
    ? []
    : [{ ...spec, floorStrike, result }]
}

function groupsIn(request: BarsRequest): Group[] {
  const { series, from, to } = request
  const upDown = upDownOf(series)
  if (!upDown) {
    // The 5 PM events trade for a day or a week, which is another game.
    const count = Math.max(0, Math.floor((to - from) / HOUR) + 1)
    return nextEvents(HOURLY, from - 1, count)
      .filter(({ length, closeTs }) => length === "hour" && closeTs <= to)
      .map(({ eventTicker, openTs, closeTs }) => ({
        filter: { eventTicker },
        openTs,
        closeTs,
      }))
  }
  const step = windowMs(upDown)
  const together = windowsTogether(upDown.minutes)
  const runs: { openTs: number; closeTs: number; tickers: string[] }[] = []
  for (const closeTs of closesIn(request, upDown)) {
    const ticker = formatMarket({ series, closeTs, strike: { kind: "updown" } })
    const run = runs.at(-1)
    // A closed night ends a run, or its candles would be asked for along with the others.
    if (run?.closeTs === closeTs - step && run.tickers.length < together) {
      run.closeTs = closeTs
      run.tickers.push(ticker)
    } else runs.push({ openTs: closeTs - step, closeTs, tickers: [ticker] })
  }
  return runs.map(({ tickers, ...times }) => ({
    filter: { tickers },
    ...times,
  }))
}

/** Without what the page would have said about them at the time. */
type PlainBars = Omit<MarketBars, keyof PastForecasts>

/** Zeros where nobody was there. */
const orZero = (price: Price | undefined): Price =>
  price === undefined || price >= PRICE_ONE ? 0 : price

function barsOf(
  spec: Finished,
  candles: readonly Candle[],
  closes: ReadonlyMap<number, number>
): PlainBars {
  const { ticker, kind, openTs, closeTs, floorStrike, capStrike, result } = spec
  const length = (closeTs - openTs) / MINUTE
  const column = (): Uint16Array => new Uint16Array(length)
  const [bid, ask, low, high] = [column(), column(), column(), column()]
  const byEnd = new Map(candles.map((candle) => [candle.endTs, candle]))
  for (let bar = 0; bar < length; bar++) {
    const candle = byEnd.get(openTs + (bar + 1) * MINUTE)
    // Kalshi leaves out minutes in which nothing changed.
    bid[bar] = candle ? orZero(candle.bid?.close) : (bid[bar - 1] ?? 0)
    ask[bar] = candle ? orZero(candle.ask?.close) : (ask[bar - 1] ?? 0)
    low[bar] = candle?.price?.low ?? 0
    high[bar] = candle?.price?.high ?? 0
  }
  const indexFrom = (ts: number, count: number): Float64Array =>
    Float64Array.from(
      { length: count },
      (_, i) => closes.get(ts + i * MINUTE) ?? 0
    )
  return {
    ticker,
    kind,
    openTs,
    closeTs,
    floorStrike,
    capStrike,
    result,
    // Both are left out for Bitcoin, so that its saved days stay as they are.
    ...(spec.decimals !== undefined && { decimals: spec.decimals }),
    ...(spec.coin !== undefined && { coin: spec.coin }),
    stepMs: MINUTE,
    bid,
    ask,
    low,
    high,
    bigNet: new Float32Array(length),
    index: indexFrom(openTs + MINUTE, length),
    history: indexFrom(openTs - MINUTES_BEFORE * MINUTE, MINUTES_BEFORE + 1),
  }
}

/** Most rungs of a ladder never have a buyer and a seller at the same time. */
const isTradable = ({ bid, ask }: PlainBars): boolean =>
  bid.some((price, bar) => price > 0 && (ask[bar] ?? 0) > 0)

function withForecasts(
  bars: readonly PlainBars[],
  minutes: readonly MinuteClose[],
  tradingHours: TradingHours
): MarketBars[] {
  const forecasts = pastForecasts(bars, minutes, undefined, tradingHours)
  return bars.flatMap((one, i) => {
    const said = forecasts[i]
    return said ? [{ ...one, ...said }] : []
  })
}
