/**
 * The prices that Kalshi settles its currency, index, yield, metal and oil contracts on,
 * kept as Kalshi's charts drew them: one value a second where it draws seconds, and one a
 * minute from the charts of its longer contracts. `jobs/underlying-values.ts` saves them.
 *
 * One compressed document per underlying and UTC day,
 * "underlyings/<id>/<yyyy-mm-dd>.json.gz". `readUnderlyingValues` is the one way to read
 * them, for studies and later for a source of prices.
 *
 * They are for the owner alone: no page and no customer gets them or anything worked out from
 * them ("Source rights" in AGENTS.md). A bot gets them in one way: `memory-source.ts` hands
 * them to the package of contract types that makes its model's memory.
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

/** What a chart by the minute drew of a day. */
export interface MinuteChart {
  /** The ticker of its event. */
  event: string
  /** Oldest first. */
  runs: ValueRun[]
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
  /**
   * By event, and each chart whole, also where its time is in `seconds`: a chart can draw
   * another price than the seconds, and only the minutes that both have show it
   * (`drawsAnother`). Two charts can cover the same minutes.
   */
  minutes: MinuteChart[]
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
  minutes: listOf(shape<MinuteChart>({ event: isId, runs: isRuns })),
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

/** A chart that came for a day, with the event that it was asked for. */
export type DrawnChart = Pick<ChartValues, "everyMs" | "points"> & {
  event: string
}

/** The runs with the values of charts that they lack. What is there stays as it is. */
function withPoints(
  runs: readonly ValueRun[],
  everyMs: number,
  charts: readonly DrawnChart[]
): ValueRun[] {
  const values = timesOf(runs, everyMs)
  for (const { points } of charts)
    for (const { ts, value } of points)
      if (!values.has(ts)) values.set(ts, value)
  return runsOf(values, everyMs)
}

/** The day with the values of more charts. What is saved already stays as it is, and of two new values for one second the first is taken. */
export function withUnderlyingValues(
  day: UnderlyingDay,
  charts: readonly DrawnChart[]
): UnderlyingDay {
  const bySecond = charts.filter(({ everyMs }) => everyMs === SECOND)
  const byMinute = charts.filter(
    ({ everyMs, points }) => everyMs === MINUTE && points.length > 0
  )
  const events = new Set(
    [...day.minutes, ...byMinute].map(({ event }) => event)
  )
  return {
    ...day,
    seconds: withPoints(day.seconds, SECOND, bySecond),
    minutes: [...events].sort().map((event) => ({
      event,
      runs: withPoints(
        day.minutes.find((saved) => saved.event === event)?.runs ?? [],
        MINUTE,
        byMinute.filter((drawn) => drawn.event === event)
      ),
    })),
  }
}

/** The day with the values of another copy of it. Where both have one, that of the first stays. */
export function withDay(
  day: UnderlyingDay,
  other: UnderlyingDay
): UnderlyingDay {
  const both = (
    runs: ValueRun[] = [],
    more: ValueRun[] = [],
    everyMs: number
  ): ValueRun[] =>
    runs.length === 0 || more.length === 0
      ? [...runs, ...more]
      : runsOf(timesOf([...more, ...runs], everyMs), everyMs)
  const runsIn = ({ minutes }: UnderlyingDay, event: string) =>
    minutes.find((one) => one.event === event)?.runs
  const events = new Set(
    [...day.minutes, ...other.minutes].map(({ event }) => event)
  )
  return {
    ...day,
    seconds: both(day.seconds, other.seconds, SECOND),
    minutes: [...events].sort().map((event) => ({
      event,
      runs: both(runsIn(day, event), runsIn(other, event), MINUTE),
    })),
  }
}

/** When the oldest and the newest value of a day became known. Null when it has none. */
export function knownIn({ seconds, minutes }: UnderlyingDay): Span | null {
  const bounds = [
    { runs: seconds, everyMs: SECOND },
    ...minutes.map(({ runs }) => ({ runs, everyMs: MINUTE })),
  ].flatMap(({ runs, everyMs }) =>
    [runs[0], runs.at(-1)].flatMap((run) =>
      run ? [run.from + everyMs, run.from + run.values.length * everyMs] : []
    )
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
  /**
   * Oldest first: the seconds, and a minute where its last second is not saved. After a
   * market closes, the last few minutes in which its closing value is still worked out.
   * A minute is also here when its chart cannot be compared, because it has no minute in
   * common with the seconds of its day: nobody can tell then which price it drew.
   */
  values: UnderlyingValue[]
  /**
   * Oldest first: every minute of the charts that drew another price than the seconds of
   * the same time, close to it and not the same. None of it is in `values`: put into one
   * series, the two make moves that no market made.
   */
  others: UnderlyingValue[]
  /** When its market was closed. */
  closed: Span[]
  /** Time in which it was open and `values` has nothing, also because its day was not read yet. */
  gaps: Span[]
}

/**
 * Whether a chart by the minute drew another price than the seconds: most of the minutes
 * that can be compared end with another value than their last second. Kalshi's daily
 * charts of metals did so for some weeks. Only what was known at `to` counts.
 */
function drawsAnother(
  minutes: ReadonlyMap<number, number>,
  seconds: ReadonlyMap<number, number>,
  to: number
): boolean {
  let [same, different] = [0, 0]
  for (const [ts, value] of minutes) {
    const last = seconds.get(ts + MINUTE - SECOND)
    if (last === undefined || ts + MINUTE > to) continue
    if (last === value) same++
    else different++
  }
  return different > same
}

/** The values of a day that were known at `to`, not in order yet. */
function valuesOf(
  { seconds, minutes }: UnderlyingDay,
  to: number
): Pick<UnderlyingValues, "values" | "others"> {
  const bySecond = timesOf(seconds, SECOND)
  const byMinute = new Map<number, number>()
  const byOther = new Map<number, number>()
  for (const { runs } of minutes) {
    const drawn = timesOf(runs, MINUTE)
    const target = drawsAnother(drawn, bySecond, to) ? byOther : byMinute
    for (const [ts, value] of drawn) if (!target.has(ts)) target.set(ts, value)
  }
  for (const ts of byMinute.keys())
    if (bySecond.has(ts + MINUTE - SECOND)) byMinute.delete(ts)
  const known = (
    values: ReadonlyMap<number, number>,
    everyMs: number
  ): UnderlyingValue[] =>
    [...values].map(([from, value]) => ({ ts: from + everyMs, value, everyMs }))
  return {
    values: [...known(bySecond, SECOND), ...known(byMinute, MINUTE)],
    others: known(byOther, MINUTE),
  }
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
  const parts: DayValues[] = []
  for (const start of daysBetween(from, to)) {
    const day = await readUnderlyingDay(store, id, start)
    if (day) parts.push(valuesOfDay(day, from, to))
  }
  return joined(parts, from, to)
}

/** The same, of one day that is at hand. */
export const underlyingValuesIn = (
  day: UnderlyingDay,
  from: number,
  to: number
): UnderlyingValues => joined([valuesOfDay(day, from, to)], from, to)

/** The first midnight of every day whose values can have become known from `from` to `to`. The last value of a day becomes known at its last midnight. */
export function daysBetween(from: number, to: number): number[] {
  const days: number[] = []
  for (let start = dayStartOf(from - MINUTE); start < to; start += DAY)
    days.push(start)
  return days
}

type DayValues = Pick<UnderlyingValues, "values" | "others" | "closed">

function valuesOfDay(day: UnderlyingDay, from: number, to: number): DayValues {
  const known = valuesOf(day, to)
  const isAsked = ({ ts }: UnderlyingValue): boolean => ts >= from && ts <= to
  const inOrder = (a: UnderlyingValue, b: UnderlyingValue) => a.ts - b.ts
  return {
    values: known.values.filter(isAsked).sort(inOrder),
    others: known.others.filter(isAsked).sort(inOrder),
    closed: day.closed,
  }
}

/** Puts days together, oldest first. */
function joined(
  parts: readonly DayValues[],
  from: number,
  to: number
): UnderlyingValues {
  const values: UnderlyingValue[] = []
  const others: UnderlyingValue[] = []
  const closed: Span[] = []
  for (const part of parts) {
    for (const [begins, ends] of part.closed) {
      const [first, last] = [Math.max(begins, from), Math.min(ends, to)]
      if (first >= last) continue
      const before = closed.at(-1)
      if (before?.[1] === first) before[1] = last
      else closed.push([first, last])
    }
    // One by one: a day of seconds is too many arguments for one call of `push`.
    for (const value of part.values) values.push(value)
    others.push(...part.others)
  }
  const covered = [
    ...closed,
    ...values.map(({ ts, everyMs }): Span => [ts - everyMs, ts]),
  ].sort(([a], [b]) => a - b)
  return { values, others, closed, gaps: withoutSpans(covered, from, to) }
}
