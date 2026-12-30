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

const drawn = (from: number, everyMs: number, values: number[]) => ({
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

  it("keeps a minute only where its last second is missing, whichever comes first", () => {
    const seconds = drawn(TUESDAY, SECOND, Array<number>(60).fill(5))
    const minutes = drawn(TUESDAY, MINUTE, [5, 6])
    const empty = emptyUnderlyingDay(GOLD, TUESDAY)
    const one = withUnderlyingValues(
      withUnderlyingValues(empty, [seconds]),
      [minutes]
    )
    const other = withUnderlyingValues(
      withUnderlyingValues(empty, [minutes]),
      [seconds]
    )
    expect(one.minutes).toEqual([{ from: TUESDAY + MINUTE, values: [6] }])
    expect(other).toEqual(one)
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
