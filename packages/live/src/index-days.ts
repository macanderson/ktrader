/**
 * A coin's index by the minute, kept for as long as the price model learns from it:
 * how much it moved in every minute, and the price at the end of each.
 *
 * One document per coin and UTC day, "index/<coin>/<yyyy-mm-dd>.json". A day is saved
 * once, when it is over and nothing of it is still on its way, and never changed. So
 * a job that is cut off goes on with the next day that is missing.
 *
 * The readings come from Kalshi's chart of the index. Where the chart has a hole, the
 * moves are those of Bitstamp's minute prices, as in the study behind the model, and
 * the price stays unknown: contracts settle on the index and on nothing else.
 *
 * A minute in which the price is not made (`Coin.tradingHours`) is no hole. It has no
 * move, and a price only where the chart repeats the last one. Whoever reads the days
 * leaves these minutes out by the same hours.
 */
import { minuteMoves } from "@ktrader/core/pricing/nightly"
import type { MinuteClose } from "@ktrader/core/pricing/volatility"
import { isTradingMinute, tradingMs } from "@ktrader/core/trading-hours"
import type { DocumentStore, JsonDocument } from "@ktrader/db"
import { jsonDocument } from "@ktrader/db"
import { isAmount, isMoment, listOf, orNull, shape } from "@ktrader/db/check"
import type { Check } from "@ktrader/db/check"
import { loadBitstampCandles, mergeCandles } from "@ktrader/feeds/history"
import { createIndexHistory } from "@ktrader/kalshi/chart"
import type { Coin } from "@ktrader/kalshi/coins"
import { KalshiError } from "@ktrader/kalshi/rest"
import type { KalshiRest } from "@ktrader/kalshi/rest"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const MINUTES_A_DAY = DAY / MINUTE
/** The chart of an event is whole seconds after its end. A minute that is still missing after this long is a hole. */
const LATE_MS = HOUR
/** How long before the day the last trade on Bitstamp may have been. */
const TRADE_BEFORE_MS = HOUR
/** Documents that are read at the same time. */
const AT_ONCE = 16

/** One UTC day. The minute that ends at its last midnight belongs to it, the one that ends at its first does not. */
export interface IndexDay {
  /** Its last midnight. */
  to: number
  /** For each of the 1,440 minutes, the first one first: four squared 15-second steps of the log price, added up. */
  moved: number[]
  /** The index at the end of each. Null for a minute that the chart does not have. */
  closes: (number | null)[]
}

const everyMinute =
  <T>(check: Check<T>): Check<T[]> =>
  (value): value is T[] =>
    listOf(check)(value) && value.length === MINUTES_A_DAY

const isPrice: Check<number> = (value): value is number =>
  isAmount(value) && value > 0

const isDay = shape<IndexDay>({
  to: isMoment,
  moved: everyMinute(isAmount),
  closes: everyMinute(orNull(isPrice)),
})

const folderOf = (coin: string): string => `index/${coin}/`
/** "2027-03-09" for the day that ends when 10 March begins. */
const dayName = (to: number): string =>
  new Date(to - DAY).toISOString().slice(0, 10)

const documentOf = (coin: string, to: number): JsonDocument<IndexDay> =>
  jsonDocument(nameOf(coin, to), (saved) =>
    isDay(saved) && saved.to === to ? saved : null
  )

export const saveIndexDay = (
  store: DocumentStore,
  coin: string,
  day: IndexDay
): Promise<void> => documentOf(coin, day.to).save(store, day)

/** The day that ends at midnight `to`. Null when it was never saved, or is damaged. */
export const readIndexDay = async (
  store: DocumentStore,
  coin: string,
  to: number
): Promise<IndexDay | null> => (await documentOf(coin, to).load(store)).value

/** The last midnight of every day that is saved, oldest first. */
export async function listIndexDays(
  store: DocumentStore,
  coin: string
): Promise<number[]> {
  const found: number[] = []
  let next: string | null = null
  do {
    const page = await store.list(folderOf(coin), next)
    for (const { name } of page.documents) {
      const day = Date.parse(
        name.slice(folderOf(coin).length).replace(/\.json$/, "")
      )
      if (Number.isFinite(day)) found.push(day + DAY)
    }
    next = page.next
  } while (next !== null)
  return found.sort((a, b) => a - b)
}

/** Every whole day from midnight `from` to midnight `to`, oldest first. Null when one is missing. */
export async function readIndexDays(
  store: DocumentStore,
  coin: string,
  from: number,
  to: number
): Promise<IndexDay[] | null> {
  const ends: number[] = []
  for (let end = from + DAY; end <= to; end += DAY) ends.push(end)
  const days: IndexDay[] = []
  for (let at = 0; at < ends.length; at += AT_ONCE) {
    const some = await Promise.all(
      ends.slice(at, at + AT_ONCE).map((end) => readIndexDay(store, coin, end))
    )
    for (const day of some) {
      if (!day) return null
      days.push(day)
    }
  }
  return days
}

