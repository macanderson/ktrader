import { describe, expect, it } from "vitest"

import {
  AGE_MS,
  AGE_REACH_SECONDS,
  createAgeCounter,
  mergeAges,
  pickAgeMs,
  readAgeRecord,
} from "./event-ages"
import type { AgeDay, AgeRecord, AgeRow, AgeStream } from "./event-ages"

const SECOND = 1_000
const HOUR = 3_600_000
const DAY = 24 * HOUR
/** A midnight: the first hour of a day. */
const T = Date.UTC(2030, 0, 2)

function counter(watcher = "w") {
  const records: AgeRecord[] = []
  const ages = createAgeCounter(watcher, (record) => records.push(record))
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
  ages.follow("S", "S-1", T + 1)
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
    ages.follow("S", "S-1", T + 1)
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
    ages.follow("S", "S-1", T + 1)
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
    ages.follow("S", "S-1", T + 1)
    ages.advance(T + HOUR + AGE_REACH_SECONDS * SECOND)
    expect(records).toHaveLength(0)
    ages.advance(T + HOUR + AGE_REACH_SECONDS * SECOND + 1)
    expect(records).toHaveLength(1)
    expect(rowOf(records[0]).cut).toBe(false)
    hear(HOUR + 400_000, (AGE_REACH_SECONDS + 10) * SECOND)
    ages.stop(T + 2 * HOUR)
    expect(rowOf(records[1]).cut).toBe(true)
    expect(rowOf(records[1]).spoiled[0]).toBe(AGE_REACH_SECONDS)
  })

  it("gives every hour of a long silence", () => {
    const { records, ages, hear } = counter()
    ages.follow("S", "S-1", T + 1)
    hear(3 * HOUR + 10, 0)
    ages.stop(T + 3 * HOUR + 2 * SECOND)
    expect(records.map((record) => rowOf(record).watched)).toEqual([
      3_600, 3_600, 3_600, 1,
    ])
  })

  it("watches from the first word to before the stop", () => {
    const { records, ages } = counter()
    ages.follow("S", "S-1", T + 10_000)
    // The seconds 10 to 19.
    ages.stop(T + 20_000)
    expect(rowOf(records[0]).watched).toBe(10)
  })

  it("gives no row for an hour in which a series was neither followed nor heard", () => {
    const { records, ages } = counter()
    ages.follow("S", "S-1", T + 1)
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
    ages.follow("S", "S-1", T + 1)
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
  ages.follow("S", "S-1", T + 1)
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
    both.ages.follow("S", "S-1", T + 1)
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
    watched: 1_000,
    events: 0,
    late: first(0),
    spoiled: spoiledAt,
    ...more,
  })

  it("picks the smallest age that is good enough on the worst whole day", () => {
    const days = [
      day([2, 1, 0, 0, 0, 0, 0]),
      day([9, 9, 2, 1, 0, 0, 0], { series: "R" }),
      day([900, 900, 900, 900, 900, 900, 900], { isWhole: false }),
      day([900, 900, 900, 900, 900, 900, 900], { stream: "trades" }),
    ]
    expect(pickAgeMs(days, "book", 0.999)).toBe(1_500)
    expect(pickAgeMs(days, "book", 0.998)).toBe(1_000)
    expect(pickAgeMs(days, "trades", 0.999)).toBeNull()
    expect(pickAgeMs(days, "index", 0.999)).toBeNull()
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
