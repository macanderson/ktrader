/**
 * How old the market's events are when the bot has them, counted as the seconds that a late one
 * would have made wrong. For choosing `ageSeconds` of `../variables/settings.ts`.
 *
 * Second t (`../variables/seconds.ts`) is worked out from what arrived by t (an event with
 * `seenTs == t` is in it: `advance` is strict) and reads, at age a, what is dated up to and
 * including t - a (`../variables/view.ts`). So an event dated `ts` that came at `seenTs` spoils,
 * for age a, every whole second t with ts + a <= t < seenTs. An upper bound: `history.ts` can date
 * a change later than `ts`, a market may have closed by t, a known trade that comes again counts.
 *
 * An event that spoils a second for an age spoils it for every smaller one. So one byte a second,
 * the number of ages that it is spoiled for, counts each second once, whatever the order of the events.
 *
 * The parts, in this order: what is kept (`AgeRecord`), `createAgeCounter`, `readAgeRecord`,
 * `mergeAges`, `pickAge`.
 */
import { z } from "zod"

import { dayOf } from "../variables/past"

const SECOND = 1_000
const HOUR_SECONDS = 3_600
const HOUR = HOUR_SECONDS * SECOND
const DAY_SECONDS = 24 * HOUR_SECONDS

/** The candidate ages, smallest first. */
export const AGE_MS: readonly number[] = [
  250, 500, 1_000, 1_500, 2_000, 3_000, 5_000,
]
const YOUNGEST_MS = AGE_MS[0] ?? 0

export const AGE_STREAMS = ["book", "trades", "index"] as const
export type AgeStream = (typeof AGE_STREAMS)[number]

/**
 * How long an hour stays open for late events after its end, in seconds. Seconds that an event
 * spoils further back than this are not counted, and its row says how far back it reached.
 */
export const AGE_REACH_SECONDS = 300

const count = z.number().int().nonnegative()
const perAge = z.array(count).length(AGE_MS.length)

const rowShape = z.object({
  /** The series of a market, or the id of an index. */
  series: z.string(),
  stream: z.enum(AGE_STREAMS),
  /** Whole seconds of the hour that were watched. */
  watched: count.max(HOUR_SECONDS),
  /** The line may have lacked something, for a part of the hour or all of it. */
  gap: z.boolean(),
  /**
   * The oldest second that an event of this hour spoiled and that is not counted, in ms. It can
   * lie in an earlier hour or day. Null when all are counted: `AGE_REACH_SECONDS`.
   */
  cutFromTs: z.number().int().nullable(),
  /** Events that came in the hour, and for each age those that were older than it. */
  events: count,
  late: perAge,
  /** For each age, the watched seconds that at least one late event would have made wrong. */
  spoiled: perAge,
})

const recordShape = z.object({
  /** Who watched. No two that run at the same time may have the same one. */
  watcher: z.string(),
  /** The start of the hour. Its seconds are those after it, up to and including its end. */
  hourTs: count.multipleOf(HOUR),
  agesMs: perAge.refine((ages) => ages.every((age, i) => age === AGE_MS[i])),
  rows: z.array(rowShape),
})

export type AgeRow = z.infer<typeof rowShape>
export type AgeRecord = z.infer<typeof recordShape>

interface Row extends Omit<AgeRow, "watched" | "spoiled"> {
  /** By second of the hour. Made with the first second that is spoiled. */
  marks: Uint8Array | null
}

interface Hour {
  startTs: number
  /** By series and then stream, so that finding a row makes no string. */
  rows: Map<string, Partial<Record<AgeStream, Row>>>
}

interface Series {
  series: string
  streams: readonly AgeStream[]
  /** When it was first heard of. */
  sinceTs: number
  /** Markets of it that are followed, each with its close. Infinity when nobody knows it. */
  tickers: Map<string, number>
  /** Markets whose stream lacks something, by stream. */
  lost: Record<"book" | "trades", Set<string>>
  lastIndexTs: number
}

export interface AgeCounter {
  /** A market of a series is followed from `seenTs` until its close. One that has closed is not. */
  follow(
    series: string,
    ticker: string,
    seenTs: number,
    closeTs: number | null
  ): void
  /** The market is not followed any more. */
  end(series: string, ticker: string): void
  /** One event with a time of its own. `series` of the index stream is the id of the index. */
  hear(series: string, stream: AgeStream, ts: number, seenTs: number): void
  /** From here on a stream of a followed market may lack something. */
  lose(
    series: string,
    stream: "book" | "trades",
    ticker: string,
    seenTs: number
  ): void
  /** It is whole again. The hours that began while it was not have their gap already. */
  restore(series: string, stream: "book" | "trades", ticker: string): void
  /** Gives out the hours that no event can change any more. Nothing arrives later with a time before `now`. */
  advance(now: number): void
  /** The end of the watching: gives out what is open, watched up to before `now`. */
  stop(now: number): void
}