/** The minutes of these days that the index has, oldest first. */
export const minutesOf = (days: readonly IndexDay[]): MinuteClose[] =>
  days.flatMap(({ to, moved, closes }) =>
    closes.flatMap((close, i) =>
      close === null
        ? []
        : [
            {
              ts: to - DAY + (i + 1) * MINUTE,
              close,
              moved: moved[i],
            },
          ]
    )
  )

const nameOf = (coin: string, to: number): string =>
  `${folderOf(coin)}${dayName(to)}.json`

export const removeIndexDay = (
  store: DocumentStore,
  coin: string,
  to: number
): Promise<void> => store.remove([nameOf(coin, to)])

/** Removes the days that ended before `before` and that nobody needs any more, and says how many. */
export async function removeIndexDays(
  store: DocumentStore,
  coin: string,
  before: number,
  isNeeded: (to: number) => boolean = () => false
): Promise<number> {
  const old = (await listIndexDays(store, coin)).filter(
    (to) => to < before && !isNeeded(to)
  )
  await store.remove(old.map((to) => nameOf(coin, to)))
  return old.length
}

/**
 * Reads the day of one coin's index that ended at midnight `to`. Null while its last
 * minutes are still on their way: ask again later. Fails when a source does not
 * answer, in words for a person. Without `isPatient` it goes on without that source.
 */
export type ReadIndexDay = (
  to: number,
  now: number,
  isPatient: boolean
) => Promise<IndexDay | null>

/** The answer, or `nothing` where Kalshi never had what was asked for: that is a hole, and asking again does not fill it. */
export const orNothing = <Answer>(
  answer: Promise<Answer>,
  nothing: Answer
): Promise<Answer> =>
  answer.catch((error: unknown) => {
    if (error instanceof KalshiError && error.status === 404) return nothing
    throw error
  })

/** What `rest` reads, with nothing in the place of an event that Kalshi never had. */
export const withoutUnknown = (
  rest: Pick<KalshiRest, "read">
): Pick<KalshiRest, "read"> => ({
  read: (path, call) => orNothing(rest.read(path, call), {}),
})

/**
 * Reads a coin's index day by day. Keep the result while going back in time: a chart
 * that two days share is read once. For a day on which the price is never made nobody is
 * asked.
 */
export function createIndexDays(
  rest: Pick<KalshiRest, "read">,
  coin: Coin,
  loadCandles = loadBitstampCandles
): ReadIndexDay {
  const readIndex = createIndexHistory(withoutUnknown(rest), coin)
  const { tradingHours } = coin
  return async (to, now, isPatient) => {
    const from = to - DAY
    if (tradingMs(tradingHours, from, to) === 0)
      return {
        to,
        moved: new Array<number>(MINUTES_A_DAY).fill(0),
        closes: new Array<null>(MINUTES_A_DAY).fill(null),
      }
    // The first minute begins with the last reading of the day before, so that chart comes along.
    const { minutes, failed } = await readIndex(to - 1, DAY / HOUR)
    if (failed > 0 && isPatient)
      throw new Error(`Kalshi's chart of the ${coin.name} index did not load.`)
    const index = minutes.filter(({ ts }) => ts > from && ts <= to)
    const known = new Map(index.map(({ ts, close }) => [ts, close]))
    const ends = Array.from(
      { length: MINUTES_A_DAY },
      (_, i) => from + (i + 1) * MINUTE
    )
    /** The newest minute that is missing. One of a closed night is not. */
    const newest = ends.findLast(
      (ts) => !known.has(ts) && isTradingMinute(tradingHours, ts)
    )
    if (newest !== undefined && now - newest < LATE_MS) return null

    const began = from - TRADE_BEFORE_MS
    const spot =
      newest === undefined || coin.pair === null
        ? []
        : await loadCandles({ symbol: coin.pair, from: began, to }).then(
            (candles) => mergeCandles([candles], began, to),
            (error: unknown) => {
              if (!isPatient) return []
              const why = error instanceof Error ? ` ${error.message}` : ""
              throw new Error(
                `Bitstamp's prices of ${coin.name} did not load.${why}`
              )
            }
          )
    if (index.length === 0 && spot.length === 0)
      throw new Error(
        `Neither Kalshi nor Bitstamp has a price of ${coin.name} on ${dayName(to)}.`
      )
    const { moved } = minuteMoves(index, spot, from + MINUTE, to)
    return {
      to,
      moved: [...moved],
      closes: ends.map((ts) => known.get(ts) ?? null),
    }
  }
}
