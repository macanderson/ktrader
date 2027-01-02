import type { DocumentStore } from "@ktrader/db"
import { underlyingChartOf } from "@ktrader/kalshi/underlying-charts"
import type { UnderlyingChart } from "@ktrader/kalshi/underlying-charts"
import { beforeEach, describe, expect, it } from "vitest"

import { blobLike } from "./jobs/testing/market"
import {
  emptyUnderlyingDay,
  knownIn,
  readUnderlyingDay,
  readUnderlyingValues,
  saveUnderlyingDay,
  withDay,
  withUnderlyingValues,
} from "./underlying-values"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** A Tuesday. */
const TUESDAY = Date.UTC(2026, 11, 29)

const rowOf = (id: string): UnderlyingChart => {
  const row = underlyingChartOf(id)
  if (!row) throw new Error(`No row ${id}`)
  return row
}
const GOLD = rowOf("GOLD")
const INDEX = rowOf("INX")

const DAILY = "KXGOLDD-26DEC2917"
const NEXT_DAILY = "KXGOLDD-26DEC3017"
const drawn = (
  from: number,
  everyMs: number,
  values: number[],
  event = everyMs === SECOND ? "KXGOLD15M-26DEC290000" : DAILY
) => ({
  event,
  everyMs,
  points: values.map((value, i) => ({ ts: from + i * everyMs, value })),
})

let store: DocumentStore
beforeEach(() => {
  store = blobLike()
})

describe("a day", () => {
  it("says when its market is closed before it has a value", () => {
    expect(emptyUnderlyingDay(GOLD, TUESDAY)).toEqual({
      id: "GOLD",
      day: "2026-12-29",
      source: "pyth",
      closed: [[TUESDAY + 22 * HOUR, TUESDAY + 23 * HOUR]],
      events: [],
      without: [],
      seconds: [],
      minutes: [],
    })
    // Christmas is closed from beginning to end.
    const christmas = Date.UTC(2026, 11, 25)
    expect(emptyUnderlyingDay(INDEX, christmas).closed).toEqual([
      [christmas, christmas + DAY],
    ])
  })

  it("keeps values that follow each other together", () => {
    const day = withUnderlyingValues(emptyUnderlyingDay(GOLD, TUESDAY), [
      drawn(TUESDAY + 5 * SECOND, SECOND, [6, 7]),
      drawn(TUESDAY, SECOND, [1, 2, 3]),
    ])
    expect(day.seconds).toEqual([
      { from: TUESDAY, values: [1, 2, 3] },
      { from: TUESDAY + 5 * SECOND, values: [6, 7] },
    ])
    expect(knownIn(day)).toEqual([TUESDAY + SECOND, TUESDAY + 7 * SECOND])
  })

  it("never changes a value that it has", () => {
    const first = withUnderlyingValues(emptyUnderlyingDay(GOLD, TUESDAY), [
      drawn(TUESDAY, SECOND, [1, 2]),
    ])
    const second = withUnderlyingValues(first, [
      drawn(TUESDAY + SECOND, SECOND, [9, 3]),
    ])
    expect(second.seconds).toEqual([{ from: TUESDAY, values: [1, 2, 3] }])
    expect(withUnderlyingValues(second, [])).toEqual(second)
  })

  it("takes what it lacks from another copy of itself, and keeps its own values", () => {
    const empty = emptyUnderlyingDay(GOLD, TUESDAY)
    const saved = {
      ...withUnderlyingValues(empty, [
        drawn(TUESDAY, SECOND, [1, 2]),
        drawn(TUESDAY, MINUTE, [5, 6]),
      ]),
      events: [DAILY],
    }
    const other = withUnderlyingValues(empty, [
      drawn(TUESDAY + SECOND, SECOND, [9, 3]),
      drawn(TUESDAY + MINUTE, MINUTE, [9, 7]),
      drawn(TUESDAY, MINUTE, [8], NEXT_DAILY),
    ])
    expect(withDay(saved, other)).toEqual({
      ...saved,
      seconds: [{ from: TUESDAY, values: [1, 2, 3] }],
      minutes: [
        { event: DAILY, runs: [{ from: TUESDAY, values: [5, 6, 7] }] },
        { event: NEXT_DAILY, runs: [{ from: TUESDAY, values: [8] }] },
      ],
    })
    expect(withDay(empty, other)).toEqual(other)
    expect(withDay(saved, empty)).toEqual(saved)
  })

  it("keeps the whole chart of each event by the minute, whichever comes first", () => {
    const charts = [
      drawn(TUESDAY, SECOND, Array<number>(60).fill(5)),
      drawn(TUESDAY, MINUTE, [5, 6]),
      drawn(TUESDAY + MINUTE, MINUTE, [6, 7], NEXT_DAILY),
    ]
    const empty = emptyUnderlyingDay(GOLD, TUESDAY)
    const oneByOne = charts.reduceRight(
      (day, chart) => withUnderlyingValues(day, [chart]),
      empty
    )
    expect(oneByOne.minutes).toEqual([
      { event: DAILY, runs: [{ from: TUESDAY, values: [5, 6] }] },
      { event: NEXT_DAILY, runs: [{ from: TUESDAY + MINUTE, values: [6, 7] }] },
    ])
    expect(withUnderlyingValues(empty, charts)).toEqual(oneByOne)
    expect(knownIn(oneByOne)).toEqual([TUESDAY + SECOND, TUESDAY + 3 * MINUTE])
  })

  it("comes back as it was saved", async () => {
    const day = withUnderlyingValues(emptyUnderlyingDay(GOLD, TUESDAY), [
      drawn(TUESDAY, SECOND, [1.25, 2]),
    ])
    await saveUnderlyingDay(store, day)
    expect(await readUnderlyingDay(store, "GOLD", TUESDAY)).toEqual(day)
    expect(await readUnderlyingDay(store, "GOLD", TUESDAY - DAY)).toBeNull()
  })

  it("is not taken for an empty one when it is damaged", async () => {
    await store.write("underlyings/GOLD/2026-12-29.json.gz", "no archive")
    await expect(readUnderlyingDay(store, "GOLD", TUESDAY)).rejects.toThrow(
      "underlyings/GOLD/2026-12-29.json.gz is damaged."
    )
  })
})

