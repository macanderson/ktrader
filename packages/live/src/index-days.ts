/**
 * A coin's index by the minute, kept for as long as the price model learns from it:
 * how much it moved in every minute, and the price at the end of each.
 *
 * One document per coin and UTC day, "index/<coin>/<yyyy-mm-dd>.json". A day is saved
 * once, when it is over and nothing of it is still on its way, and never changed. So
 * a job that is cut off goes on with the next day that is missing.
 *
 * The readings come from Kalshi's chart of the index. Where the chart has a hole, the
 * steps of Bitstamp's minute prices stand in, as in the study behind the model.
 */
import { minuteMoves } from "@ktrader/core/pricing/nightly"
import type { MinuteClose } from "@ktrader/core/pricing/volatility"
import type { DocumentStore, JsonDocument } from "@ktrader/db"
import { jsonDocument } from "@ktrader/db"
import { isAmount, isCount, isMoment, listOf, shape } from "@ktrader/db/check"
import type { Check } from "@ktrader/db/check"
import { loadBitstampCandles, mergeCandles } from "@ktrader/feeds/history"
import type { createIndexHistory } from "@ktrader/kalshi/chart"
import type { Coin } from "@ktrader/kalshi/coins"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const MINUTES_A_DAY = DAY / MINUTE
/** The chart of an event is whole seconds after its end. A minute that is still missing after this long is a hole. */
const LATE_MS = HOUR
/** How long after its end a day waits for a source that does not answer. After that it goes on without it. */
const PATIENCE_MS = DAY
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
  /** The price at the end of each. */
  closes: number[]
  /** How many of these minutes the index does not have. */
  filled: number
}

const everyMinute =
  (check: Check<number>): Check<number[]> =>
  (value): value is number[] =>
    listOf(check)(value) && value.length === MINUTES_A_DAY

const isPrice: Check<number> = (value): value is number =>
  isAmount(value) && value > 0

const isDay = shape<IndexDay>({
  to: isMoment,
  moved: everyMinute(isAmount),
  closes: everyMinute(isPrice),
  filled: isCount,
})

const folderOf = (coin: string): string => `index/${coin}/`
/** "2027-03-09" for the day that ends when 10 March begins. */
const dayName = (to: number): string =>
  new Date(to - DAY).toISOString().slice(0, 10)

const documentOf = (coin: string, to: number): JsonDocument<IndexDay> =>
  jsonDocument(`${folderOf(coin)}${dayName(to)}.json`, (saved) =>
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

/** Every minute from midnight `from` to midnight `to`, oldest first. Null when a day of them is missing. */
export async function readIndexMinutes(
  store: DocumentStore,
  coin: string,
  from: number,
  to: number
): Promise<MinuteClose[] | null> {
  const days = await readIndexDays(store, coin, from, to)
  return days && days.flatMap(minutesOf)
}

const minutesOf = ({ to, moved, closes }: IndexDay): MinuteClose[] =>
  closes.map((close, i) => ({
    ts: to - DAY + (i + 1) * MINUTE,
    close,
    moved: moved[i] ?? 0,
  }))

/** Removes the days that ended before `before`, and says how many. */
export async function removeIndexDays(
  store: DocumentStore,
  coin: string,
  before: number
): Promise<number> {
  const old = (await listIndexDays(store, coin)).filter((to) => to < before)
  await store.remove(old.map((to) => `${folderOf(coin)}${dayName(to)}.json`))
  return old.length
}

export interface IndexSources {
  /** `createIndexHistory` of the coin. Keep one while going back day by day: a chart that two days share is read once. */
  readIndex: ReturnType<typeof createIndexHistory>
  loadCandles?: typeof loadBitstampCandles
}

/**
 * Reads the day of a coin's index that ended at midnight `to`. Null while its last
 * minutes are still on their way: ask again later. Fails when a source does not
 * answer, in words for a person. A day after the end it goes on without that source.
 */
export async function loadIndexDay(
  coin: Coin,
  to: number,
  now: number,
  { readIndex, loadCandles = loadBitstampCandles }: IndexSources
): Promise<IndexDay | null> {
  const from = to - DAY
  const isPatient = now - to < PATIENCE_MS
  // The first minute begins with the last reading of the day before, so that chart comes along.
  const { minutes, failed } = await readIndex(to - 1, DAY / HOUR)
  if (failed > 0 && isPatient)
    throw new Error(`Kalshi's chart of the ${coin.name} index did not load.`)
  const index = new Map(
    minutes
      .filter(({ ts }) => ts > from && ts <= to)
      .map((minute) => [minute.ts, minute])
  )
  const holes: number[] = []
  for (let ts = from + MINUTE; ts <= to; ts += MINUTE)
    if (!index.has(ts)) holes.push(ts)
  const newest = holes.at(-1)
  if (newest !== undefined && now - newest < LATE_MS) return null

  const spot =
    newest === undefined
      ? []
      : await loadCandles({
          symbol: coin.id,
          from: from - TRADE_BEFORE_MS,
          to,
        }).then(
          (candles) => mergeCandles([candles], from - TRADE_BEFORE_MS, to),
          (error: unknown) => {
            if (!isPatient) return []
            const why = error instanceof Error ? ` ${error.message}` : ""
            throw new Error(
              `Bitstamp's prices of ${coin.name} did not load.${why}`
            )
          }
        )
  const closes = closesOf(index, spot, from, to)
  if (!closes)
    throw new Error(
      `Neither Kalshi nor Bitstamp has a price of ${coin.name} on ${dayName(to)}.`
    )
  const { moved } = minuteMoves([...index.values()], spot, from + MINUTE, to)
  return { to, moved: [...moved], closes, filled: holes.length }
}

/** The last known price at the end of every minute. Null when there is none in the whole day. */
function closesOf(
  index: ReadonlyMap<number, MinuteClose>,
  spot: readonly MinuteClose[],
  from: number,
  to: number
): number[] | null {
  const traded = new Map(spot.map(({ ts, close }) => [ts, close]))
  const closes: (number | null)[] = []
  let last: number | null = null
  for (let ts = from + MINUTE; ts <= to; ts += MINUTE) {
    last = index.get(ts)?.close ?? traded.get(ts) ?? last
    closes.push(last)
  }
  const first = closes.find((close) => close !== null)
  return first === undefined || first === null
    ? null
    : closes.map((close) => close ?? first)
}
