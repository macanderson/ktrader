import type { UnderlyingChart } from "@ktrader/kalshi/underlying-charts"
import { underlyingChartOf } from "@ktrader/kalshi/underlying-charts"
import { describe, expect, it } from "vitest"

import { blobLike } from "./jobs/testing/market"
import {
  lateUnderlyings,
  readUnderlyingsKept,
  saveUnderlyingsKept,
} from "./underlyings-kept"
import type { KeptUnderlying } from "./underlyings-kept"

const HOUR = 3_600_000
const utc = (month: number, day: number, hour = 0, minute = 0): number =>
  Date.UTC(2026, month - 1, day, hour, minute)

const rowOf = (id: string): UnderlyingChart => {
  const row = underlyingChartOf(id)
  if (!row) throw new Error(`No row ${id}`)
  return row
}

const keptWith = (changes: Partial<KeptUnderlying>): KeptUnderlying => ({
  from: "2026-12-14",
  to: "2026-12-29",
  open: {},
  again: {},
  empty: [],
  missed: { seconds: [], minutes: [] },
  ends: { seconds: null, minutes: null },
  firstTs: utc(12, 14),
  newestTs: utc(12, 29),
  ...changes,
})

it("comes back as it was saved, and is empty before", async () => {
  const store = blobLike()
  expect(await readUnderlyingsKept(store)).toEqual({ pausedUntil: 0, kept: {} })
  const state = {
    pausedUntil: 5,
    kept: { GOLD: keptWith({ again: { "KXGOLDD-26DEC2917": 7 } }) },
  }
  await saveUnderlyingsKept(store, state)
  expect(await readUnderlyingsKept(store)).toEqual(state)
})

describe("lateUnderlyings", () => {
  const isLate = (
    id: string,
    now: number,
    changes: Partial<KeptUnderlying>
  ): boolean =>
    lateUnderlyings(
      { pausedUntil: 0, kept: { [id]: keptWith(changes) } },
      [rowOf(id)],
      now
    ).length === 1

  it("names one whose newest value is more than five hours old while it trades", () => {
    const newestTs = utc(12, 29, 10)
    expect(isLate("GOLD", newestTs + 5 * HOUR, { newestTs })).toBe(false)
    expect(isLate("GOLD", newestTs + 5 * HOUR + 1, { newestTs })).toBe(true)
  })

  it("does not count the night, the weekend and a holiday", () => {
    // Christmas Eve, 1 PM in New York, to the Monday after at 2 PM.
    const newestTs = utc(12, 24, 18)
    expect(isLate("INX", utc(12, 28, 19), { newestTs })).toBe(false)
    expect(isLate("INX", utc(12, 28, 20), { newestTs })).toBe(true)
  })

  it("gives charts of a day or a week the time that they cover on top", () => {
    const newestTs = utc(12, 28, 22)
    // Just before the next chart comes it is a day old.
    expect(isLate("USDCHF", utc(12, 29, 22), { newestTs })).toBe(false)
    expect(isLate("USDCHF", utc(12, 30, 4), { newestTs })).toBe(true)
    const friday = utc(12, 18, 22)
    expect(isLate("USDSEK", utc(12, 24, 21), { newestTs: friday })).toBe(false)
  })

  it("names one of which nothing ever came, once it was gone through", () => {
    const now = utc(12, 29, 20)
    const nothing = { newestTs: null, firstTs: null }
    expect(isLate("GOLD", now, nothing)).toBe(true)
    expect(isLate("GOLD", now, { ...nothing, open: { "2026-12-29": 0 } })).toBe(
      false
    )
    expect(
      lateUnderlyings({ pausedUntil: 0, kept: {} }, [rowOf("GOLD")], now)
    ).toEqual([])
  })
})
