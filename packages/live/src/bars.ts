/**
 * Finished Bitcoin markets, minute by minute, for the backtester and for rating
 * the rules on what just happened. Prices come from Kalshi's candles, the index
 * from its charts, and our own odds are worked out again as they were then.
 */
import type { MarketBars, MarketSpec, Price, Side } from "@ktrader/core"
import { PRICE_ONE } from "@ktrader/core"
import { pastForecasts } from "@ktrader/core/pricing/past-forecasts"
import type { PastForecasts } from "@ktrader/core/pricing/past-forecasts"
import type { MinuteClose } from "@ktrader/core/pricing/volatility"
import { createIndexHistory } from "@ktrader/kalshi/chart"
import type { Candle } from "@ktrader/kalshi/normalize"
import type { KalshiRest, MarketFilter } from "@ktrader/kalshi/rest"
import { formatMarket, nextEvents } from "@ktrader/kalshi/tickers"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const WINDOW = 15 * MINUTE
/** What signals may look back on from the open. */
const MINUTES_BEFORE = 30
/** The forecast behind our odds needs a day, and Kalshi's weekly maintenance leaves a hole of two hours. */
const HOURS_BEFORE = 30
/** Kalshi sends 10,000 candles at a time: 25 windows for the six hours they take. */
const WINDOWS_TOGETHER = 25

export type BarsRest = Pick<
  KalshiRest,
  "markets" | "candles" | "cutoff" | "read"
>

/** The series that finished markets can be loaded for. */
export const PAST_SERIES = ["KXBTC15M", "KXBTCD"] as const
export type PastSeries = (typeof PAST_SERIES)[number]
/** The time from one close to the next. */
export const STEPS: Record<PastSeries, number> = {
  KXBTC15M: WINDOW,
  KXBTCD: HOUR,
}

export interface BarsRequest {
  series: PastSeries
  /** Close times, epoch ms, both ends included. */
  from: number
  to: number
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
    onWaiting?: (closeTs: number) => void
  ): Promise<MarketBars[]>
  /** Everything settled before this moment is only in Kalshi's archive. Not there when nothing is. */
  archiveEnd?: (signal?: AbortSignal) => Promise<number>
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
 */
