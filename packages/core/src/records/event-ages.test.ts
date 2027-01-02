import { describe, expect, it } from "vitest"

import {
  AGE_MS,
  AGE_REACH_SECONDS,
  createAgeCounter,
  mergeAges,
  pickAge,
  readAgeRecord,
} from "./event-ages"
import type { AgeDay, AgeRecord, AgeRow, AgeStream } from "./event-ages"

const SECOND = 1_000
const HOUR = 3_600_000
const DAY = 24 * HOUR
/** A midnight: the first hour of a day. */
const T = Date.UTC(2030, 0, 2)
const SILENCE = 5 * SECOND

function counter(watcher = "w") {
  const records: AgeRecord[] = []
  const ages = createAgeCounter(watcher, SILENCE, (record) =>
    records.push(record)
  )
  /** An event of series S at `T + seenMs` that is `ageMs` old. */
  const hear = (seenMs: number, ageMs: number, stream: AgeStream = "book") => {
    ages.hear("S", stream, T + seenMs - ageMs, T + seenMs)
  }
  return { records, ages, hear }
}

const rowOf = (
  record: AgeRecord | undefined,
  stream: AgeStream = "book"
): AgeRow => {
  const row = record?.rows.find((one) => one.stream === stream)
  if (!row) throw new Error(`no ${stream} row`)
  return row
}

/** Spoiled seconds per age after these events, as `[seenMs, ageMs]` from the start of the hour. */
function spoiled(...events: [number, number][]): number[] {
  const { records, ages, hear } = counter()
  ages.follow("S", "S-1", T + 1, null)
  for (const [seenMs, ageMs] of events) hear(seenMs, ageMs)
  ages.stop(T + HOUR)
  return rowOf(records[0]).spoiled
}

/** For each age, 1 when it is among the `count` smallest. */
const first = (count: number): number[] =>
  AGE_MS.map((_, i) => (i < count ? 1 : 0))