const zeros = (): number[] => AGE_MS.map(() => 0)

/**
 * `indexSilenceMs`: the index says a reading about every second, and its line tells of no gap.
 * A longer stretch without one, by the times of the readings, is a gap.
 */
export function createAgeCounter(
  watcher: string,
  indexSilenceMs: number,
  tell: (record: AgeRecord) => void
): AgeCounter {
  const known = new Map<string, Series>()
  /** Oldest first. The last one is that of the newest time. */
  const hours: Hour[] = []
  /** Up to this time nothing is to be opened or closed. */
  let dueTs = -Infinity

  function rowOf(hour: Hour, series: string, stream: AgeStream): Row {
    let streams = hour.rows.get(series)
    if (!streams) hour.rows.set(series, (streams = {}))
    let row = streams[stream]
    if (!row) {
      const lost = stream === "index" ? 0 : known.get(series)?.lost[stream].size
      row = {
        series,
        stream,
        gap: (lost ?? 0) > 0,
        cutFromTs: null,
        events: 0,
        late: zeros(),
        marks: null,
      }
      streams[stream] = row
    }
    return row
  }

  function open(startTs: number): void {
    const hour: Hour = { startTs, rows: new Map() }
    hours.push(hour)
    // A followed market has a row for its hour, heard of or not.
    for (const { series, streams, tickers, lost } of known.values()) {
      // Closed before the first second of the hour: no `end` may ever come.
      for (const [ticker, closeTs] of tickers)
        if (closeTs <= startTs) {
          tickers.delete(ticker)
          lost.book.delete(ticker)
          lost.trades.delete(ticker)
        }
      if (tickers.size > 0)
        for (const stream of streams) rowOf(hour, series, stream)
    }
  }

  function close(hour: Hour, stopTs: number): void {
    const first = hour.startTs / SECOND + 1
    const last = Math.min(
      (hour.startTs + HOUR) / SECOND,
      Math.ceil(stopTs / SECOND) - 1
    )
    const all = [...hour.rows.values()].flatMap((one) => Object.values(one))
    const rows = all.flatMap(({ marks, ...row }) => {
      const since = known.get(row.series)?.sinceTs ?? Infinity
      const from = Math.max(first, Math.ceil(since / SECOND))
      if (from > last) return []
      const spoiled = zeros()
      for (let second = from; marks && second <= last; second++) {
        const ages = marks[second - first] ?? 0
        for (let i = 0; i < ages; i++) spoiled[i] = (spoiled[i] ?? 0) + 1
      }
      // Silent up to the end of what was watched: the reading that ends it may never come.
      const heardTs = known.get(row.series)?.lastIndexTs ?? -Infinity
      const endTs = Math.min(hour.startTs + HOUR, stopTs)
      const gap =
        row.gap || (row.stream === "index" && endTs - heardTs > indexSilenceMs)
      return [{ ...row, gap, watched: last - from + 1, spoiled }]
    })
    if (rows.length > 0)
      tell({ watcher, hourTs: hour.startTs, agesMs: [...AGE_MS], rows })
  }

  /** Opens and closes what `now` asks for, and returns the hour that `now` is in. */
  function roll(now: number): Hour {
    // The second that ends at a full hour is the last one of the hour before.
    const startTs = (Math.ceil(now / HOUR) - 1) * HOUR
    const newest = hours.at(-1)
    if (!newest) open(startTs)
    else
      // After a long silence an hour is closed as soon as it is opened, so the count goes by time.
      for (let ts = newest.startTs + HOUR; ts <= startTs; ts += HOUR) {
        open(ts)
        closeOld(now)
      }
    closeOld(now)
    const current = hours.at(-1) as Hour
    const [oldest] = hours as [Hour]
    dueTs = Math.min(
      current.startTs + HOUR,
      oldest.startTs + HOUR + AGE_REACH_SECONDS * SECOND
    )
    return current
  }

  function closeOld(now: number): void {
    for (;;) {
      const [oldest] = hours
      const endTs = (oldest?.startTs ?? Infinity) + HOUR
      if (!oldest || now <= endTs + AGE_REACH_SECONDS * SECOND) return
      hours.shift()
      close(oldest, Infinity)
    }
  }

  const hourAt = (now: number): Hour =>
    now > dueTs ? roll(now) : (hours.at(-1) as Hour)

  function seriesOf(
    series: string,
    streams: readonly AgeStream[],
    seenTs: number
  ): Series {
    // Before it is known, so that a new one gets no row in an hour that ended before it.
    const hour = hourAt(seenTs)
    let one = known.get(series)
    if (!one) {
      one = {
        series,
        streams,
        sinceTs: seenTs,
        tickers: new Map(),
        lost: { book: new Set(), trades: new Set() },
        lastIndexTs: -Infinity,
      }
      known.set(series, one)
      for (const stream of streams) rowOf(hour, series, stream)
    }
    return one
  }

  /** Marks the seconds from `ts + AGE_MS[0]` up to before `seenTs`. */
  function spoil(
    series: string,
    stream: AgeStream,
    row: Row,
    ts: number,
    seenTs: number
  ): void {
    const last = Math.ceil(seenTs / SECOND) - 1
    const oldest = Math.ceil((ts + YOUNGEST_MS) / SECOND)
    const reached = last - AGE_REACH_SECONDS + 1
    if (oldest < reached)
      row.cutFromTs = Math.min(row.cutFromTs ?? Infinity, oldest * SECOND)
    for (let second = Math.max(oldest, reached); second <= last; second++) {
      const startTs = (Math.ceil(second / HOUR_SECONDS) - 1) * HOUR
      const hour = hours.find((one) => one.startTs === startTs)
      // Before the watching began.
      if (!hour) continue
      const marked = rowOf(hour, series, stream)
      marked.marks ??= new Uint8Array(HOUR_SECONDS)
      const at = second - startTs / SECOND - 1
      let ages = marked.marks[at] ?? 0
      while (
        ages < AGE_MS.length &&
        (AGE_MS[ages] ?? Infinity) <= second * SECOND - ts
      )
        ages++
      marked.marks[at] = ages
    }
  }

  /** Every open hour that a silence before this reading touched has a gap. */
  function hearIndex(one: Series, ts: number): void {
    const lastTs = one.lastIndexTs
    one.lastIndexTs = Math.max(lastTs, ts)
    if (lastTs === -Infinity || ts - lastTs <= indexSilenceMs) return
    for (const hour of hours)
      if (hour.startTs < ts && hour.startTs + HOUR > lastTs)
        rowOf(hour, one.series, "index").gap = true
  }

  return {
    follow(series, ticker, seenTs, closeTs) {
      if (seenTs > (closeTs ?? Infinity)) return
      const one = seriesOf(series, ["book", "trades"], seenTs)
      one.tickers.set(ticker, closeTs ?? Infinity)
    },
    end(series, ticker) {
      const one = known.get(series)
      one?.tickers.delete(ticker)
      one?.lost.book.delete(ticker)
      one?.lost.trades.delete(ticker)
    },
    hear(series, stream, ts, seenTs) {
      let one = known.get(series)
      one ??= seriesOf(
        series,
        stream === "index" ? ["index"] : ["book", "trades"],
        seenTs
      )
      // Said again, as after a new start of the channel: the first one counts (`history.ts`).
      if (stream === "index" && ts === one.lastIndexTs) return
      // Before the reading is noted: an hour that ends now was silent to its end without it.
      const row = rowOf(hourAt(seenTs), series, stream)
      if (stream === "index") hearIndex(one, Math.min(ts, seenTs))
      row.events++
      const ageMs = seenTs - ts
      if (ageMs <= YOUNGEST_MS) return
      for (let i = 0; i < AGE_MS.length; i++)
        if (ageMs > (AGE_MS[i] ?? Infinity))
          row.late[i] = (row.late[i] ?? 0) + 1
      spoil(series, stream, row, ts, seenTs)
    },
    lose(series, stream, ticker, seenTs) {
      const one = known.get(series)
      // A market that is not followed has nothing to lack.
      if (!one?.tickers.has(ticker)) return
      one.lost[stream].add(ticker)
      rowOf(hourAt(seenTs), series, stream).gap = true
    },
    restore(series, stream, ticker) {
      known.get(series)?.lost[stream].delete(ticker)
    },
    advance(now) {
      if (hours.length > 0 && now > dueTs) roll(now)
    },
    stop(now) {
      if (hours.length === 0) return
      roll(now)
      for (const hour of hours.splice(0)) close(hour, now)
      known.clear()
      dueTs = -Infinity
    },
  }
}

