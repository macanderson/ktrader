/**
 * The prices that Kalshi settles its currency, index, yield, metal and oil contracts on,
 * kept as Kalshi's charts drew them: one value a second where it has 15-minute
 * contracts, and one a minute elsewhere. `jobs/underlying-values.ts` saves them.
 *
 * One compressed document per underlying and UTC day,
 * "underlyings/<id>/<yyyy-mm-dd>.json.gz". `readUnderlyingValues` is the one way to read
 * them, for studies and later for a source of prices.
 *
 * They are for the owner alone: no page and no customer gets them. Whether Kalshi's terms
 * allow a model to learn from them is an open question, so no model is trained on them
 * until it is answered.
 */
import { gunzipSync, gzipSync } from "node:zlib"

import { tradingStretches } from "@ktrader/core/trading-hours"
import type { DocumentStore } from "@ktrader/db"
import { isId, isMoment, isNumber, listOf, shape } from "@ktrader/db/check"
import type { Check } from "@ktrader/db/check"
import type { UnderlyingChart } from "@ktrader/kalshi/underlying-charts"
import type { ChartValues } from "@ktrader/kalshi/underlying-events"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const DAY = 24 * 60 * MINUTE

/** From one moment up to another, which no longer belongs to it. */
export type Span = [from: number, to: number]

/** Values that follow each other without a hole. The first one is that of the second or minute that begins at `from`. */
export interface ValueRun {
  from: number
  values: number[]
}

/** What is saved of one underlying on one UTC day. The same charts always make the same document. */
export interface UnderlyingDay {
  /** `UnderlyingChart.id`: "GOLD". */
  id: string
  /** "2026-12-29", in UTC. */
  day: string
  /** Who makes the price, as `UnderlyingChart.source` names it. All of it was read from Kalshi's charts. */
  source: string
  /** When its market was closed. Time of the day that is in none of these and has no value is a gap. */
  closed: Span[]
  /** The events whose charts the values are from. */
  events: string[]
  /** The events that had no chart, or none that can be used, also when Kalshi was asked a second time. */
  without: string[]
  /** Oldest first. */
  seconds: ValueRun[]
  /** Oldest first. A minute's value is that of its last second, so a minute is only here while that second is not in `seconds`. */
  minutes: ValueRun[]
}

const isSpan: Check<Span> = (value): value is Span =>
  Array.isArray(value) && value.length === 2 && value.every(isMoment)
const isRuns = listOf(
  shape<ValueRun>({ from: isMoment, values: listOf(isNumber) })
)
const isDay = shape<UnderlyingDay>({
  id: isId,
  day: isId,
  source: isId,
  closed: listOf(isSpan),
  events: listOf(isId),
  without: listOf(isId),
  seconds: isRuns,
  minutes: isRuns,
})

/** The first midnight of the UTC day of a moment. */
export const dayStartOf = (ts: number): number => Math.floor(ts / DAY) * DAY
/** "2026-12-29" */
export const dayNameOf = (ts: number): string =>
  new Date(ts).toISOString().slice(0, 10)
const nameOf = (id: string, day: string): string =>
  `underlyings/${id}/${day}.json.gz`

/** A day of which nothing is saved yet. It already says when its market is closed. */
export function emptyUnderlyingDay(
  { id, source, tradingHours }: UnderlyingChart,
  start: number
): UnderlyingDay {
  const end = start + DAY
  return {
    id,
    day: dayNameOf(start),
    source,
    closed: withoutSpans(
      tradingStretches(tradingHours, start, end),
      start,
      end
    ),
    events: [],
    without: [],
    seconds: [],
    minutes: [],
  }
}

/** What is left of a time when some parts of it, sorted by their beginning, are taken out. */
function withoutSpans(
  spans: Iterable<readonly [number, number]>,
  from: number,
  to: number
): Span[] {
  const left: Span[] = []
  let reached = from
  for (const [start, end] of spans) {
    if (start > reached) left.push([reached, Math.min(start, to)])
    reached = Math.max(reached, end)
    if (reached >= to) return left
  }
  if (reached < to) left.push([reached, to])
  return left
}

const timesOf = (
  runs: readonly ValueRun[],
  everyMs: number
): Map<number, number> =>
  new Map(
    runs.flatMap(({ from, values }) =>
      values.map((value, i) => [from + i * everyMs, value] as const)
    )
  )

function runsOf(
  values: ReadonlyMap<number, number>,
  everyMs: number
): ValueRun[] {
  const runs: ValueRun[] = []
  let expected = NaN
  for (const [ts, value] of [...values].sort(([a], [b]) => a - b)) {
    if (ts !== expected) runs.push({ from: ts, values: [] })
    runs.at(-1)?.values.push(value)
    expected = ts + everyMs
  }
  return runs
}