describe("the seconds that a late event makes wrong", () => {
  it("has in second t what is dated t minus the age, as `view.ts` reads it", () => {
    // Dated 9.5 s, there at 10.001: second 10 needs it at 250 and 500 ms, both ends counted.
    expect(spoiled([10_001, 501])).toEqual(first(2))
    // One millisecond younger and second 10 is not asked to know it at 500 ms.
    expect(spoiled([10_001, 500])).toEqual(first(1))
  })

  it("has in second t what arrived at t, as `advance` is strict", () => {
    expect(spoiled([10_000, 900])).toEqual(first(0))
    expect(spoiled([10_001, 901])).toEqual(first(2))
  })

  it("counts a late event that spoils no second as late", () => {
    const { records, ages, hear } = counter()
    ages.follow("S", "S-1", T + 1, null)
    hear(10_900, 600)
    hear(11_000, AGE_MS[0] ?? 0)
    ages.stop(T + HOUR)
    const row = rowOf(records[0])
    expect(row.events).toBe(2)
    expect(row.late).toEqual(first(2))
    expect(row.spoiled).toEqual(first(0))
  })

  it("counts each second of a long wait", () => {
    // Dated 9.1 s, there at 14.5: at 250 ms the seconds 10 to 14, at 5 s none.
    expect(spoiled([14_500, 5_400])).toEqual([5, 5, 4, 4, 3, 2, 0])
  })

  it("counts a second once, whatever spoils it and in what order", () => {
    const early: [number, number] = [10_100, 400]
    const late: [number, number] = [10_200, 2_200]
    // `late` alone: seconds 9 and 10. `early` adds nothing to second 10.
    const alone = spoiled(late)
    expect(alone).toEqual([2, 2, 2, 1, 1, 0, 0])
    expect(spoiled(early, late)).toEqual(alone)
    expect(spoiled(late, [10_300, 600], [10_400, 2_400])).toEqual(alone)
  })

  it("puts a second at a full hour into the hour before, and counts it once", () => {
    const { records, ages, hear } = counter()
    ages.follow("S", "S-1", T + 1, null)
    // Second 3600 is the last one of the first hour. Both events spoil it.
    hear(HOUR + 100, 400)
    hear(HOUR + 2_500, 3_000)
    ages.stop(T + 2 * HOUR)
    const [one, two] = records.map((record) => rowOf(record))
    expect(records.map(({ hourTs }) => hourTs)).toEqual([T, T + HOUR])
    // The second event is dated half a second before the hour ends. Second 3600 needs it up to
    // 500 ms, 3601 up to 1.5 s and 3602 up to 2.5 s. The first one spoils 3600 for 250 ms alone.
    expect(one?.spoiled).toEqual(first(2))
    expect(two?.spoiled).toEqual([2, 2, 2, 2, 1, 0, 0])
    expect([one?.events, two?.events]).toEqual([0, 2])
  })

  it("holds an hour open for the reach, and says when an event is older than that", () => {
    const { records, ages, hear } = counter()
    ages.follow("S", "S-1", T + 1, null)
    ages.advance(T + HOUR + AGE_REACH_SECONDS * SECOND)
    expect(records).toHaveLength(0)
    ages.advance(T + HOUR + AGE_REACH_SECONDS * SECOND + 1)
    expect(records).toHaveLength(1)
    expect(rowOf(records[0]).cutFromTs).toBeNull()
    hear(HOUR + 400_000, (AGE_REACH_SECONDS + 10) * SECOND)
    ages.stop(T + 2 * HOUR)
    // Dated 90 s after the hour ended, so second 91 is the oldest that needed it.
    expect(rowOf(records[1]).cutFromTs).toBe(T + HOUR + 91 * SECOND)
    expect(rowOf(records[1]).spoiled[0]).toBe(AGE_REACH_SECONDS)
  })

  it("gives every hour of a long silence", () => {
    const { records, ages, hear } = counter()
    ages.follow("S", "S-1", T + 1, null)
    hear(3 * HOUR + 10, 0)
    ages.stop(T + 3 * HOUR + 2 * SECOND)
    expect(records.map((record) => rowOf(record).watched)).toEqual([
      3_600, 3_600, 3_600, 1,
    ])
  })

  it("watches from the first word to before the stop", () => {
    const { records, ages } = counter()
    ages.follow("S", "S-1", T + 10_000, null)
    // The seconds 10 to 19.
    ages.stop(T + 20_000)
    expect(rowOf(records[0]).watched).toBe(10)
  })

  it("counts no second from before the series was first heard", () => {
    const { records, ages, hear } = counter()
    ages.follow("S", "S-1", T + 10_000, null)
    // Dated 7.5 s: it spoils the seconds 8, 9 and 10 at 250 ms, and second 10 alone is watched.
    hear(10_500, 3_000)
    ages.stop(T + HOUR)
    expect(rowOf(records[0]).spoiled).toEqual([1, 1, 1, 1, 1, 0, 0])
  })

  it("does not count an event that is exactly as old as an age as later than it", () => {
    const { records, ages, hear } = counter()
    ages.follow("S", "S-1", T + 1, null)
    hear(10_900, AGE_MS[1] ?? 0)
    ages.stop(T + HOUR)
    expect(rowOf(records[0]).late).toEqual(first(1))
  })

  it("forgets what a market lacked when it ends", () => {
    const { records, ages } = counter()
    ages.follow("S", "S-1", T + 1, null)
    ages.lose("S", "book", "S-1", T + 10)
    ages.end("S", "S-1")
    ages.follow("S", "S-2", T + 20, null)
    ages.stop(T + 2 * HOUR)
    expect(records.map((record) => rowOf(record).gap)).toEqual([true, false])
  })

  it("stops following a market at its close, and never follows a closed one", () => {
    const { records, ages } = counter()
    ages.follow("S", "S-1", T + 1, T + HOUR / 2)
    // No `end` comes. The second market had closed before anybody spoke of it.
    ages.follow("S", "S-2", T + 10, T)
    ages.follow("R", "R-1", T + 10, T)
    ages.stop(T + 5 * HOUR)
    expect(records.map(({ hourTs }) => hourTs)).toEqual([T])
    expect(records[0]?.rows.map(({ series }) => series)).toEqual(["S", "S"])
  })

  /** The gap of each hour's index row, after readings at these times from the start. */
  function indexGaps(stopMs: number, ...readings: number[]): boolean[] {
    const { records, ages, hear } = counter()
    for (const ms of readings) hear(ms, 0, "index")
    ages.stop(T + stopMs)
    return records.map((record) => rowOf(record, "index").gap)
  }

  it("marks a gap for a silence of the index that is longer than asked", () => {
    expect(indexGaps(8_000, 1_000, 6_000)).toEqual([false])
    expect(indexGaps(8_000, 1_000, 6_001)).toEqual([true])
    // Silent up to the stop, and up to the end of an hour, with no reading to end it.
    expect(indexGaps(12_000, 1_000)).toEqual([true])
    expect(indexGaps(HOUR + 400_000, HOUR - 60_000)).toEqual([true])
    // Back after the first hour was given out, which had heard it to 2 s before its end.
    expect(indexGaps(2 * HOUR, HOUR - 2_000, HOUR + 400_000)[0]).toBe(false)
    // A silence across the full hour: both hours.
    expect(indexGaps(HOUR + 2_000, HOUR - 60_000, HOUR + 1_000)).toEqual([
      true,
      true,
    ])
  })

  it("marks the gap of a silence only in the hours that it touched", () => {
    // The first hour is still open when the silence of the second one ends.
    expect(
      indexGaps(HOUR + 12_000, HOUR - 2_000, HOUR + 1_000, HOUR + 10_000)
    ).toEqual([false, true])
    // The silence ends with a reading of the first hour that arrives in the second.
    const { records, ages, hear } = counter()
    hear(HOUR - 10_000, 0, "index")
    hear(HOUR + 100, 200, "index")
    hear(HOUR + 1_000, 0, "index")
    ages.stop(T + HOUR + 2_000)
    expect(records.map((record) => rowOf(record, "index").gap)).toEqual([
      true,
      false,
    ])
  })

  it("does not take a reading dated ahead for one of that time", () => {
    const { records, ages, hear } = counter()
    hear(1_000, 0, "index")
    hear(2_000, -4_000, "index")
    ages.stop(T + 10_000)
    expect(rowOf(records[0], "index").gap).toBe(true)
  })

  it("has no row in the hour that begins when the last market closes", () => {
    const { records, ages } = counter()
    ages.follow("S", "S-1", T + 1, T + HOUR)
    ages.stop(T + 3 * HOUR)
    expect(records.map(({ hourTs }) => hourTs)).toEqual([T])
  })

  it("gives no row for an hour in which a series was neither followed nor heard", () => {
    const { records, ages } = counter()
    ages.follow("S", "S-1", T + 1, null)
    ages.end("S", "S-1")
    ages.stop(T + 3 * HOUR)
    expect(records.map(({ hourTs }) => hourTs)).toEqual([T])
  })

  it("counts the same reading of the index once", () => {
    const { records, ages, hear } = counter()
    hear(1_100, 100, "index")
    hear(60_000, 59_000, "index")
    ages.stop(T + HOUR)
    expect(rowOf(records[0], "index")).toMatchObject({
      events: 1,
      spoiled: first(0),
    })
  })

  it("keeps the gap of a lost stream until it is whole again", () => {
    const { records, ages } = counter()
    ages.follow("S", "S-1", T + 1, null)
    ages.lose("S", "book", "S-1", T + 10)
    ages.advance(T + HOUR + 1)
    ages.restore("S", "book", "S-1")
    ages.stop(T + 3 * HOUR)
    // The hour in which it came back began without it.
    expect(records.map((record) => rowOf(record).gap)).toEqual([
      true,
      true,
      false,
    ])
    expect(records.map((record) => rowOf(record, "trades").gap)).toEqual([
      false,
      false,
      false,
    ])
  })
})