/** A record as it was stored. Null when it is none, or one of other ages. */
export function readAgeRecord(value: unknown): AgeRecord | null {
  const read = recordShape.safeParse(value)
  return read.success ? read.data : null
}

/** One watcher's day for one stream of one series. */
export interface AgeDay {
  watcher: string
  series: string
  stream: AgeStream
  /** `dayOf` of `../variables/past.ts`. */
  day: number
  /** Every second of it was watched, with no gap, and no uncounted second reached into it. */
  isWhole: boolean
  watched: number
  events: number
  late: number[]
  spoiled: number[]
}

/**
 * Adds the records of each watcher up to days. Two watchers are never added: they saw the same
 * seconds over lines of their own. Each record may be given once.
 */
export function mergeAges(records: readonly AgeRecord[]): AgeDay[] {
  interface Sum extends AgeDay {
    hours: Map<number, number>
    isTorn: boolean
  }
  const days = new Map<string, Sum>()
  /** Days that seconds reached which nobody counted, of one watcher's stream. */
  const cuts: {
    watcher: string
    series: string
    stream: AgeStream
    from: number
    to: number
  }[] = []
  for (const { watcher, hourTs, rows } of records)
    for (const row of rows) {
      const { series, stream } = row
      const day = dayOf(hourTs)
      const key = JSON.stringify([watcher, series, stream, day])
      let sum = days.get(key)
      if (!sum) {
        sum = {
          watcher,
          series,
          stream,
          day,
          isWhole: false,
          watched: 0,
          events: 0,
          late: zeros(),
          spoiled: zeros(),
          hours: new Map(),
          isTorn: false,
        }
        days.set(key, sum)
      }
      // A restart inside an hour gives two records of it, with seconds of their own.
      sum.hours.set(hourTs, (sum.hours.get(hourTs) ?? 0) + row.watched)
      sum.isTorn ||= row.gap
      if (row.cutFromTs !== null)
        // A second belongs to the day of the millisecond before it, as an hour does.
        cuts.push({
          watcher,
          series,
          stream,
          from: dayOf(row.cutFromTs - 1),
          to: day,
        })
      sum.watched += row.watched
      sum.events += row.events
      sum.late = sum.late.map((n, i) => n + (row.late[i] ?? 0))
      sum.spoiled = sum.spoiled.map((n, i) => n + (row.spoiled[i] ?? 0))
    }
  for (const sum of days.values())
    sum.isTorn ||= cuts.some(
      (cut) =>
        cut.watcher === sum.watcher &&
        cut.series === sum.series &&
        cut.stream === sum.stream &&
        cut.from <= sum.day &&
        sum.day <= cut.to
    )
  return [...days.values()].map(({ hours, isTorn, ...day }) => ({
    ...day,
    isWhole:
      !isTorn &&
      hours.size === DAY_SECONDS / HOUR_SECONDS &&
      [...hours.values()].every((watched) => watched === HOUR_SECONDS),
  }))
}