/** The day with the values of more charts. What is saved already stays as it is, and of two new values for one moment the first is taken. */
export function withUnderlyingValues(
  day: UnderlyingDay,
  charts: readonly Pick<ChartValues, "everyMs" | "points">[]
): UnderlyingDay {
  const seconds = timesOf(day.seconds, SECOND)
  const minutes = timesOf(day.minutes, MINUTE)
  for (const { everyMs, points } of charts) {
    const values = everyMs === SECOND ? seconds : minutes
    for (const { ts, value } of points)
      if (!values.has(ts)) values.set(ts, value)
  }
  for (const ts of minutes.keys())
    if (seconds.has(ts + MINUTE - SECOND)) minutes.delete(ts)
  return {
    ...day,
    seconds: runsOf(seconds, SECOND),
    minutes: runsOf(minutes, MINUTE),
  }
}

/** When the oldest and the newest value of a day became known. Null when it has none. */
export function knownIn({ seconds, minutes }: UnderlyingDay): Span | null {
  const bounds = [
    ...[seconds[0], seconds.at(-1)].map((run) => [run, SECOND] as const),
    ...[minutes[0], minutes.at(-1)].map((run) => [run, MINUTE] as const),
  ].flatMap(([run, everyMs]) =>
    run ? [run.from + everyMs, run.from + run.values.length * everyMs] : []
  )
  return bounds.length === 0 ? null : [Math.min(...bounds), Math.max(...bounds)]
}

/** A document that cannot be read. What is in it must not be taken for nothing and written over. */
export class DamagedDayError extends Error {
  override readonly name = "DamagedDayError"
}

/** The day that begins at `start`. Null when nothing was saved. Fails with a `DamagedDayError` when the document is damaged. */
export async function readUnderlyingDay(
  store: DocumentStore,
  id: string,
  start: number
): Promise<UnderlyingDay | null> {
  const name = nameOf(id, dayNameOf(start))
  const found = await store.read(name)
  if (!found) return null
  let saved: unknown = null
  try {
    saved = JSON.parse(gunzipSync(found.body).toString("utf8"))
  } catch {
    // Said below, as for a document of the wrong shape.
  }
  if (!isDay(saved) || saved.id !== id)
    throw new DamagedDayError(`${name} is damaged.`)
  return saved
}

export async function saveUnderlyingDay(
  store: DocumentStore,
  day: UnderlyingDay
): Promise<void> {
  await store.write(
    nameOf(day.id, day.day),
    gzipSync(Buffer.from(JSON.stringify(day)))
  )
}

export interface UnderlyingValue {
  /**
   * The moment it was known: the end of the second or minute that it closes. Kalshi
   * names it after the beginning.
   */
  ts: number
  value: number
  /** A second or a minute, in ms. */
  everyMs: number
}

export interface UnderlyingValues {
  /** Oldest first. After a market closes, the last few minutes in which its closing value is still worked out. */
  values: UnderlyingValue[]
  /** When its market was closed. */
  closed: Span[]
  /** Time in which it was open and nothing is saved, also because its day was not read yet. */
  gaps: Span[]
}

/**
 * The values of one underlying that became known from `from` to `to`, and none that was
 * known later than `to`. A day of seconds is 86,400 values: ask for a few days at a time.
 */
export async function readUnderlyingValues(
  store: DocumentStore,
  id: string,
  from: number,
  to: number
): Promise<UnderlyingValues> {
  const values: UnderlyingValue[] = []
  const closed: Span[] = []
  // The last value of a day becomes known at its last midnight.
  for (let start = dayStartOf(from - MINUTE); start < to; start += DAY) {
    const day = await readUnderlyingDay(store, id, start)
    if (!day) continue
    for (const [begins, ends] of day.closed) {
      const [first, last] = [Math.max(begins, from), Math.min(ends, to)]
      if (first >= last) continue
      const before = closed.at(-1)
      if (before?.[1] === first) before[1] = last
      else closed.push([first, last])
    }
    const known = [
      { runs: day.seconds, everyMs: SECOND },
      { runs: day.minutes, everyMs: MINUTE },
    ].flatMap(({ runs, everyMs }) =>
      runs.flatMap((run) =>
        run.values.map((value, i) => ({
          ts: run.from + (i + 1) * everyMs,
          value,
          everyMs,
        }))
      )
    )
    for (const value of known.sort((a, b) => a.ts - b.ts))
      if (value.ts >= from && value.ts <= to) values.push(value)
  }
  const covered = [
    ...closed,
    ...values.map(({ ts, everyMs }): Span => [ts - everyMs, ts]),
  ].sort(([a], [b]) => a - b)
  return { values, closed, gaps: withoutSpans(covered, from, to) }
}