describe("readUnderlyingValues", () => {
  /** Three seconds from midnight on, and the minute that ends at 0:03. */
  beforeEach(async () => {
    const day = withUnderlyingValues(emptyUnderlyingDay(GOLD, TUESDAY), [
      drawn(TUESDAY, SECOND, [1, 2, 3]),
      drawn(TUESDAY + 2 * MINUTE, MINUTE, [4]),
    ])
    await saveUnderlyingDay(store, day)
  })

  const read = async (from: number, to: number) =>
    (await readUnderlyingValues(store, "GOLD", from, to)).values.map(
      ({ ts, value }) => [ts - TUESDAY, value]
    )

  it("gives each value the moment at which it was known", async () => {
    expect(await read(TUESDAY, TUESDAY + HOUR)).toEqual([
      [SECOND, 1],
      [2 * SECOND, 2],
      [3 * SECOND, 3],
      [3 * MINUTE, 4],
    ])
  })

  it("gives nothing that was known later than the end", async () => {
    // The second value closes at the end of the second second, and not before.
    expect(await read(TUESDAY, TUESDAY + 2 * SECOND)).toEqual([
      [SECOND, 1],
      [2 * SECOND, 2],
    ])
    expect(await read(TUESDAY, TUESDAY + 2 * SECOND - 1)).toEqual([[SECOND, 1]])
    expect(await read(TUESDAY, TUESDAY + 3 * MINUTE - 1)).toHaveLength(3)
    expect(await read(TUESDAY + 2 * SECOND, TUESDAY + HOUR)).toHaveLength(3)
  })

  it("finds the last value of a day at the midnight that ends it", async () => {
    await saveUnderlyingDay(
      store,
      withUnderlyingValues(emptyUnderlyingDay(GOLD, TUESDAY - DAY), [
        drawn(TUESDAY - SECOND, SECOND, [9]),
      ])
    )
    expect(await read(TUESDAY, TUESDAY)).toEqual([[0, 9]])
  })

  it("tells closed hours from time that is missing", async () => {
    const { closed, gaps } = await readUnderlyingValues(
      store,
      "GOLD",
      TUESDAY,
      TUESDAY + DAY + HOUR
    )
    expect(closed).toEqual([[TUESDAY + 22 * HOUR, TUESDAY + 23 * HOUR]])
    expect(gaps).toEqual([
      [TUESDAY + 3 * SECOND, TUESDAY + 2 * MINUTE],
      [TUESDAY + 3 * MINUTE, TUESDAY + 22 * HOUR],
      // The rest of the day has no value, and the next one has no document.
      [TUESDAY + 23 * HOUR, TUESDAY + DAY + HOUR],
    ])
  })
})