export interface AgeAsk {
  stream: AgeStream
  /** The share of the seconds that have to be whole. */
  share: number
  /** So many whole days have to vote. */
  leastDays: number
  /** A watcher's day of a series with fewer events than this does not vote. */
  leastEvents: number
}

export interface AgePick {
  /** Null when no age is good enough, or too few days are whole. */
  ageMs: number | null
  /** Days with a whole watcher's day that had enough events. */
  wholeDays: number
  /** Days with a watcher's day that is not whole. One day can be both. */
  tornDays: number
  /**
   * Days without any record of a watcher's series that has records before and after them. Nothing of them is in
   * `ageMs`, and a watcher that was down or overloaded had its worst ages then.
   */
  missingDays: number
  /** The events of the watchers' days that vote. */
  events: number
}

function missingDaysOf(days: readonly AgeDay[]): number {
  const seen = new Map<string, Set<number>>()
  for (const { watcher, series, day } of days) {
    const key = JSON.stringify([watcher, series])
    seen.set(key, (seen.get(key) ?? new Set()).add(day))
  }
  const missing = new Set<number>()
  for (const some of seen.values())
    for (let day = Math.min(...some); day < Math.max(...some); day++)
      if (!some.has(day)) missing.add(day)
  return missing.size
}

/**
 * The smallest age at which no day of the stream, of any series or watcher, has more than
 * `1 - share` of its seconds spoiled. Every day has this veto, torn or quiet too: what it counted
 * is the least that was spoiled. Only whole days with enough events speak for an age.
 */
export function pickAge(
  days: readonly AgeDay[],
  { stream, share, leastDays, leastEvents }: AgeAsk
): AgePick {
  const ofStream = days.filter((day) => day.stream === stream)
  const votes = ofStream.filter(
    (day) => day.isWhole && day.events >= leastEvents
  )
  const daysOf = (some: readonly AgeDay[]): number =>
    new Set(some.map(({ day }) => day)).size
  const wholeDays = daysOf(votes)
  const mostSpoiled = (1 - share) * DAY_SECONDS
  const ageMs =
    wholeDays === 0 || wholeDays < leastDays
      ? undefined
      : AGE_MS.find((_, i) =>
          ofStream.every(
            ({ spoiled }) => (spoiled[i] ?? Infinity) <= mostSpoiled
          )
        )
  return {
    ageMs: ageMs ?? null,
    wholeDays,
    tornDays: daysOf(ofStream.filter((day) => !day.isWhole)),
    missingDays: missingDaysOf(ofStream),
    events: votes.reduce((sum, day) => sum + day.events, 0),
  }
}