export function createBarsLoader(rest: BarsRest): BarsLoader {
  const readIndex = createIndexHistory(rest)

  async function readGroup(
    { filter, openTs, closeTs }: Group,
    archive: boolean,
    signal?: AbortSignal,
    onWaiting?: (closeTs: number) => void
  ): Promise<{ spec: Finished; candles: Candle[] }[]> {
    const rows = await rest.markets({ ...filter, archive }, signal)
    for (const { spec } of rows) if (!spec.result) onWaiting?.(spec.closeTs)
    // All price levels of an hour or none: half of them would be another hour.
    const open = new Set(
      rows.flatMap(({ spec }) => (spec.result ? [] : [spec.eventTicker]))
    )
    const specs = rows.flatMap(({ spec, volume }) =>
      volume > 0 && isFinished(spec) && !open.has(spec.eventTicker)
        ? [spec]
        : []
    )
    const candles = await rest.candles(
      specs.map(({ ticker }) => ticker),
      { fromTs: openTs + MINUTE, toTs: closeTs, minutes: 1, archive },
      signal
    )
    return specs.map((spec) => ({
      spec,
      candles: candles.get(spec.ticker) ?? [],
    }))
  }

  const archiveEnd = async (signal?: AbortSignal): Promise<number> =>
    (await rest.cutoff(signal)).marketsTs

  const load: BarsLoader = async (request, signal, onWaiting) => {
    const groups = groupsIn(request)
    const [first, last] = [groups[0], groups.at(-1)]
    if (!first || !last) return []
    const hours = Math.ceil((last.closeTs - first.openTs) / HOUR) + HOURS_BEFORE
    const marketsTs = await archiveEnd(signal)
    const [index, found] = await Promise.all([
      readIndex(last.closeTs, hours),
      Promise.all(
        groups.map((group) =>
          readGroup(group, group.openTs < marketsTs, signal, onWaiting)
        )
      ),
    ])
    // A hole for want of an answer would stay in the data for good.
    if (index.failed > 0)
      throw new Error("Kalshi's chart of the Bitcoin index did not load.")

    const closes = new Map(index.minutes.map(({ ts, close }) => [ts, close]))
    const bars = found
      .flat()
      .map(({ spec, candles }) => barsOf(spec, candles, closes))
      .filter(isTradable)
    return withForecasts(bars, index.minutes)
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
 * run of learning has. This holds outside Kalshi's archive: see `beginningOf`.
 */
const AT_ONCE: Record<PastSeries, number> = {
  KXBTC15M: DAY,
  KXBTCD: 6 * HOUR,
}

const lastClose = (series: PastSeries, ts: number): number =>
  Math.floor(ts / STEPS[series]) * STEPS[series]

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
  signal?: AbortSignal
): Promise<number> {
  return outsideArchive(load, series, startFor(series, now), now, signal)
}

/** `start`, or a day after the end of Kalshi's archive when that is later. */
async function outsideArchive(
  load: BarsLoader,
  series: PastSeries,
  start: number,
  now: number,
  signal?: AbortSignal
): Promise<number> {
  const archived = await load.archiveEnd?.(signal)
  return archived === undefined
    ? start
    : Math.max(start, lastClose(series, Math.min(now, archived + DAY)))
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
  signal?: AbortSignal
): Promise<number> {
  if (through === null) return beginningOf(load, series, now, signal)
  if (now - through < NEVER_ARCHIVED_MS) return through
  return outsideArchive(load, series, through, now, signal)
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
 * nothing.
 */
export async function nextBars(
  load: BarsLoader,
  series: PastSeries,
  through: number,
  now: number,
  signal?: AbortSignal
): Promise<NextBars | null> {
  const step = STEPS[series]
  const newest = lastClose(series, now)
  const to = Math.min(newest, through + AT_ONCE[series])
  if (to <= through) return null
  const waiting = new Set<number>()
  const bars = await load(
    { series, from: through + step, to },
    signal,
    (closeTs) => waiting.add(closeTs)
  )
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
 * When the market before the one that opened at `openTs` opened. The hour that
 * ends at 5 PM in New York is skipped: its price levels trade for a day or a week.
 */
export function openBefore(series: PastSeries, openTs: number): number {
  let before = openTs - STEPS[series]
  if (series === "KXBTCD") while (!isPlainHour(before + HOUR)) before -= HOUR
  return before
}

function isPlainHour(closeTs: number): boolean {
  const [next] = nextEvents("KXBTCD", closeTs - 1, 1)
  return next?.closeTs === closeTs && next.length === "hour"
}

/** How many events of a series close in a period, whether or not Kalshi has them. */
export function eventsIn(request: BarsRequest): number {
  const { series, from, to } = request
  // A group is one event of the hourly contracts, and many of the short ones.
  if (series === "KXBTCD") return groupsIn(request).length
  return Math.max(0, Math.floor(to / WINDOW) - Math.ceil(from / WINDOW) + 1)
}

type Finished = MarketSpec & { floorStrike: number; result: Side }

const isFinished = (spec: MarketSpec): spec is Finished =>
  spec.floorStrike !== null && spec.result !== null

function groupsIn({ series, from, to }: BarsRequest): Group[] {
  if (series === "KXBTCD") {
    // The 5 PM events trade for a day or a week, which is another game.
    const count = Math.max(0, Math.floor((to - from) / HOUR) + 1)
    return nextEvents(series, from - 1, count)
      .filter(({ length, closeTs }) => length === "hour" && closeTs <= to)
      .map(({ eventTicker, openTs, closeTs }) => ({
        filter: { eventTicker },
        openTs,
        closeTs,
      }))
  }
  const groups: Group[] = []
  let next = Math.ceil(from / WINDOW) * WINDOW
  while (next <= to) {
    const openTs = next - WINDOW
    const tickers: string[] = []
    for (; next <= to && tickers.length < WINDOWS_TOGETHER; next += WINDOW)
      tickers.push(
        formatMarket({ series, closeTs: next, strike: { kind: "updown" } })
      )
    groups.push({ filter: { tickers }, openTs, closeTs: next - WINDOW })
  }
  return groups
}

/** Without what the page would have said about them at the time. */
type PlainBars = Omit<MarketBars, keyof PastForecasts>

/** Zeros where nobody was there. */
const orZero = (price: Price | undefined): Price =>
  price === undefined || price >= PRICE_ONE ? 0 : price

function barsOf(
  { ticker, kind, openTs, closeTs, floorStrike, capStrike, result }: Finished,
  candles: readonly Candle[],
  closes: ReadonlyMap<number, number>
): PlainBars {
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
  minutes: readonly MinuteClose[]
): MarketBars[] {
  const forecasts = pastForecasts(bars, minutes)
  return bars.flatMap((one, i) => {
    const said = forecasts[i]
    return said ? [{ ...one, ...said }] : []
  })
}