describe("two prices of the same minutes", () => {
  /** Ten minutes of seconds that count the minutes, and a hole after them. */
  const seconds = drawn(
    TUESDAY,
    SECOND,
    Array.from({ length: 600 }, (_, i) => 100 + Math.floor(i / 60))
  )
  const minutesOf = (from: number, count: number, apart: number) =>
    Array.from({ length: count }, (_, i) => 100 + from + i + apart)
  const save = (...charts: ReturnType<typeof drawn>[]) =>
    saveUnderlyingDay(
      store,
      withUnderlyingValues(emptyUnderlyingDay(GOLD, TUESDAY), charts)
    )
  const read = (to: number, from = TUESDAY) =>
    readUnderlyingValues(store, "GOLD", from, to)
  const END = TUESDAY + 12 * MINUTE

  it("fills a hole with the minutes of a chart that draws the same price", async () => {
    await save(seconds, drawn(TUESDAY, MINUTE, minutesOf(0, 12, 0)))
    const { values, others, gaps } = await read(END)
    expect(values.filter(({ everyMs }) => everyMs === MINUTE)).toEqual([
      { ts: TUESDAY + 11 * MINUTE, value: 110, everyMs: MINUTE },
      { ts: TUESDAY + 12 * MINUTE, value: 111, everyMs: MINUTE },
    ])
    expect(others).toEqual([])
    expect(gaps).toEqual([])
  })

  it("gives those of a chart that draws another price for themselves, and leaves the hole", async () => {
    await save(seconds, drawn(TUESDAY, MINUTE, minutesOf(0, 12, 0.25)))
    const { values, others, gaps } = await read(END)
    expect(values).toHaveLength(600)
    expect(others.map(({ value }) => value)).toEqual(minutesOf(0, 12, 0.25))
    expect(gaps).toEqual([[TUESDAY + 10 * MINUTE, END]])
    // One value that happens to be the same changes nothing.
    await save(
      seconds,
      drawn(TUESDAY, MINUTE, [100, ...minutesOf(1, 11, 0.25)])
    )
    expect((await read(END)).values).toHaveLength(600)
  })

  it("judges each chart by itself", async () => {
    await save(
      seconds,
      drawn(TUESDAY, MINUTE, minutesOf(0, 11, 0.25)),
      drawn(TUESDAY + 9 * MINUTE, MINUTE, minutesOf(9, 3, 0), NEXT_DAILY)
    )
    const { values, others, gaps } = await read(END)
    expect(values.slice(600).map(({ value }) => value)).toEqual([110, 111])
    expect(others).toHaveLength(11)
    expect(gaps).toEqual([])
  })

  it("judges by what was known at the end that was asked for", async () => {
    // The first two minutes are the same, and later ones are not.
    const minutes = [100, 101, ...minutesOf(2, 10, 0.25)]
    await save(
      { ...seconds, points: seconds.points.slice(60) },
      drawn(TUESDAY, MINUTE, minutes)
    )
    const early = await read(TUESDAY + 2 * MINUTE)
    expect(early.values[0]).toEqual({
      ts: TUESDAY + MINUTE,
      value: 100,
      everyMs: MINUTE,
    })
    expect((await read(END)).others).toHaveLength(12)
    // It does not depend on where the reading begins.
    const late = await read(END, TUESDAY + 10 * MINUTE)
    expect(late.others).toHaveLength(3)
  })

  it("keeps a chart that no second can be compared with", async () => {
    await save(drawn(TUESDAY, MINUTE, minutesOf(0, 12, 0.25)))
    const { values, others } = await read(END)
    expect(values).toHaveLength(12)
    expect(others).toEqual([])
  })
})
