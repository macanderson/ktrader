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
 * `mergeAges`, `pickAgeMs`.
 */
import { z } from "zod"

import { dayOf } from "../variables/past"

const SECOND = 1_000
const HOUR_SECONDS = 3_600
const HOUR = HOUR_SECONDS * SECOND

/** The candidate ages, smallest first. */
export const AGE_MS: readonly number[] = [
  250, 500, 1_000, 1_500, 2_000, 3_000, 5_000,
]
const YOUNGEST_MS = AGE_MS[0] ?? 0

export const AGE_STREAMS = ["book", "trades", "index"] as const
export type AgeStream = (typeof AGE_STREAMS)[number]

/**
 * How long an hour stays open for late events after its end, in seconds. An event that spoils
 * seconds further back than this marks its row `cut`: they cannot all be counted.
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
  /** An event came so late that not all of its seconds are counted: `AGE_REACH_SECONDS`. */
  cut: z.boolean(),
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
  /** Markets of it that are followed. */
  tickers: Set<string>
  /** Markets whose stream lacks something, by stream. */
  lost: Record<"book" | "trades", Set<string>>
  lastIndexTs: number
}

export interface AgeCounter {
  /** A market of a series is followed from `seenTs`. */
  follow(series: string, ticker: string, seenTs: number): void
  /** The market is not followed any more. */
  end(series: string, ticker: string): void
  /** One event with a time of its own. `series` of the index stream is the id of the index. */
  hear(series: string, stream: AgeStream, ts: number, seenTs: number): void
  /** From here on a stream of a market may lack something. */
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

export function createAgeCounter(
  watcher: string,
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
        cut: false,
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
    for (const { series, streams, tickers } of known.values())
      if (tickers.size > 0)
        for (const stream of streams) rowOf(hour, series, stream)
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
      return [{ ...row, watched: last - from + 1, spoiled }]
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
        tickers: new Set(),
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
    if (oldest < reached) row.cut = true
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

  return {
    follow(series, ticker, seenTs) {
      seriesOf(series, ["book", "trades"], seenTs).tickers.add(ticker)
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
      if (stream === "index") {
        // Said again, as after a new start of the channel: the first one counts (`history.ts`).
        if (ts === one.lastIndexTs) return
        one.lastIndexTs = ts
      }
      const row = rowOf(hourAt(seenTs), series, stream)
      row.events++
      const ageMs = seenTs - ts
      if (ageMs <= YOUNGEST_MS) return
      for (let i = 0; i < AGE_MS.length; i++)
        if (ageMs > (AGE_MS[i] ?? Infinity))
          row.late[i] = (row.late[i] ?? 0) + 1
      spoil(series, stream, row, ts, seenTs)
    },
    lose(series, stream, ticker, seenTs) {
      const one = seriesOf(series, ["book", "trades"], seenTs)
      one.tickers.add(ticker)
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
  /** Every second of it was watched, with no gap and nothing cut. Only such a day decides. */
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
      sum.isTorn ||= row.gap || row.cut
      sum.watched += row.watched
      sum.events += row.events
      sum.late = sum.late.map((n, i) => n + (row.late[i] ?? 0))
      sum.spoiled = sum.spoiled.map((n, i) => n + (row.spoiled[i] ?? 0))
    }
  return [...days.values()].map(({ hours, isTorn, ...day }) => ({
    ...day,
    isWhole:
      !isTorn &&
      hours.size === 24 &&
      [...hours.values()].every((watched) => watched === HOUR_SECONDS),
  }))
}

/**
 * The smallest age at which at least `share` of the seconds are whole on every whole day of the
 * stream: every series and every watcher. Null when no age is good enough, or no day is whole.
 * How many days that is, is the caller's to look at.
 */
export function pickAgeMs(
  days: readonly AgeDay[],
  stream: AgeStream,
  share: number
): number | null {
  const whole = days.filter((day) => day.stream === stream && day.isWhole)
  if (whole.length === 0) return null
  return (
    AGE_MS.find((_, i) =>
      whole.every(
        ({ watched, spoiled }) =>
          watched - (spoiled[i] ?? watched) >= share * watched
      )
    ) ?? null
  )
}