/** A whole day of one watcher, with an event late by 900 ms early in each hour. */
function dayOfEvents(watcher = "w", lose?: number): AgeRecord[] {
  const { records, ages, hear } = counter(watcher)
  ages.follow("S", "S-1", T + 1, null)
  for (let hour = 0; hour < 24; hour++) {
    if (hour === lose) {
      ages.lose("S", "book", "S-1", T + hour * HOUR + 1)
      ages.restore("S", "book", "S-1")
    }
    hear(hour * HOUR + 5_001, 901)
  }
  ages.stop(T + DAY + 1)
  return records
}

const bookOf = (days: AgeDay[]): AgeDay[] =>
  days.filter(({ stream }) => stream === "book")

describe("records put together", () => {
  it("makes of two hours what one watching of both counts", () => {
    const both = counter()
    both.ages.follow("S", "S-1", T + 1, null)
    const events: [number, number][] = [
      [5_001, 901],
      [HOUR + 100, 3_000],
      [HOUR + 7_000, 2_000],
    ]
    for (const [seenMs, ageMs] of events) both.hear(seenMs, ageMs)
    both.ages.stop(T + 2 * HOUR + 1)
    const [day] = bookOf(mergeAges(both.records))
    const sum = (key: "late" | "spoiled") =>
      AGE_MS.map((_, i) =>
        both.records.reduce((n, one) => n + (rowOf(one)[key][i] ?? 0), 0)
      )
    expect(day).toMatchObject({
      watched: 7_200,
      events: 3,
      late: sum("late"),
      spoiled: sum("spoiled"),
    })
    // The same hours one by one, as they come from the store.
    expect(bookOf(mergeAges([...both.records].reverse()))).toEqual([day])
  })

  it("calls a day whole with every second watched, and never adds two watchers", () => {
    const days = bookOf(
      mergeAges([...dayOfEvents("a"), ...dayOfEvents("b", 3)])
    )
    expect(days.map(({ watcher, isWhole }) => [watcher, isWhole])).toEqual([
      ["a", true],
      ["b", false],
    ])
    expect(days[0]).toMatchObject({ watched: 86_400, events: 24 })
  })

  it("does not call a day whole with an hour missing, short or given twice", () => {
    const records = dayOfEvents()
    const whole = (given: AgeRecord[]) => bookOf(mergeAges(given))[0]?.isWhole
    expect(whole(records)).toBe(true)
    expect(whole(records.slice(1))).toBe(false)
    expect(whole([...records, ...records.slice(0, 1)])).toBe(false)
  })

  const day = (spoiledAt: number[], more: Partial<AgeDay> = {}): AgeDay => ({
    watcher: "w",
    series: "S",
    stream: "book",
    day: 0,
    isWhole: true,
    watched: 86_400,
    events: 100_000,
    late: first(0),
    spoiled: spoiledAt,
    ...more,
  })
  const ask = {
    stream: "book",
    share: 0.999,
    leastDays: 1,
    leastEvents: 1_000,
  } as const
  const none = first(0)
  /** 86.4 seconds of a day may be spoiled at 99.9%. */
  const bad = AGE_MS.map(() => 900)

  it("picks the smallest age that no day is against", () => {
    const days = [
      day([200, 86, 0, 0, 0, 0, 0]),
      day([900, 900, 87, 86, 0, 0, 0], { series: "R", day: 1 }),
      day(bad, { stream: "trades" }),
    ]
    expect(pickAge(days, ask)).toEqual({
      ageMs: 1_500,
      wholeDays: 2,
      tornDays: 0,
      missingDays: 0,
      events: 200_000,
    })
    expect(pickAge(days, { ...ask, share: 0.998 }).ageMs).toBe(1_000)
    expect(pickAge(days, { ...ask, stream: "trades" }).ageMs).toBeNull()
  })

  it("lets a torn day and a quiet day refuse an age, but not speak for one", () => {
    const good = day(none)
    const torn = day([21_599, 0, 0, 0, 0, 0, 0], { day: 1, isWhole: false })
    expect(pickAge([good, torn], ask)).toEqual({
      ageMs: 500,
      wholeDays: 1,
      tornDays: 1,
      missingDays: 0,
      events: 100_000,
    })
    const quiet = day([87, 0, 0, 0, 0, 0, 0], { day: 2, events: 3 })
    expect(pickAge([good, quiet], ask)).toMatchObject({
      ageMs: 500,
      wholeDays: 1,
      events: 100_000,
    })
    expect(pickAge([torn, quiet], ask)).toMatchObject({
      ageMs: null,
      wholeDays: 0,
    })
  })

  it("names no age with fewer whole days than asked for, however many watched", () => {
    const days = [day(none), day(none, { watcher: "x" })]
    expect(pickAge(days, ask).ageMs).toBe(250)
    expect(pickAge(days, { ...ask, leastDays: 2 })).toMatchObject({
      ageMs: null,
      wholeDays: 1,
    })
    expect(pickAge([], { ...ask, leastDays: 0 }).ageMs).toBeNull()
  })

  it("says how many days have no record between others of the same watcher and series", () => {
    const at = (days: number[], more: Partial<AgeDay> = {}) =>
      days.map((one) => day(none, { day: one, ...more }))
    const missing = (...days: AgeDay[]) => pickAge(days, ask).missingDays
    expect(missing(...at([0, 1, 2, 5, 6]))).toBe(2)
    // Another watcher, series or stream does not stand in for it.
    expect(missing(...at([0, 2]), ...at([1], { watcher: "x" }))).toBe(1)
    expect(missing(...at([0, 2]), ...at([1], { series: "R" }))).toBe(1)
    expect(missing(...at([0, 1]), ...at([0, 2], { stream: "trades" }))).toBe(0)
    // One that began later lacks nothing, and a day that two lack is one day.
    expect(missing(...at([0, 1]), ...at([5], { series: "R" }))).toBe(0)
    expect(missing(...at([0, 2]), ...at([0, 2], { watcher: "x" }))).toBe(1)
    expect(missing()).toBe(0)
  })

  it("gives the second that ends at midnight to the day before, as its hour is", () => {
    const records = dayOfEvents()
    const reaching = (cutFromTs: number): AgeRecord[] =>
      records.slice(0, 1).map((one) => ({
        ...one,
        hourTs: T + DAY,
        rows: one.rows.map((row) => ({ ...row, cutFromTs })),
      }))
    const isWhole = (cutFromTs: number) =>
      bookOf(mergeAges([...records, ...reaching(cutFromTs)]))[0]?.isWhole
    expect(isWhole(T + DAY)).toBe(false)
    expect(isWhole(T + DAY + SECOND)).toBe(true)
  })

  it("tears the day before when an event of the new day reached into it", () => {
    const { records, ages, hear } = counter()
    ages.follow("S", "S-1", T + 1, null)
    for (let hour = 0; hour < 24; hour++) hear(hour * HOUR + 10, 0)
    // 15 minutes late, there at 00:04:59, when the last hour of the day is still open.
    hear(DAY + 299_000, 900_000)
    ages.stop(T + DAY + HOUR)
    const [before, after] = bookOf(mergeAges(records))
    expect([before?.watched, before?.isWhole]).toEqual([86_400, false])
    expect(after?.isWhole).toBe(false)
    // Only as far as it reached: one second less late than a whole day stays with the new one.
    const other = counter()
    other.ages.follow("S", "S-1", T + 1, null)
    for (let hour = 0; hour < 24; hour++) other.hear(hour * HOUR + 10, 0)
    other.hear(DAY + HOUR, 500_000)
    other.ages.stop(T + 2 * DAY + 1)
    expect(bookOf(mergeAges(other.records))[0]?.isWhole).toBe(true)
  })

  it("does not call a day whole that has a cut and no gap", () => {
    const records = dayOfEvents()
    const [one, ...rest] = records
    const cut = {
      ...(one as AgeRecord),
      rows: (one as AgeRecord).rows.map((row) => ({
        ...row,
        cutFromTs: T + SECOND,
      })),
    }
    expect(bookOf(mergeAges([cut, ...rest]))[0]?.isWhole).toBe(false)
  })

  it("reads back what was stored, and nothing of another shape", () => {
    const [record] = dayOfEvents()
    const stored = JSON.parse(JSON.stringify(record)) as AgeRecord
    expect(readAgeRecord(stored)).toEqual(record)
    expect(readAgeRecord({ ...stored, hourTs: T + 1 })).toBeNull()
    expect(
      readAgeRecord({ ...stored, agesMs: stored.agesMs.map((age) => age + 1) })
    ).toBeNull()
    expect(readAgeRecord({ ...stored, rows: [{}] })).toBeNull()
    expect(readAgeRecord(null)).toBeNull()
  })
})
